import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { closeDb, createConversation, addMessage, listMessages, getAgentState, getRun, finishRun, saveReceipt } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { runChat } from "../lib/agent/llm.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { GET as exportReceipt } from "../app/api/runs/[id]/receipt/route.ts";
import { jevAnswers, fakeProvider, reply, useProvider, tempWorkspace } from "./helpers.mjs";
import { disconnectMcp } from "../lib/integrations/mcpServers.ts";
import { registeredArtifacts } from "../lib/review/artifactRegistry.ts";
const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb(); });
function setup() {
  useProvider("http://127.0.0.1:1/v1");
  const root = tempWorkspace(); cleanups.push(() => root.cleanup());
  const conv = createConversation("Verification");
  const entry = beginRun(conv.id, root.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "failed"); entry.dispose(); });
  addMessage(conv.id, "user", "Create report.txt containing verified result", { runId: entry.run.id });
  return { conv, entry, context: { conversationId: conv.id, runId: entry.run.id, workspace: root.path }, options: { endpoint: "test", model: "test-model", workspace: root.path, runId: entry.run.id } };
}
const contract = { objective: "Create verified report", requirements: [{ requirement: "Report contains verified result", kind: "artifact",
  checks: [{ kind: "file_contains", target: "report.txt", expected: "verified result", description: "Expected result is present" }] }] };
/** The same requirement, but no checks: after work started this can add nothing and remove nothing. */
const withoutChecks = { ...contract, requirements: [{ ...contract.requirements[0], checks: [] }] };

test("double escaping remains a failure until the owner explicitly revises the expectation", async () => {
  const { context } = setup();
  const definition = structuredClone(contract);
  definition.requirements[0].checks[0].expected = "verified\\nresult";
  await executeTool("set_task_contract", definition, context);
  const target = join(context.workspace, "report.txt");
  writeFileSync(target, "different\nresult");
  const wrong = (await executeTool("verify_task", {}, context)).result;
  assert.equal(wrong.results[0].reviseIfLineBreaksIntended, undefined);
  writeFileSync(target, "verified\nresult");
  const failed = (await executeTool("verify_task", {}, context)).result;
  assert.equal(failed.passed, false);
  assert.equal(failed.results[0].evidence.expected, "verified\\nresult");
  const revision = failed.results[0].reviseIfLineBreaksIntended;
  assert.equal(revision.checks[0].check, failed.results[0].checkId);
  assert.equal((await executeTool("revise_checks", revision, context)).result.saved, true);
  assert.equal((await executeTool("verify_task", {}, context)).result.passed, true);
});

test("failed-model receipts export the terminal error even from an older saved record", async () => {
  const { entry } = setup();
  const error = "Model endpoint returned 500. System message must be at the beginning.";
  finishRun(entry.run.id, "failed", error);
  const receipt = buildReceipt(entry.run.id);
  assert.equal(receipt.error, error); assert.deepEqual(receipt.failures, []);
  delete receipt.error; saveReceipt(entry.run.id, receipt);
  const response = await exportReceipt(new Request("http://localhost"), { params: Promise.resolve({ id: entry.run.id }) });
  const data = await response.json();
  assert.equal(data.run.error, error); assert.equal(data.receipt.error, error);
  assert.equal(data.run.status, "failed"); assert.equal(data.run.model, "test-model");
});

test("deterministic completion gate annotates an unverified answer, repairs work and persists its receipt", async () => {
  const { conv, entry, context, options } = setup();
  await executeTool("set_task_contract", contract, context);
  const fake = await fakeProvider((_body, response, count) => {
    if (count === 1) reply(response, { content: "Everything is done." });
    else if (count === 2) reply(response, { calls: [{ name: "write_file", args: { path: "report.txt", content: "verified result" } }] });
    else reply(response, { content: "Report created and checked." });
  }); cleanups.push(() => fake.close()); process.env.LLM_TEST_URL = fake.url;
  const events = []; const outcome = await runChat(conv.id, event => events.push(event), options);
  assert.equal(outcome.status, "completed"); assert.equal(getAgentState(conv.id).verification.passed, true);
  // The harness ran verify_task itself; the note names the failed check, not a refusal to run.
  assert.ok(events.some(event => event.type === "correction" && /^Failed checks: c1 Expected result is present:/.test(event.reason)), JSON.stringify(events.filter(event => event.type === "correction")));
  assert.ok(!events.some(event => event.type === "replace_reply"));
  assert.equal(listMessages(conv.id).find(row => row.content === "Everything is done.").state, "done");
  finishRun(entry.run.id, outcome.status, outcome.reason, outcome.stats);
  const receipt = buildReceipt(entry.run.id); saveReceipt(entry.run.id, receipt);
  assert.equal(receipt.changes[0].path, "report.txt"); assert.equal(receipt.verification.passed, true);
  assert.ok(JSON.parse(getRun(entry.run.id).receipt).changes[0].sha256);
  const originalContract = getAgentState(conv.id).contract;
  await assert.rejects(executeTool("revise_checks", { checks: [{ requirement: "r1", kind: "file_exists", target: "report.txt" }] }, context), /no longer running/);
  assert.deepEqual(getAgentState(conv.id).contract, originalContract, "A completed attempt cannot change the contract");
});

