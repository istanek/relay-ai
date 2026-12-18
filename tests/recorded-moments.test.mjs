import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, getRun, listMessages, saveContract } from "../lib/storage/db.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { runChat } from "../lib/agent/llm.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { completeText, readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { bots, getBot } from "../lib/team/bots.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { evaluateFinalAnswer } from "../lib/agent/runLoopCompletion.ts";
import { withTaskUsageContext } from "../lib/team/taskUsageContext.ts";
import { recordGoogleSource } from "../lib/integrations/googleWorkspacePolicy.ts";
import { markGuardMoment, noteSentRequest, takePendingMoments, PENDING_MOMENTS, SENT_CHARS, SENT_RUNS } from "../lib/models/sentRequest.ts";
import { forgetConversationMoments, forgetMoments, keepMoment, keepRecordedMoments, listMoments, momentOrigin, momentsDir, pruneMoments,
  MOMENTS_KEPT, MOMENT_DAYS } from "../lib/review/recordedMoments.ts";
import { readRecording } from "../scripts/request-replay.mjs";
import { applyTransforms } from "../scripts/request-replay-core.mjs";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  takePendingMoments(); delete globalThis.sparkSentRequests; delete globalThis.sparkMomentPassNext;
  closeDb(); for (const fn of cleanup.splice(0).reverse()) await fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup(handler = (body, response) => reply(response, { content: "Done." })) {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const provider = await fakeProvider(handler); cleanup.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "4096", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  return { root: temp.path, provider, dir: join(temp.path, "agent", "moments") };
}
function begun(root, request = "Summarise the release notes.") {
  const conversation = createConversation("Recorded moments");
  addMessage(conversation.id, "user", request);
  const entry = beginRun(conversation.id, root, "test", "test-model"); cleanup.push(() => entry.dispose());
  return { conversation, run: entry.run };
}
const runExists = id => Boolean(getRun(id));
const DAY = 86_400_000;
const origin = (run, conversation, extra = {}) => ({ runId: run.id ?? run, conversationId: conversation.id ?? conversation, botId: "spark", endpoint: "test",
  model: "test-model", guard: "output-recovery", variant: "reasoning", ...extra });
const pendingMoment = (at, run, conversation, body = '{"model":"test-model","messages":[{"role":"user","content":"Hello"}]}') =>
  ({ path: "/v1/chat/completions", body, at, origin: origin(run, conversation) });

test("the request whose response spent its limit on thinking is kept as a moment, as it went over the wire", async () => {
  const { root, provider, dir } = await setup((body, response, count) => count === 1
    ? reply(response, { thinking: "Let me think about every release since the first one.", finish: "length" })
    : reply(response, { content: "The notes list three changes." }));
  const { conversation, run } = begun(root);
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root, runId: run.id });
  assert.equal(outcome.status, "completed", outcome.reason); assert.equal(provider.requests.length, 2);
  assert.ok(listMessages(conversation.id).some(row => row.name === "recover_output"));
  // The run loop only marked the request: nothing is on disk until the tick keeps it.
  assert.deepEqual(listMoments(dir), []);
  const now = Date.now(), written = keepRecordedMoments(now, runExists);
  assert.equal(written.length, 1);
  const saved = JSON.parse(readFileSync(written[0], "utf8"));
  assert.deepEqual(Object.keys(saved), ["schema", "at", "path", "moment", "body"]);
  assert.equal(saved.schema, "recorded-request-v1"); assert.equal(saved.path, "/v1/chat/completions");
  assert.deepEqual(saved.moment, origin(run, conversation));
  assert.deepEqual(saved.body, provider.requests[0], "the first request, not the one that asked again");
  const asked = message => message.role === "user" && String(message.content).includes("Summarise the release notes.");
  assert.ok(saved.body.stream && saved.body.messages.some(asked));
  assert.deepEqual(momentOrigin(written[0]), origin(run, conversation));
  assert.deepEqual(listMoments(dir).map(moment => [moment.conversationId, moment.runId]), [[conversation.id, run.id]]);
  // The replay script reads it as a recording of its own, and a variant applies to it.
  const recording = readRecording(saved);
  assert.equal(recording.path, "/v1/chat/completions"); assert.deepEqual(recording.body, provider.requests[0]);
  assert.equal(applyTransforms(recording.body, [{ set: { max_tokens: 512 } }]).max_tokens, 512);
  // Marked once, kept once: the next tick has nothing to write, and the answered request was never marked.
  assert.deepEqual(keepRecordedMoments(now + 5000, runExists), []);
  assert.equal(readdirSync(dir).length, 1);
});

