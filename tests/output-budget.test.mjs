import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, listMessages, listRuns } from "../lib/storage/db.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { RECOMMENDED_OUTPUT_TOKENS } from "../lib/agent/outputBudget.ts";
import { runChat } from "../lib/agent/llm.ts";
import { sseData } from "../lib/platform/sse.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { POST as settingsRoutePost } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";
const saveSettings = async request => settingsRoutePost(await withSettingsRevision(request));
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  closeDb(); for (const fn of cleanup.splice(0).reverse()) await fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup(handler, native = false) {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const provider = await fakeProvider(handler, { metadata: native }); cleanup.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "262144", LLM_MAX_TOKENS: "1200", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  return { root: temp.path, provider };
}
const request = body => new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify(body) });
async function drain(response) { for await (const _ of sseData(response.body)) { /* Let the server-owned run finish. */ } }

test("a persisted 1200-token limit cuts off coding; saving 16k lets the same task write the complete file", async () => {
  const source = "<!doctype html>\n<title>Budget fixture</title>\n" + Array.from({ length: 250 }, (_, i) => `<div data-row=\"${i}\">Row ${i}</div>`).join("\n");
  const { root, provider } = await setup((body, response) => {
    if (body.max_tokens < 8000) return reply(response, { content: "I will create the file.", calls: [{ name: "write_file", args: '{"path":"budget-fixture.html","content":"cut' }], finish: "length" });
    if (!body.messages.some(message => message.role === "tool" && message.name === "write_file")) return reply(response, { calls: [{ name: "write_file", args: { path: "budget-fixture.html", content: source, expected_hash: "" } }] });
    reply(response, { content: "Created the complete file." });
  });
  const settings = { ...harnessSettings(), maxOutputTokens: 1200 };
  saveHarnessSettings(settings);
  const conversation = createConversation("Output budget");
  const input = { conversationId: conversation.id, endpoint: "test", model: "test-model", message: { content: "Create the HTML file." } };
  await drain(await chat(request(input)));
  const stopped = listRuns(conversation.id)[0];
  assert.equal(stopped.status, "budget_exhausted");
  assert.match(stopped.error, /1,200 tokens/);
  assert.match(stopped.error, /No partial tool call was executed/);
  assert.match(stopped.error, /2 automatic recoveries were already attempted/, "a second, stricter strategy is attempted once before stopping");
  assert.equal(JSON.parse(stopped.stats).completionTokens, 60, "Provider usage of all cut-off requests survives");
  assert.equal(existsSync(join(root, "budget-fixture.html")), false);
  assert.deepEqual(listMessages(conversation.id).filter(row => row.role === "tool").map(row => row.name), ["recover_output", "recover_output"], "only recovery notes, never a truncated write");
  assert.ok(listMessages(conversation.id).filter(row => row.tool_calls).every(row => JSON.parse(row.tool_calls).every(call => call.function.name === "recover_output")), "No truncated JSON re-enters context");

  const saved = await saveSettings(new Request("http://localhost/api/agent-settings", { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify({ ...settings, maxOutputTokens: 16384 }) }));
  assert.equal(saved.status, 200);
  await drain(await chat(request({ ...input, resume: true, message: { content: "Continue and finish the file." } })));
  const finished = listRuns(conversation.id).at(-1);
  assert.equal(finished.status, "completed");
  assert.equal(readFileSync(join(root, "budget-fixture.html"), "utf8"), source);
  assert.equal(JSON.parse(finished.receipt).changes.length, 1);
  assert.deepEqual(provider.requests.map(body => body.max_tokens), [1200, 1200, 1200, 16384, 16384]);
});

test("a second consecutive truncated tool call gets one distinct small-action recovery without executing partial writes", async () => {
  let count = 0;
  const { root, provider } = await setup((body, response) => {
    count++;
    if (count <= 2) return reply(response, { calls: [{ name: "write_file", args: '{"path":"result.txt","content":"unfinished' }], finish: "length" });
    if (count === 3) {
      const instruction = body.messages.filter(message => message.role === "tool" && message.name === "recover_output").at(-1);
      assert.match(instruction.content, /at most 500 characters/);
      assert.equal(existsSync(join(root, "result.txt")), false);
      return reply(response, { calls: [{ name: "write_file", args: { path: "result.txt", content: "small complete result", expected_hash: "" } }] });
    }
    reply(response, { content: "Created result.txt." });
  });
  const conversation = createConversation("Small action recovery"); addMessage(conversation.id, "user", "Create result.txt.");
  const result = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(result.status, "completed", result.reason); assert.equal(provider.requests.length, 4);
  assert.equal(readFileSync(join(root, "result.txt"), "utf8"), "small complete result");
  assert.equal(listMessages(conversation.id).filter(row => row.name === "recover_output").length, 2);
});

