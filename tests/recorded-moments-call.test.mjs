import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages, saveContract } from "../lib/storage/db.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { runChat } from "../lib/agent/llm.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";
import { completeText, resolveEndpoint, streamTurn } from "../lib/models/provider.ts";
import { newTurnTelemetry } from "../lib/models/turnTelemetry.ts";
import { withTaskUsageContext } from "../lib/team/taskUsageContext.ts";
import { markGuardMoment, noteSentRequest, takePendingMoments } from "../lib/models/sentRequest.ts";
import { keepRecordedMoments, listMoments } from "../lib/review/recordedMoments.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * A recorded moment's body and what it says it is of are of one model call (lib/models/sentRequest.ts): a guard marks
 * the request of the call whose response it acted on, and finds nothing when that call's request is not held.
 */
const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  takePendingMoments(); delete globalThis.sparkSentRequests; delete globalThis.sparkMomentPassNext;
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const runExists = id => Boolean(getRun(id));
const URL_SENT = "http://127.0.0.1:9/v1/chat/completions";
const origin = (runId, extra = {}) => ({ conversationId: "chat", botId: "spark", endpoint: "test", model: "test-model", guard: "output-recovery",
  variant: "reasoning", ...extra, runId });
/** What a kept moment says it is of, beside the model its body was sent to. */
const kept = files => files.map(file => {
  const saved = JSON.parse(readFileSync(file, "utf8"));
  return { bot: saved.moment.botId, connection: saved.moment.endpoint, model: saved.moment.model, case: saved.moment.variant, sentTo: saved.body.model };
});

/**
 * Spark, on an OpenAI-compatible connection, hands the task to Mia, whose connection is of `type` and answers through
 * `handler`. The run is started; `finished` resolves when it has ended, after the handoff's card was answered.
 */
async function handoffRun(type, handler, metadata = false) {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const sender = await fakeProvider((_body, response) => reply(response, { content: "I will transfer this to Mia.",
    calls: [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: "Mia writes summaries." } }] }));
  cleanup.push(() => sender.close()); useProvider(sender.url, { LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "4096" });
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const recipient = await fakeProvider(handler, { metadata }); cleanup.push(() => recipient.close());
  Object.assign(process.env, { LLM_ENDPOINTS: "test,peer", LLM_PEER_URL: recipient.url, LLM_PEER_TYPE: type, LLM_PEER_LABEL: "Recipient fixture",
    LLM_PEER_KEY: "test-recipient-key" });
  saveBot({ ...getBot(), name: "Picaso", teammates: ["coder"] });
  saveBot({ ...getBot("coder"), name: "Mia", endpoint: "peer", model: "recipient-model" });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const conversation = createConversation("Recorded moments after a handoff", "spark");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Summarise the release notes in two chapters. Use Mia if needed.", { runId: entry.run.id });
  cleanup.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  const work = executeRun(entry, () => {});
  const finished = (async () => {
    for (let tries = 0; tries < 400; tries++) {
      const pending = pendingApprovals(conversation.id).find(item => item.tool === "handoff_to_bot");
      if (pending) { decideApproval(pending.id, entry.run.id, true); break; }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await work;
  })();
  return { sender, recipient, entry, conversation, dir: join(temp.path, "agent", "moments"), finished };
}
/** The run ended completed, the sender asked once, and the output recovery acted on the recipient's first response. */
function assertRecovered({ sender, entry, conversation }) {
  assert.equal(getRun(entry.run.id).status, "completed", getRun(entry.run.id).error);
  assert.equal(sender.requests.length, 1);
  assert.equal(listMessages(conversation.id).filter(row => row.name === "recover_output").length, 1, "the guard acted once, on the recipient's response");
}