test("an answer cut off at the limit is a moment of its own case, and a request that is no chat turn is never held", async () => {
  const title = JSON.stringify({ choices: [{ message: { content: "Release notes" } }] });
  const { root, dir } = await setup((body, response, count) => !body.stream ? response.end(title)
    : count === 1 ? reply(response, { content: "Chapter 1: the beginning. Chapter 2: the", finish: "length" }) : reply(response, { content: " end." }));
  const { conversation, run } = begun(root);
  await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root, runId: run.id });
  const [file] = keepRecordedMoments(Date.now(), runExists);
  assert.equal(momentOrigin(file).variant, "prose");
  // A request without a stream (a title, a lesson check) is not a chat turn: it replaces nothing and is not held.
  const other = begun(root);
  await withTaskUsageContext(other.run.id, () => completeText(resolveEndpoint("test"), "test-model", "Name this chat.", "Release notes"));
  assert.equal(markGuardMoment(other.run.id, origin(other.run, other.conversation)), false);
  assert.equal(listMoments(dir).length, 1);
});

test("an answer held back because the task is not finished is a moment too: the request it came from", async () => {
  const { root } = await setup();
  const { conversation, run } = begun(root, "Write out.txt.");
  const ctx = { conversationId: conversation.id, runId: run.id, root, emit: () => {}, settings: readConfig(), roster: bots(), maxRounds: 8,
    summaryReserveMs: 1000, summaryTimeReached: () => false, progress: new RunProgress() };
  const deps = { ctx, speaker: { bot: getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 },
    guard: { pendingReply: false, repair: false, repairs: 0 }, counters: { semanticRepairs: 0, outputRecoveries: 0, streamRecoveries: 0 },
    verdict: { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false },
    ledger: { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "test-model",
      modelsUsed: new Set(["Test: test-model"]) }, identity: () => {} };
  saveContract(conversation.id, { objective: "Write out.txt", scope: [], constraints: [], acceptance: ["out.txt exists"], decisions: [], risks: [],
    proposedBy: "agent", runId: run.id, checks: [{ kind: "file_exists", target: "out.txt", description: "The output file exists" }] });
  const body = JSON.stringify({ model: "test-model", stream: true, messages: [{ role: "user", content: "Write out.txt." }] });
  noteSentRequest(run.id, "http://127.0.0.1:9/v1/chat/completions", body);
  const answer = { round: 0, storedId: "stored-1", content: "Done, the file exists.", retractCandidate: () => {}, markCorrected: () => {} };
  assert.equal(await evaluateFinalAnswer(deps, answer), "continue", "the answer is held back: the file is missing");
  const [file] = keepRecordedMoments(Date.now(), runExists);
  assert.deepEqual(momentOrigin(file), origin(run, conversation, { guard: "completion-blocked", variant: "" }));
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).body, JSON.parse(body));
});

test("nothing is kept while the switch is off, for a chat with Google sources, for a run that is gone, or for a request too large to hold", async () => {
  const { root, dir } = await setup();
  const { conversation, run } = begun(root), now = Date.now();
  const mark = (target = run, chat = conversation, body = '{"messages":[{"role":"user","content":"Hello"}]}') => {
    noteSentRequest(target.id, "http://127.0.0.1:9/v1/chat/completions", body, now);
    return markGuardMoment(target.id, origin(target, chat));
  };
  // Too large: the request is not held, so there is nothing to mark.
  assert.equal(mark(run, conversation, `{"messages":[{"role":"user","content":"${"x".repeat(SENT_CHARS)}"}]}`), false);
  // A run that is gone by the time the tick comes.
  assert.equal(mark(), true);
  assert.deepEqual(keepRecordedMoments(now, () => false), []);
  // A chat with Google sources.
  const google = begun(root); recordGoogleSource(google.conversation.id, "fixture-account", "gmail");
  assert.equal(mark(google.run, google.conversation), true);
  assert.deepEqual(keepRecordedMoments(now, runExists), []);
  // Kept while the switch is on.
  assert.equal(mark(), true);
  assert.equal(keepRecordedMoments(now, runExists).length, 1);
  // Off: a marked request is dropped, and at the next daily pass what was kept goes too.
  saveHarnessSettings({ ...harnessSettings(), adjustFromExperience: false });
  assert.equal(mark(), true);
  assert.deepEqual(keepRecordedMoments(now + 1000, runExists), []);
  assert.equal(listMoments(dir).length, 1, "not a day later yet");
  assert.deepEqual(keepRecordedMoments(now + DAY + 1, runExists), []);
  assert.deepEqual(listMoments(dir), []);
  assert.deepEqual(takePendingMoments(), [], "nothing stays marked after a tick");
});

test("a key the app knows is masked in the kept request", async () => {
  const { root } = await setup();
  process.env.LLM_TEST_API_KEY = "sk-moment-fixture-0123456789";
  const { conversation, run } = begun(root);
  const sent = { messages: [{ role: "tool", content: "Authorization: Bearer sk-moment-fixture-0123456789" }] };
  noteSentRequest(run.id, "http://127.0.0.1:9/v1/chat/completions", JSON.stringify(sent));
  markGuardMoment(run.id, origin(run, conversation));
  const [file] = keepRecordedMoments(Date.now(), runExists), text = readFileSync(file, "utf8");
  assert.ok(!text.includes("sk-moment-fixture-0123456789"));
  assert.equal(JSON.parse(text).body.messages[0].content, "Authorization: Bearer [redacted]");
});