test("an oversized tool batch executes nothing and recovers once with smaller complete actions", async () => {
  let turn = 0;
  const { root, provider } = await setup((body, response) => {
    turn++;
    if (turn === 1) return reply(response, { calls: Array.from({ length: 33 }, (_, i) => ({ name: "write_file", args: { path: `unsafe-${i}.txt`, content: "must not execute", expected_hash: "" } })) });
    if (turn === 2) {
      assert.ok(body.messages.some(message => message.role === "tool" && message.name === "recover_stream" && /at most 16 complete tool calls/.test(message.content)));
      for (let i = 0; i < 33; i++) assert.equal(existsSync(join(root, `unsafe-${i}.txt`)), false);
      return reply(response, { calls: [{ name: "write_file", args: { path: "safe.txt", content: "complete", expected_hash: "" } }] });
    }
    reply(response, { content: "Created safe.txt." });
  });
  const conversation = createConversation("Tool batch recovery"); addMessage(conversation.id, "user", "Create safe.txt.");
  const result = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(result.status, "completed", result.reason); assert.equal(provider.requests.length, 3);
  assert.equal(readFileSync(join(root, "safe.txt"), "utf8"), "complete");
  assert.equal(listMessages(conversation.id).filter(row => row.name === "recover_stream").length, 1);
  assert.equal(listMessages(conversation.id).filter(row => row.name === "write_file").length, 1);
});

test("repeated oversized tool batches are bounded without executing any of the requests", async () => {
  const { root, provider } = await setup((_body, response) => reply(response, { calls: Array.from({ length: 33 }, (_, i) => ({ name: "write_file", args: { path: `unsafe-${i}.txt`, content: "must not execute", expected_hash: "" } })) }));
  const conversation = createConversation("Repeated large batches"); addMessage(conversation.id, "user", "Create a file.");
  await assert.rejects(runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root }), /more than 32 tool calls/);
  // Owner decision 2026-11-11 (audit B4): after the one recovery the run asks once more, for a closing turn without tools. A model that answers that with 33 calls as well still fails, and still runs none of them.
  assert.equal(provider.requests.length, 3);
  for (let i = 0; i < 33; i++) assert.equal(existsSync(join(root, `unsafe-${i}.txt`)), false);
});

test("a source batch that cannot fit is rejected before any mixed action and retried with one read", async () => {
  let turn = 0;
  const { root, provider } = await setup((body, response) => {
    turn++;
    if (turn === 1) return reply(response, { calls: [
      ...Array.from({ length: 30 }, (_, i) => ({ name: "read_file", args: { path: `${i}-${'a'.repeat(1200)}.txt` } })),
      { name: "write_file", args: { path: "unsafe.txt", content: "must not execute", expected_hash: "" } },
    ] });
    if (turn === 2) {
      assert.equal(existsSync(join(root, "unsafe.txt")), false);
      assert.ok(body.messages.some(message => message.role === "tool" && message.name === "recover_stream" && /just one read_file call/.test(message.content)));
      return reply(response, { calls: [{ name: "write_file", args: { path: "safe.txt", content: "complete", expected_hash: "" } }] });
    }
    reply(response, { content: "Created safe.txt." });
  });
  process.env.LLM_CONTEXT_TOKENS = "16384";
  const conversation = createConversation("Source batch recovery"); addMessage(conversation.id, "user", "Create safe.txt.");
  const result = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(result.status, "completed", result.reason); assert.equal(provider.requests.length, 3);
  assert.equal(readFileSync(join(root, "safe.txt"), "utf8"), "complete");
  assert.equal(listMessages(conversation.id).filter(row => row.name === "read_file").length, 0);
  assert.equal(listMessages(conversation.id).filter(row => row.name === "write_file").length, 1);
});

for (const reasoningOnly of [false, true]) test(`output exhaustion with ${reasoningOnly ? "only reasoning" : "partial prose"} preserves progress and reports the actual per-response limit`, async () => {
  const { root, provider } = await setup((_body, response) => reply(response, { ...(reasoningOnly ? { thinking: "Working through the code." } : { content: "Partial code explanation." }), finish: "length" }));
  const conversation = createConversation("Cutoff"); addMessage(conversation.id, "user", "Write code");
  const result = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(result.status, "budget_exhausted"); assert.match(result.reason, /1,200 tokens/);
  assert.equal(provider.requests.length, 2, "one changed-strategy recovery, then the second consecutive cutoff ends the run");
  assert.match(result.reason, /One automatic recovery/);
  assert.ok(provider.requests[1].messages.some(message => message.role === "system" && message.content.includes("small working file first")));
  assert.equal(provider.requests[1].max_tokens, 1200, "Explicit generation limit is preserved");
  if (!reasoningOnly) assert.ok(provider.requests[1].messages.some(message => message.role === "tool" && /Continue exactly where it stopped/.test(message.content)), "a cut-off answer is continued, not restarted");
  const stored = listMessages(conversation.id).at(-1);
  assert.equal(reasoningOnly ? stored.reasoning : stored.content, reasoningOnly ? "Working through the code." : "Partial code explanation.");
});