test("after a handoff to a bot on Anthropic, a guard that acts on the recipient's response keeps nothing: the request held is the sender's", async () => {
  let turns = 0;
  const event = (response, value) => response.write(`event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`);
  const fixture = await handoffRun("anthropic", (_body, response, _count, request) => {
    if (request.method === "GET") return response.end(JSON.stringify({ id: "recipient-model", max_input_tokens: 200000, max_tokens: 4096 }));
    assert.equal(request.url, "/v1/messages");
    response.writeHead(200, { "content-type": "text/event-stream" });
    event(response, { type: "message_start", message: { model: "recipient-model", usage: { input_tokens: 100, output_tokens: 1 } } });
    event(response, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    // The first answer is cut off at the response limit; the second continues it to its end.
    event(response, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ++turns === 1 ? "Chapter 1: the beginning. Chapter 2: the" : " end." } });
    event(response, { type: "content_block_stop", index: 0 });
    event(response, { type: "message_delta", delta: { stop_reason: turns === 1 ? "max_tokens" : "end_turn" }, usage: { output_tokens: 50 } });
    event(response, { type: "message_stop" }); response.end();
  }, true);
  await fixture.finished;
  assertRecovered(fixture); assert.equal(turns, 2);
  // Requests over the Messages protocol are not held, so the cut-off response has no request to keep. What the run
  // still holds is the sender's last request, and it is not the request this response answered.
  assert.deepEqual(kept(keepRecordedMoments(Date.now(), runExists)), [], "no moment may pair the recipient's name with the sender's request");
  assert.deepEqual(listMoments(fixture.dir), []);
});

test("after a handoff to a bot on native Ollama, a guard that acts on the recipient's response keeps nothing either", async () => {
  let turns = 0;
  const fixture = await handoffRun("ollama", (_body, response, _count, request) => {
    if (request.url === "/api/show") return response.end(JSON.stringify({ model_info: { "llama.context_length": 32768 }, capabilities: ["tools"] }));
    if (request.url !== "/api/chat") { response.writeHead(404); return response.end("Not here"); }
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    response.end(`${JSON.stringify({ model: "recipient-model", message: { content: ++turns === 1 ? "Chapter 1: the beginning. Chapter 2: the" : " end." } })}\n`
      + JSON.stringify({ done: true, done_reason: turns === 1 ? "length" : "stop", prompt_eval_count: 100, eval_count: 50 }));
  }, true);
  await fixture.finished;
  assertRecovered(fixture); assert.equal(turns, 2);
  assert.deepEqual(kept(keepRecordedMoments(Date.now(), runExists)), [], "no moment may pair the recipient's name with the sender's request");
  assert.deepEqual(listMoments(fixture.dir), []);
});

test("after a handoff to a bot whose requests are held, the moment is the recipient's own request under the recipient's name", async () => {
  const fixture = await handoffRun("openai", (_body, response, count) => count === 1
    ? reply(response, { thinking: "Let me think about every release since the first one.", finish: "length" })
    : reply(response, { content: "Chapter 1: the beginning. Chapter 2: the end." }));
  await fixture.finished;
  assertRecovered(fixture); assert.equal(fixture.recipient.requests.length, 2);
  const written = keepRecordedMoments(Date.now(), runExists);
  assert.deepEqual(kept(written), [{ bot: "coder", connection: "peer", model: "recipient-model", case: "reasoning", sentTo: "recipient-model" }]);
  assert.deepEqual(JSON.parse(readFileSync(written[0], "utf8")).body, fixture.recipient.requests[0], "the request the lost response answered");
});

test("a request asked again within one round is a call of its own: the moment is the request the cut-off response answered", async () => {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const provider = await fakeProvider((_body, response, count) => {
    // The server refuses the first request for its size; the run loop sends a smaller one in the same round.
    if (count === 1) { response.writeHead(400); return response.end("maximum context length is 26624 tokens"); }
    if (count === 2) return reply(response, { thinking: "Let me think about every release since the first one.", finish: "length" });
    reply(response, { content: "The notes list three changes." });
  });
  cleanup.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "4096", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("Recorded moments and a request asked again");
  addMessage(conversation.id, "user", "Summarise the release notes.");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model"); cleanup.push(() => entry.dispose());
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: temp.path, runId: entry.run.id });
  assert.equal(outcome.status, "completed", outcome.reason); assert.equal(provider.requests.length, 3);
  const written = keepRecordedMoments(Date.now(), runExists);
  assert.equal(written.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(written[0], "utf8")).body, provider.requests[1]);
});

