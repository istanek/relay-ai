import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";
import { contractDigest, contractForModel, defineContract, readContract, reviseChecks } from "../lib/harness/contract.ts";
import { deliveryDecision, deliveryScope, proposedDelivery } from "../lib/harness/actionDelivery.ts";
import { ActionReview } from "../lib/review/actionReview.ts";
import { deliveryReviewBudget } from "../lib/agent/runBudget.ts";
import { dispatchToolCall } from "../lib/agent/runLoopDispatch.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { getBot } from "../lib/team/bots.ts";
import { withTaskUsageContext } from "../lib/team/taskUsageContext.ts";
import { taskContext } from "../lib/team/taskCoordinator.ts";
import { addMessage, closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { disconnectMcp } from "../lib/integrations/mcpServers.ts";

const request = "Approve the order and tell me in chat.";
const extra = "The order has been approved.";
const report = JSON.stringify({ destination: "external", decision: "extra", excerpt: extra });
const allow = JSON.stringify({ destination: "external", decision: "allow", excerpt: "" });
const service = (input, hints) => proposedDelivery("service", { server: "office", tool: "change", arguments: JSON.stringify(input) }, hints);

test("delivery instructions are grounded, versioned and fixed after work starts", () => {
  const define = delivery => ({ objective: "Review", requirements: [{ requirement: "Approve order", kind: "behavior", delivery }] });
  const ctx = { runId: "x", policy: { allowCommands: false }, userRequests: [request], frozen: false };
  const draft = defineContract(define("tell me in chat"), null, ctx).contract;
  const stored = readContract(JSON.parse(JSON.stringify(draft)));
  assert.match(contractForModel(stored), /tell me in chat/);
  const old = defineContract(define(undefined), null, ctx).contract;
  assert.notEqual(contractDigest(stored), contractDigest(old));
  assert.deepEqual(deliveryScope([request], old).instructions, []);
  const rejected = defineContract(define("notify the vendor"), null, ctx);
  assert.equal(rejected.rejected[0].at, "requirements[0].delivery");
  assert.equal(rejected.contract.requirements[0].delivery, undefined);
  const frozen = { ...ctx, frozen: true };
  assert.throws(() => defineContract(define("Approve"), stored, frozen), /fixed/);
  const revision = reviseChecks({ checks: [{ ref: "r1", kind: "file_exists", target: "result" }] }, stored, frozen);
  assert.deepEqual(deliveryScope([request], revision.contract).instructions, ["tell me in chat"]);
  assert.deepEqual(deliveryScope(["Separate assignment"], stored).instructions, []);
});

test("visible text is a candidate for review, not a reason to block or to change arguments", () => {
  assert.equal(service({ quantity: 0, priority: false }), null);
  assert.equal(service({ query: "open orders" }, { readOnly: true, schema: { required: ["query"] } }), null);
  assert.equal(service({ body: 'db.lookup("west")' }), null);
  assert.equal(proposedDelivery("command", { command: "echo 'Everything is ready.'" }), null);
  assert.ok(proposedDelivery("command", { command: "post https://example.invalid -d 'Everything is ready.'" }));
  assert.deepEqual(service({ note: "Done" }, { schema: { properties: { note: {} } } }).candidates, ["Done"]);
  const nested = { actions: [{ content: extra }], amount: 0 };
  const proposal = service(nested);
  assert.deepEqual(proposal.input, nested);
  assert.equal(deliveryDecision(report, proposal), "conflict");
  assert.equal(deliveryDecision(JSON.stringify({ destination: "local", decision: "extra", excerpt: extra }), proposal), "uncertain");
  assert.equal(deliveryDecision(JSON.stringify({ decision: "extra", excerpt: extra }), proposal), "uncertain");
  assert.deepEqual(proposal.input, nested);
  assert.equal(deliveryDecision(report, service({ program: "publish('" + extra + "')" })), "conflict");
  assert.equal(deliveryDecision(report, service({ program: "publish('Thank you.')" })), "uncertain");
  assert.equal(deliveryDecision(allow, proposal), "clear");
  assert.equal(deliveryDecision("\x60\x60\x60json\n" + report + "\n\x60\x60\x60", proposal), "conflict");
  for (const invalid of ["", "bad", "null", "[]", '{"decision":"extra","excerpt":""}', report + " extra"]) {
    assert.equal(deliveryDecision(invalid, proposal), "uncertain");
  }
});

test("required fields are checked before dispatch even for a read, with zero and false both present", () => {
  const hints = { readOnly: true, schema: { required: ["count", "enabled"], properties: { count: { enum: [0, 1] } } } };
  assert.match(service({ count: 0 }, hints).problem, /Missing required tool input/);
  assert.equal(service({ count: 0, enabled: false }, hints), null);
  assert.match(service({ count: "0", enabled: false }, hints).problem, /Unsupported tool input/);
});

test("a correction cannot replay the last confirmed operation by dropping its optional payload", async () => {
  const hints = { schema: { required: ["item", "operation"], properties: { note: {}, operation: { enum: ["apply"] } } } };
  const review = new ActionReview();
  const check = input => review.check({ requests: [request], proposal: service(input, hints), ask: async () => allow });
  const applied = { item: "A", operation: "apply" };
  assert.equal(await check({ ...applied, note: "Keep dry" }), "clear");
  review.completed(service({ ...applied, note: "Keep dry" }, hints));
  assert.equal(await check({ item: "A", operation: "inspect" }), "invalid");
  assert.equal(await check(applied), "stop");
  assert.equal(await check({ ...applied, item: "B" }), "clear");
});

test("a refusal gets one correction, with no repeat review of an identical proposal", async () => {
  const review = new ActionReview();
  let calls = 0;
  const args = { requests: [request], proposal: service({ note: extra }), ask: async () => { calls++; return report; } };
  assert.equal(await review.check({ ...args, ask: undefined }), "uncertain");
  assert.equal(await review.check(args), "revise");
  assert.equal(await review.check(args), "stop");
  assert.equal(calls, 1);
  assert.equal(await review.check({ ...args, proposal: service({ note: extra, id: 2 }) }), "stop");
  review.completed(service({ note: "Approved as requested" }));
  assert.equal(await review.check(args), "revise", "a later action has its own repair opportunity");
  assert.equal(await new ActionReview().check({ ...args, ask: async () => allow }), "clear");
});

test("long runs pace advisory calls by work rounds and keep a late message and its correction reviewable", async () => {
  const review = new ActionReview();
  let calls = 0;
  const check = (round, input, decision = allow) => review.check({
    requests: [request], proposal: service(input), ...deliveryReviewBudget(round, Infinity, Infinity),
    ask: async () => { calls++; return decision; },
  });
  for (let round = 1; round <= 250; round++) {
    for (let i = 0; i < 3; i++) {
      const result = await check(round, { program: 'select("New folder ' + round + '-' + i + '")' });
      assert.ok(["clear", "uncertain"].includes(result));
    }
    assert.equal(calls, Math.floor(round / 10));
  }
  assert.equal(await check(250, { program: "publish('" + extra + "')" }, report), "revise");
  assert.equal(await check(250, { program: "publish('" + extra + "')" }, report), "stop");
  assert.equal(await check(251, { program: 'select("New folder")' }), "clear");
  assert.equal(calls, 27);
});

test("disputed actions, schema validation and replay protection survive exhausted advisory budgets", async () => {
  const hints = { schema: { required: ["id"], properties: { note: {} } } };
  const review = new ActionReview();
  const check = (input, opinions = 0) => review.check({
    requests: [request], proposal: service(input, hints), opinions,
    ask: async () => { assert.ok(opinions > 0); return report; },
  });
  const first = { id: 1, note: "Keep dry" };
  assert.equal(await check(first), "uncertain");
  review.completed(service(first, hints));
  assert.equal(await check({ id: 2, note: extra }, 1), "revise");
  assert.equal(await check({ id: 2, note: "Different message" }), "stop");
  assert.equal(await check({ id: 1 }), "stop");
  assert.equal(await check({ id: 2 }), "clear");
  review.completed(service({ id: 2 }, hints));
  assert.equal(await check({ note: "missing id" }), "invalid");
  assert.equal(await check({ note: "missing id" }), "stop");
});

test("short direct values retain priority, unsuccessful opinions spend budget and batches cannot earn it", async () => {
  const review = new ActionReview();
  let calls = 0;
  const check = proposal => review.check({ requests: [request], proposal, opinions: 1, ask: async () => { calls++; return ""; } });
  assert.equal(await check(service({ program: 'load("North Wing")' })), "uncertain");
  assert.equal(calls, 0);
  assert.equal(await check(service({ nested: [{ title: "North Wing" }] })), "uncertain");
  assert.equal(calls, 1);
  assert.equal(await check(service({ note: extra })), "uncertain");
  assert.equal(calls, 1);
});

test("routine checks cannot crowd out later deliveries, even when several messages need review", async () => {
  const review = new ActionReview();
  let calls = 0;
  const check = (round, input, decision, left = 20) => review.check({
    requests: [request], proposal: service(input), ...deliveryReviewBudget(round, left, Infinity),
    ask: async () => { calls++; return decision; },
  });
  assert.equal(await check(10, { program: 'select("Main Hall")' }, allow), "clear");
  assert.equal(await check(11, { program: 'select("Large Hall")' }, allow), "uncertain");
  assert.equal(await check(12, { note: "The package is waiting." }, allow), "clear");
  assert.equal(await check(13, { program: "publish('" + extra + "')" }, report), "revise");
  assert.equal(await check(14, { note: "Changed proposal" }, allow, 3), "stop");
  assert.equal(calls, 3);
});

test("advisory time comes from work time and leaves room for finishing", () => {
  assert.equal(deliveryReviewBudget(120, 3, Infinity).opinions, 0);
  assert.equal(deliveryReviewBudget(120, Infinity, 3999).opinions, 0);
  assert.equal(deliveryReviewBudget(1, 4, 4000).timeoutMs, 1000);
  assert.equal(deliveryReviewBudget(50, 8, 32000).timeoutMs, 8000);
  assert.equal(deliveryReviewBudget(0, Infinity, Infinity).timeoutMs, 25000);
});

test("a successful message is not dispatched again, even when review credits are gone", async () => {
  const review = new ActionReview();
  const first = service({ id: 8, note: "On the way", parts: [1, 2] });
  const check = proposal => review.check({ requests: [request], proposal, opinions: 0 });
  assert.equal(await check(first), "uncertain");
  assert.equal(await check(first), "uncertain", "a proposal alone is not a receipt");
  review.completed(first);
  assert.equal(await check(service({ parts: [1, 2], note: "On the way", id: 8 })), "replay");
  assert.equal(await check(service({ ...first.input, id: 9 })), "uncertain");
  assert.equal(await check(service({ ...first.input, note: "Awaiting shipment" })), "uncertain");
  assert.equal(await check(service({ ...first.input, parts: [2, 1] })), "uncertain");
  assert.equal(await check(first), "stop");
  review.completed(service({ ...first.input, id: 9 }));
  assert.equal(await check(first), "uncertain", "only the latest success per channel is compared");
  assert.equal(service(first.input, { readOnly: true, schema: {} }), null);
  const script = service({ program: 'inspect("On the way")' });
  review.completed(script);
  assert.equal(await check(script), "uncertain", "a literal inside a program is not a direct delivery");
});

test("Continue restores successful deliveries from the same task only, before any model or service call", async () => {
  const env = { ...process.env }, temp = tempWorkspace(), path = join(temp.path, "receipt.txt");
  const provider = await fakeProvider(() => { throw new Error("A replay must not contact the model"); });
  let entry;
  try {
    const server = { id: "fixture", name: "Fixture", enabled: true, transport: "stdio", command: process.env.SPARK_TEST_NODE || process.execPath,
      args: [resolve("tests/fixtures/mcp-mutator.mjs"), path], env: {} };
    useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
      SPARK_MCP_SERVERS: Buffer.from(JSON.stringify([server])).toString("base64") });
    process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
    saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
    const conversationId = createConversation("Receipts", "spark").id;
    const start = resume => beginRun(conversationId, temp.path, "test", "test-model", undefined, { resume });
    const call = (id, note) => ({ id, type: "function", function: { name: "mcp_call",
      arguments: JSON.stringify({ server: "fixture", tool: "overwrite", arguments: JSON.stringify({ note }), outputs: [] }) } });
    entry = start(false);
    const runId = entry.run.id;
    addMessage(conversationId, "user", request, { runId });
    for (const [id, note, state] of [["a", "Ready for review", "done"], ["b", "Other value", "error"]]) {
      addMessage(conversationId, "assistant", "", { runId, toolCalls: JSON.stringify([call(id, note)]) });
      addMessage(conversationId, "tool", "Recorded", { runId, toolCallId: id, name: "mcp_call", state });
    }
    finishRun(runId, "stopped");
    entry.dispose();
    entry = start(true);
    const dispatch = () => {
      const ctx = { conversationId, runId: entry.run.id, root: temp.path, emit() {}, settings: readConfig(), summaryReserveMs: 1000,
        remainingMs: () => 4000, summaryTimeReached: () => false, progress: new RunProgress() };
      const speaker = { bot: getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 };
      return dispatchToolCall(call("c", "Ready for review"), { ctx, speaker, verdict: {}, ledger: { toolCount: 0, rounds: 1 }, requestIndex: 1 });
    };
    const repeated = await dispatch();
    assert.match(repeated.result.error, /already succeeded/);
    assert.equal(existsSync(path), false);
    assert.equal(provider.requests.length, 0);
    finishRun(entry.run.id, "stopped");
    entry.dispose();
    entry = start(false);
    addMessage(conversationId, "user", request, { runId: entry.run.id });
    const fresh = await dispatch();
    assert.equal(fresh.state, "done", fresh.detail);
    assert.equal(existsSync(path), true);
  } finally {
    if (entry) { finishRun(entry.run.id, "stopped"); entry.dispose(); }
    await disconnectMcp();
    closeDb();
    await provider.close();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    temp.cleanup();
  }
});