test("Ollama cloud reasoning-only exhaustion recovers once, lowers effort and writes a verified file", async () => {
  let turns = 0;
  const { root, provider } = await setup((body, response) => {
    turns++;
    assert.equal(body.max_tokens, 1200);
    assert.equal(body.think, undefined); assert.equal(body.chat_template_kwargs, undefined, "Ollama compatibility uses its documented reasoning field");
    if (turns === 1) return reply(response, { thinking: "Designing without taking action.", finish: "length" });
    assert.equal(body.reasoning_effort, "low");
    assert.ok(body.messages.some(message => message.role === "system" && message.content.includes("small working file first")));
    if (turns === 2) return reply(response, { calls: [{ name: "write_file", args: { path: "recovered.html", content: "<!doctype html><title>Recovered</title>", expected_hash: "" } }] });
    reply(response, { content: "Created recovered.html." });
  });
  process.env.LLM_TEST_TYPE = "ollama"; // /api/show absent: cloud-compatible /v1 route.
  const conversation = createConversation("Recover reasoning");
  await drain(await chat(request({ conversationId: conversation.id, endpoint: "test", model: "test-model", message: { content: "Create an HTML file." } })));
  const run = listRuns(conversation.id).at(-1);
  assert.equal(run.status, "completed"); assert.equal(provider.requests.length, 3);
  assert.equal(readFileSync(join(root, "recovered.html"), "utf8"), "<!doctype html><title>Recovered</title>");
  assert.equal(JSON.parse(run.receipt).changes.length, 1);
  assert.equal(listMessages(conversation.id).filter(row => row.name === "recover_output").length, 1);
  assert.equal(JSON.parse(run.stats).completionTokens, 60, "Usage from the failed reasoning attempt is retained");
});

test("Continue after output cutoff supplies an incremental recovery strategy without changing the token limit", async () => {
  let continued = false;
  const { root, provider } = await setup((body, response) => {
    assert.equal(body.max_tokens, 1200);
    if (!continued) return reply(response, { calls: [{ name: "write_file", args: '{"path":"cut.html","content":"incomplete' }], finish: "length" });
    assert.equal(body.reasoning_effort, "low");
    assert.ok(body.messages.some(message => message.role === "system" && message.content.includes("No incomplete tool call was executed")));
    reply(response, { content: "The request can be completed in smaller edits." });
  });
  process.env.LLM_TEST_TYPE = "ollama";
  const conversation = createConversation("Manual continue"), input = { conversationId: conversation.id, endpoint: "test", model: "test-model", message: { content: "Create the HTML file." } };
  await drain(await chat(request(input))); assert.equal(listRuns(conversation.id).at(-1).status, "budget_exhausted");
  continued = true;
  await drain(await chat(request({ ...input, resume: true, message: { content: "Continue" } })));
  assert.equal(provider.requests.length, 4, "two distinct in-run recoveries, then Continue"); assert.equal(existsSync(join(root, "cut.html")), false);
});

test("a spent round budget prevents automatic output recovery", async () => {
  const { root, provider } = await setup((_body, response) => reply(response, { thinking: "Thinking", finish: "length" }));
  process.env.LLM_MAX_ROUNDS = "1";
  const conversation = createConversation("Bounded recovery"); addMessage(conversation.id, "user", "Write code");
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "budget_exhausted"); assert.equal(provider.requests.length, 1);
});

test("native Ollama length termination never executes even parseable tool arguments", async () => {
  const { root } = await setup((body, response, _count, request) => {
    if (request.url === "/api/show") return response.end(JSON.stringify({ model_info: { "llama.context_length": 262144 }, capabilities: ["tools"] }));
    assert.equal(request.url, "/api/chat"); assert.equal(body.options.num_predict, 1200);
    response.end(JSON.stringify({ message: { tool_calls: [{ function: { name: "write_file", arguments: { path: "must-not-exist.txt", content: "partial action" } } }] }, done: true, done_reason: "length", prompt_eval_count: 200, eval_count: 1200 }));
  }, true);
  process.env.LLM_TEST_TYPE = "ollama";
  const conversation = createConversation("Ollama cutoff"); addMessage(conversation.id, "user", "Write code");
  const result = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(result.status, "budget_exhausted"); assert.match(result.reason, /No partial tool call was executed/);
  assert.equal(result.stats.completionTokens, 3600, "the cut-off request and its two distinct recoveries");
  assert.equal(existsSync(join(root, "must-not-exist.txt")), false);
});

test("coding defaults offer 16k while explicit smaller limits remain user-controlled", async () => {
  await setup(() => {}); delete process.env.LLM_MAX_TOKENS;
  assert.equal(harnessSettings().maxOutputTokens, RECOMMENDED_OUTPUT_TOKENS);
  saveHarnessSettings({ ...harnessSettings(), maxOutputTokens: 1200 });
  assert.equal(harnessSettings().maxOutputTokens, 1200);
});