test("an answer a run holds back as unfinished is still a moment: the request that answer came from, and no later one", async () => {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const provider = await fakeProvider((_body, response, count) => count === 1 ? reply(response, { content: "Done, the file exists." })
    : count === 2 ? reply(response, { calls: [{ name: "write_file", args: { path: "out.txt", content: "Written.", expected_hash: "" } }] })
      : reply(response, { content: "out.txt is written now." }));
  cleanup.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "4096", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const conversation = createConversation("Recorded moments and a held answer");
  addMessage(conversation.id, "user", "Write out.txt.");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model"); cleanup.push(() => entry.dispose());
  saveContract(conversation.id, { objective: "Write out.txt", scope: [], constraints: [], acceptance: ["out.txt exists"], decisions: [], risks: [],
    proposedBy: "agent", runId: entry.run.id, checks: [{ kind: "file_exists", target: "out.txt", description: "The output file exists" }] });
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: temp.path, runId: entry.run.id });
  assert.equal(outcome.status, "completed", outcome.reason); assert.equal(provider.requests.length, 3);
  assert.ok(listMessages(conversation.id).some(row => /^TASK NOT FINISHED/.test(row.runtime_note ?? "")), "the first answer was held back");
  const written = keepRecordedMoments(Date.now(), runExists);
  assert.deepEqual(kept(written), [{ bot: "spark", connection: "test", model: "test-model", case: "", sentTo: "test-model" }]);
  const saved = JSON.parse(readFileSync(written[0], "utf8"));
  assert.equal(saved.moment.guard, "completion-blocked");
  assert.deepEqual(saved.body, provider.requests[0], "the request the held answer came from");
});

test("a guard marks the request of the call it names, and of no other call of the run", async () => {
  const first = {}, second = {};
  noteSentRequest("run", URL_SENT, '{"n":1}', 1, first);
  assert.equal(markGuardMoment("run", origin("run"), second), false, "the response of another call: its request is not the one held");
  assert.equal(markGuardMoment("run", origin("run")), false, "a guard that names no call cannot take the request of one");
  assert.equal(markGuardMoment("run", origin("run"), first), true, "the request stays held for the guard of its own call");
  const [moment] = takePendingMoments();
  assert.deepEqual(moment, { path: "/v1/chat/completions", body: '{"n":1}', at: 1, origin: origin("run") });
  // The run's next request replaces the held one, and with it the call a guard has to name.
  noteSentRequest("run", URL_SENT, '{"n":2}', 2, first); noteSentRequest("run", URL_SENT, '{"n":3}', 3, second);
  assert.equal(markGuardMoment("run", origin("run"), first), false);
  assert.equal(markGuardMoment("run", origin("run"), second), true);
  assert.equal(takePendingMoments()[0].body, '{"n":3}');
});

test("the provider holds a chat request under its caller's record of the call, and a request that is no chat turn changes nothing", async () => {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const title = JSON.stringify({ choices: [{ message: { content: "Release notes" } }] });
  const provider = await fakeProvider((body, response) => body.stream ? reply(response, { content: "Done." }) : response.end(title));
  cleanup.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("Recorded moments and helper requests");
  addMessage(conversation.id, "user", "Summarise the release notes.");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model"); cleanup.push(() => entry.dispose());
  const runId = entry.run.id, call = newTurnTelemetry();
  const cfg = { endpoint: resolveEndpoint("test"), model: "test-model", maxTokens: 512, enableThinking: false, temperature: 0.3 };
  await withTaskUsageContext(runId, () => streamTurn([{ role: "user", content: "Hello" }], cfg, { onDelta() {}, onThinking() {}, telemetry: call }));
  // Between a turn's response and the guard that acts on it the run may ask a model for something else: a summary
  // for the next prompt, a title, a lesson. Such a request is not held, and it does not take the turn's request away.
  assert.equal(await withTaskUsageContext(runId, () => completeText(resolveEndpoint("test"), "test-model", "Name this chat.", "Release notes")), "Release notes");
  assert.equal(provider.requests.length, 2);
  assert.equal(markGuardMoment(runId, origin(runId), newTurnTelemetry()), false, "another call's record does not name this request");
  assert.equal(markGuardMoment(runId, origin(runId), call), true);
  assert.deepEqual(JSON.parse(takePendingMoments()[0].body), provider.requests[0]);
});