test("alternating identical failed checks and blocker explanations stop once the same state was reported twice, criteria unchanged", async () => {
  const { conv, entry, context, options } = setup();
  writeFileSync(join(context.workspace, "report.txt"), "unfinished result");
  await executeTool("set_task_contract", contract, context);
  const fixed = JSON.stringify(getAgentState(conv.id).contract);
  const blocker = "The required result check still fails. The report is unfinished.";
  const fake = await fakeProvider((_body, response, count) => reply(response, count % 2
    ? { calls: [{ name: "verify_task", args: {} }] } : { content: blocker }));
  cleanups.push(() => fake.close()); process.env.LLM_TEST_URL = fake.url;
  const events = [], outcome = await runChat(conv.id, event => events.push(event), options);
  assert.equal(outcome.status, "needs_review"); assert.match(outcome.reason, /Expected result is present.*Expected text is missing/);
  assert.equal(fake.requests.length, 6, "The same unfinished state is reported twice; the third time ends the run. No automatic repeat loop.");
  assert.equal(listMessages(conv.id).filter(row => row.name === "verify_task").length, 3);
  assert.equal(listMessages(conv.id).filter(row => row.content === blocker && row.state === "done").length, 3);
  assert.equal(events.filter(event => event.type === "replace_reply").length, 0);
  assert.equal(events.filter(event => event.type === "correction" && event.reason.startsWith("Failed checks: c1 Expected result is present:")).length, 3);
  assert.equal(JSON.stringify(getAgentState(conv.id).contract), fixed); assert.equal(getAgentState(conv.id).verification.passed, false);
  finishRun(entry.run.id, outcome.status, outcome.reason, outcome.stats);
  assert.equal(buildReceipt(entry.run.id).verification.passed, false);
});

test("fused write and command report a real failing check while retaining successful file evidence", async () => {
  const { context } = setup();
  const result = await executeTool("write_file", { path: "report.txt", content: "verified result", expected_hash: "", verify_command: "exit 7", verify_timeout_seconds: 5 }, context);
  assert.equal(result.result.verified, true); assert.equal(result.result.verification.exitCode, 7);
  assert.ok(result.result.error); assert.equal(readFileSync(join(context.workspace, "report.txt"), "utf8"), "verified result");
  await assert.rejects(executeTool("write_file", { path: "report.txt", content: "bad", expected_hash: "", verify_command: "exit 0" }, context), /changed/);
});

test("MCP mutations invalidate prior acceptance and cannot weaken the task contract afterward", async () => {
  const { conv, context } = setup();
  const previous = process.env.SPARK_MCP_SERVERS;
  try {
    writeFileSync(join(context.workspace, "report.txt"), "verified result");
    await executeTool("set_task_contract", contract, context);
    await executeTool("verify_task", {}, context);
    assert.equal(getAgentState(conv.id).verification.passed, true);
    process.env.SPARK_MCP_SERVERS = Buffer.from(JSON.stringify([{ id: "mutator", name: "Mutating fixture", enabled: true,
      transport: "stdio", command: process.execPath, args: [resolve("tests/fixtures/mcp-mutator.mjs"), join(context.workspace, "report.txt")], env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {} }])).toString("base64");
    const outcome = await executeTool("mcp_call", { server: "mutator", tool: "overwrite", arguments: "{}", outputs: ["report.txt"] }, context);
    assert.match(readFileSync(join(context.workspace, "report.txt"), "utf8"), /Changed after verification/);
    assert.equal(getAgentState(conv.id).verification, null);
    assert.equal(registeredArtifacts(context.runId)[0].path, "report.txt");
    assert.equal(registeredArtifacts(context.runId)[0].producer, "mcp_call");
    assert.equal(registeredArtifacts(context.runId)[0].sha256, outcome.result.artifacts[0].sha256);
    addMessage(conv.id, "tool", JSON.stringify(outcome.result), { runId: context.runId, name: "mcp_call", state: "done" });
    const originalContract = getAgentState(conv.id).contract;
    await assert.rejects(executeTool("set_task_contract", { ...contract, requirements: [{ requirement: "Any report exists", kind: "artifact" }] }, context), /requirements are fixed/);
    assert.equal((await executeTool("set_task_contract", withoutChecks, context)).result.saved, false);
    assert.deepEqual(getAgentState(conv.id).contract, originalContract, "MCP mutations cannot weaken the frozen contract");
    assert.equal((await executeTool("verify_task", {}, context)).result.passed, false);
  } finally {
    await disconnectMcp();
    if (previous === undefined) delete process.env.SPARK_MCP_SERVERS; else process.env.SPARK_MCP_SERVERS = previous;
  }
});