test("the bounds: the newest forty, none older than thirty days, none whose run is gone, and a deleted chat takes its moments", () => {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const dir = join(temp.path, "moments"), now = Date.UTC(2026, 11, 18);
  for (let index = 0; index < MOMENTS_KEPT + 5; index++)
    assert.ok(keepMoment(dir, pendingMoment(now - index * 60_000, `run${index}`, index % 2 ? "chatodd" : "chateven")));
  keepMoment(dir, pendingMoment(now - (MOMENT_DAYS + 1) * DAY, "runold", "chatold"));
  writeFileSync(join(dir, "notes.txt"), "not a moment");
  assert.equal(keepMoment(dir, pendingMoment(now, "run/../escape", "chat")), null, "an id that cannot name a file keeps nothing");
  assert.equal(listMoments(dir).length, MOMENTS_KEPT + 6);
  assert.equal(listMoments(dir)[0].runId, "run0", "newest first");
  // Over the count and the age: six go, the newest forty stay.
  assert.equal(pruneMoments(dir, now), 6);
  assert.deepEqual(listMoments(dir).map(moment => moment.runId), Array.from({ length: MOMENTS_KEPT }, (_, index) => `run${index}`));
  // A run that is gone takes its moment, and the place it held is not given to an older one that already went.
  assert.equal(pruneMoments(dir, now, runId => runId !== "run3"), 1);
  assert.ok(!listMoments(dir).some(moment => moment.runId === "run3"));
  // A deleted chat.
  const odd = listMoments(dir).filter(moment => moment.conversationId === "chatodd").length;
  assert.equal(forgetMoments(dir, ["chatodd", "unknown"]), odd);
  assert.ok(listMoments(dir).every(moment => moment.conversationId === "chateven"));
  assert.ok(existsSync(join(dir, "notes.txt")), "a file that is not a moment is left alone");
  assert.equal(momentOrigin(join(dir, "notes.txt")), null);
  assert.deepEqual(listMoments(join(temp.path, "missing")), []);
});

test("deleting a chat forgets its moments through the app's own folder, and without a home on disk nothing is kept", async () => {
  const { root, dir } = await setup();
  const { conversation, run } = begun(root), other = begun(root);
  for (const [target, chat] of [[run, conversation], [other.run, other.conversation]]) {
    noteSentRequest(target.id, "http://127.0.0.1:9/v1/chat/completions", '{"messages":[{"role":"user","content":"Hello"}]}');
    markGuardMoment(target.id, origin(target, chat));
  }
  assert.equal(keepRecordedMoments(Date.now(), runExists).length, 2);
  assert.equal(momentsDir(), dir);
  assert.equal(forgetConversationMoments([conversation.id]), 1);
  assert.deepEqual(listMoments(dir).map(moment => moment.conversationId), [other.conversation.id]);
  assert.equal(forgetConversationMoments([]), 0);
  assert.equal(momentsDir(null), null);
});

test("what is held in memory is bounded: the last request of four runs and four marked ones", () => {
  for (let index = 0; index <= SENT_RUNS; index++) noteSentRequest(`run${index}`, "http://127.0.0.1:9/v1/chat/completions", `{"n":${index}}`, index);
  assert.equal(markGuardMoment("run0", origin("run0", "chat")), false, "the oldest run's request was let go");
  noteSentRequest("run1", "http://127.0.0.1:9/v1/chat/completions", '{"n":"newer"}', 9);
  assert.equal(markGuardMoment("run1", origin("run1", "chat")), true);
  assert.equal(markGuardMoment("run1", origin("run1", "chat")), false, "a request is marked once");
  assert.equal(markGuardMoment(undefined, origin("none", "chat")), false);
  noteSentRequest(undefined, "http://127.0.0.1:9/v1/chat/completions", "{}");
  const [first] = takePendingMoments();
  assert.deepEqual([first.body, first.path, first.at, first.origin.runId], ['{"n":"newer"}', "/v1/chat/completions", 9, "run1"]);
  assert.deepEqual(takePendingMoments(), []);
  for (let index = 0; index <= PENDING_MOMENTS; index++) {
    noteSentRequest(`late${index}`, "not a url", "{}", index);
    markGuardMoment(`late${index}`, origin(`late${index}`, "chat"));
  }
  const marked = takePendingMoments();
  assert.deepEqual(marked.map(moment => moment.origin.runId), ["late1", "late2", "late3", "late4"]);
  assert.equal(marked[0].path, "/chat/completions", "a base URL that is no URL keeps the plain path");
});