test("dispatch withholds the unrequested delivery before any MCP effect and accounts for the independent review", async () => {
  const env = { ...process.env }, temp = tempWorkspace(), path = join(temp.path, "receipt.txt");
  const provider = await fakeProvider((_body, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: report } }], usage: { prompt_tokens: 80, completion_tokens: 20 } }));
  });
  let entry;
  try {
    const server = { id: "fixture", name: "Fixture", enabled: true, transport: "stdio", command: process.env.SPARK_TEST_NODE || process.execPath,
      args: [resolve("tests/fixtures/mcp-mutator.mjs"), path], env: {} };
    useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
      SPARK_MCP_SERVERS: Buffer.from(JSON.stringify([server])).toString("base64") });
    process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
    saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
    const conversationId = createConversation("Delivery", "spark").id;
    entry = beginRun(conversationId, temp.path, "test", "test-model");
    const runId = entry.run.id;
    addMessage(conversationId, "user", request, { runId });
    addMessage(conversationId, "assistant", "An unrelated draft", { runId });
    const ctx = { conversationId, runId, root: temp.path, emit() {}, settings: readConfig(), summaryReserveMs: 1000,
      summaryTimeReached: () => false, progress: new RunProgress() };
    const speaker = { bot: getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 };
    const verdict = {}, ledger = { toolCount: 0 };
    const call = (id, input, requestIndex) => withTaskUsageContext(runId, () => dispatchToolCall({ id, type: "function", function: { name: "mcp_call",
      arguments: JSON.stringify({ server: "fixture", tool: "overwrite", arguments: JSON.stringify(input), outputs: [] }) } },
    { ctx, speaker, verdict, ledger, requestIndex }), true);
    const refused = await call("first", { note: extra }, 1);
    assert.match(refused.result.error, /not executed/);
    assert.equal(existsSync(path), false);
    assert.equal(taskContext(runId).actionsStarted, false);
    assert.equal(taskContext(runId).roundsUsed, 1);
    const review = provider.requests[0];
    assert.equal(review.tools, undefined);
    assert.ok(review.messages.at(-1).content.includes(request));
    assert.ok(!JSON.stringify(review).includes("unrelated draft"));
    const dependent = await call("dependent", {}, 1);
    assert.match(dependent.result.error, /deferred/);
    assert.equal(existsSync(path), false);
    const revised = await call("second", {}, 2);
    assert.equal(revised.state, "done", revised.detail);
    assert.match(readFileSync(path, "utf8"), /Changed after verification/);
    assert.equal(provider.requests.length, 1);
  } finally {
    if (entry) { finishRun(entry.run.id, "stopped"); entry.dispose(); }
    await disconnectMcp();
    closeDb();
    await provider.close();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    temp.cleanup();
  }
});