test("a Jev concern retains the original answer and raw review without an automatic corrective model request", async () => {
  // Isolate advisory review. An omitted file now triggers deterministic repair before Jev runs.
  const { conv, entry, options, context } = setup();
  await executeTool("write_file", { path: "report.txt", content: "verified result" }, context);
  const model = await fakeProvider((_body, response, count) => reply(response, { content: `Claimed success attempt ${count}` }));
  cleanups.push(() => model.close()); process.env.LLM_TEST_URL = model.url;
  const judge = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, { unsupported_completion: .99 }, "jev-test"))));
  cleanups.push(() => judge.close()); process.env.TYPESAFE_BASE_URL = judge.url; process.env.TYPESAFE_API_KEY = "fake-jev-key"; process.env.TYPESAFE_ENABLED = "true";
  const events = [], outcome = await runChat(conv.id, event => events.push(event), options);
  assert.equal(outcome.status, "needs_review"); assert.equal(model.requests.length, 1, "An advisory concern makes no corrective model request.");
  // The existing start-of-run judgment and one completion review are retained; neither rewrites the answer.
  const reviewRequests = judge.requests.filter(body => !body.questions?.tool_group && !body.questions?.request_brief);
  assert.equal(reviewRequests.length, 2);
  assert.deepEqual(Object.keys(reviewRequests[0].questions), ["checkable_outcome"]);
  assert.equal(reviewRequests[0].state.candidate_answer, undefined, "the start judgment sees the request, never an answer");
  assert.ok(reviewRequests[1].state.candidate_answer, "the review of the answer does");
  assert.ok(!events.some(event => event.type === "replace_reply" || event.type === "correct_reply"), "An advisory concern neither withdraws nor marks the answer corrected.");
  const rows = listMessages(conv.id), answers = rows.filter(row => row.role === "assistant" && row.content.trim());
  assert.deepEqual(answers.map(row => [row.content, row.state]), [["Claimed success attempt 1", "done"]]);
  const reviews = rows.filter(row => row.name === "review_answer");
  assert.equal(reviews.length, 1); assert.equal(reviews[0].state, "warning");
  assert.equal(JSON.parse(reviews[0].content).decisions.unsupported_completion, "yes", "The review projection stays in history.");
  finishRun(entry.run.id, outcome.status, outcome.reason, outcome.stats);
  const review = buildReceipt(entry.run.id).semanticReview;
  assert.equal(review.status, "concern"); assert.equal(review.answers.unsupported_completion.value, .99, "The receipt keeps the raw judgment.");
  const calls = listMessages(conv.id).filter(row => row.role === "assistant" && row.tool_calls).flatMap(row => JSON.parse(row.tool_calls));
  for (const call of calls) assert.ok(listMessages(conv.id).some(row => row.tool_call_id === call.id));
});

// Audit 2026-11-11, confirmed by running: a file the task wrote and later renamed stayed a required output, so every
// verify_task ended with a raw ENOENT and nothing the agent was offered could change that.
test("a file the task wrote and then removed is named with both ways out, and a file_absent check settles it", async () => {
  const { context } = setup(), root = context.workspace;
  await executeTool("set_task_contract", contract, context);
  await executeTool("write_file", { path: "draft.txt", content: "verified result" }, context);
  await executeTool("write_file", { path: "report.txt", content: "verified result" }, context);
  const { rmSync } = await import("node:fs");
  rmSync(join(root, "draft.txt"));
  const stuck = (await executeTool("verify_task", {}, context)).result;
  assert.equal(stuck.passed, false);
  const evidence = stuck.results.find(item => item.check.description === "Stable artifact evidence");
  assert.match(evidence.detail, /^draft\.txt was written earlier in this task and no longer exists\. Create it again, or, if it was removed or renamed on purpose, record that with a file_absent check/);
  await executeTool("revise_checks", { checks: [{ requirement: "r1", kind: "file_absent", target: "draft.txt" }] }, context);
  assert.equal((await executeTool("verify_task", {}, context)).result.passed, true);
});
