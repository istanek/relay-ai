import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages, setSetting } from "../lib/storage/db.ts";
import { adjustFromExperienceOffAt, harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { runChat } from "../lib/agent/llm.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { setAutonomyPaused } from "../lib/team/autonomy.ts";
import { markGuardMoment, noteSentRequest, takePendingMoments } from "../lib/models/sentRequest.ts";
import { keepRecordedMoments, listMoments } from "../lib/review/recordedMoments.ts";
import { POST as settingsRoutePost } from "../app/api/agent-settings/route.ts";
import { PATCH as approvalModeRoutePatch } from "../app/api/tool-approvals/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * "Let Relay adjust itself from experience" and the recorded moments (lib/review/recordedMoments.ts): the user's choice
 * is the one in force when a request is sent, and turning the switch off is kept to whatever the switch says afterwards.
 */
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
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "4096", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  return { root: temp.path, provider, dir: join(temp.path, "agent", "moments") };
}
function begun(root, request = "Summarise the release notes.") {
  const conversation = createConversation("Recorded moments and the switch");
  addMessage(conversation.id, "user", request);
  const entry = beginRun(conversation.id, root, "test", "test-model"); cleanup.push(() => entry.dispose());
  return { conversation, run: entry.run };
}
const runExists = id => Boolean(getRun(id));
const DAY = 86_400_000, URL_SENT = "http://127.0.0.1:9/v1/chat/completions", BODY = '{"messages":[{"role":"user","content":"Hello"}]}';
const origin = (run, conversation) => ({ runId: run.id, conversationId: conversation.id, botId: "spark", endpoint: "test", model: "test-model",
  guard: "output-recovery", variant: "reasoning" });
/** The user's switch, saved the way the settings are saved; at: when, where a test tells the time itself. */
const switchTo = (on, at) => saveHarnessSettings({ ...harnessSettings(), adjustFromExperience: on }, at);
/**
 * What is held in memory for a moment, read where lib/models/sentRequest.ts holds it: the last request of each run
 * under the run's id, and the marked ones. A guard finds a request the provider held only by naming its call, which a
 * test outside the run loop cannot do, so asking as a guard would say "nothing" of a held request as well. The tests
 * that turn the switch off in a run first find here what the run holds, so neither reading can pass by looking in the
 * wrong place.
 */
const held = () => globalThis.sparkSentRequests ?? new Map();
const marked = () => globalThis.sparkPendingMoments ?? [];
/** A response that spent its limit on thinking, which the output recovery acts on, and then the answer. */
const cutOffThenAnswer = (response, count) => count === 1
  ? reply(response, { thinking: "Let me think about every release since the first one.", finish: "length" })
  : reply(response, { content: "The notes list three changes." });
async function cutOffRun(root) {
  const { conversation, run } = begun(root);
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root, runId: run.id });
  assert.equal(outcome.status, "completed", outcome.reason);
  assert.ok(listMessages(conversation.id).some(row => row.name === "recover_output"), "the guard acted on the first response");
  return { conversation, run };
}

test("a request sent while the switch is off is not held at all", async () => {
  const { root, dir } = await setup((body, response, count) => cutOffThenAnswer(response, count));
  switchTo(false);
  await cutOffRun(root);
  assert.equal(held().size, 0, "not even the run's last request is held");
  assert.deepEqual(takePendingMoments(), [], "and the guard had nothing to mark");
  assert.deepEqual(listMoments(dir), []);
});

test("a request sent while the switch is off is never kept, also when the switch is on again before its response and before the tick", async () => {
  const { root, provider, dir } = await setup((body, response, count) => {
    // The request is on its way: the switch is turned on before the response to it comes.
    if (count === 1) switchTo(true);
    cutOffThenAnswer(response, count);
  });
  switchTo(false);
  // The daily pass runs while the switch is off, as in the review's reproduction.
  assert.deepEqual(keepRecordedMoments(Date.now(), runExists), []);
  await cutOffRun(root);
  assert.equal(provider.requests.length, 2); assert.equal(harnessSettings().adjustFromExperience, true);
  assert.deepEqual(keepRecordedMoments(Date.now() + 5000, runExists), [], "the request went out while the user had the switch off");
  assert.deepEqual(listMoments(dir), []);
});

test("turning the switch off between a request and its response lets the request go, also when it is on again at once", async () => {
  const heldAt = {};
  const { root, dir } = await setup((body, response, count) => {
    // Sent while the switch was on, so it is held; off and on again before the response comes.
    if (count === 1) { heldAt.sent = held().size; switchTo(false); heldAt.off = held().size; switchTo(true); }
    cutOffThenAnswer(response, count);
  });
  await cutOffRun(root);
  assert.equal(harnessSettings().adjustFromExperience, true);
  assert.deepEqual(heldAt, { sent: 1, off: 0 }, "the request on its way was held, and went as the switch was saved off");
  assert.deepEqual(marked(), [], "so the guard that acted on its response found nothing to mark");
  assert.deepEqual(keepRecordedMoments(Date.now() + 5000, runExists), [], "what was held when the switch went off is gone for good");
  assert.deepEqual(listMoments(dir), []);
});

test("turning the switch off between a guard's mark and the tick: the marked request is not written, also when it is on again", async () => {
  const { root, dir } = await setup((body, response, count) => cutOffThenAnswer(response, count));
  const { run } = await cutOffRun(root);
  // The guard marked the first request and the run's last one is held; no tick has come yet.
  assert.equal(marked().length, 1); assert.equal(held().has(run.id), true);
  switchTo(false);
  assert.equal(held().has(run.id), false, "the last request of the run went with the switch");
  assert.deepEqual(marked(), [], "and so did the marked one");
  switchTo(true);
  assert.deepEqual(keepRecordedMoments(Date.now() + 5000, runExists), [], "so the tick has nothing to write when the switch is on again");
  assert.deepEqual(listMoments(dir), []);
});

test("turning the switch off lets go at once of the last request of each run and of the marked ones, from the settings route too", async () => {
  await setup();
  const hold = () => {
    noteSentRequest("run-marked", URL_SENT, BODY); noteSentRequest("run-held", URL_SENT, BODY);
    assert.equal(markGuardMoment("run-marked", origin({ id: "run-marked" }, { id: "chat" })), true);
  };
  hold(); switchTo(false);
  assert.equal(markGuardMoment("run-held", origin({ id: "run-held" }, { id: "chat" })), false);
  assert.deepEqual(takePendingMoments(), []);
  // The route the settings are saved by.
  switchTo(true); hold();
  const saved = await settingsRoutePost(await withSettingsRevision(new Request("http://localhost/api/agent-settings",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...harnessSettings(), maxOutputTokens: 512, adjustFromExperience: false }) })));
  assert.equal(saved.status, 200); assert.equal(harnessSettings().adjustFromExperience, false);
  assert.equal(markGuardMoment("run-held", origin({ id: "run-held" }, { id: "chat" })), false);
  assert.deepEqual(takePendingMoments(), []);
  // Saving while it is on drops nothing.
  switchTo(true); hold(); switchTo(true);
  assert.equal(markGuardMoment("run-held", origin({ id: "run-held" }, { id: "chat" })), true);
  assert.equal(takePendingMoments().length, 2);
});

test("off and on again within one tick: the moments kept before still go at the next daily pass, and a request sent after stays", async () => {
  const { root, dir } = await setup();
  const { conversation, run } = begun(root), t0 = Date.now();
  const mark = at => { noteSentRequest(run.id, URL_SENT, BODY, at); return markGuardMoment(run.id, origin(run, conversation)); };
  assert.equal(mark(t0), true);
  assert.equal(keepRecordedMoments(t0 + 1000, runExists).length, 1);
  // Off and on again between two ticks: no tick, and so no daily pass, ever sees the switch off.
  switchTo(false, t0 + 2000); switchTo(true, t0 + 2001);
  assert.deepEqual(keepRecordedMoments(t0 + 5000, runExists), []);
  // The daily pass comes with the switch on, and the moment kept before the switch was off goes all the same.
  assert.deepEqual(keepRecordedMoments(t0 + 1000 + DAY, runExists), []);
  assert.deepEqual(listMoments(dir), [], "turning the switch off removes what was kept, whatever the switch says at the pass");
  // A request sent after the switch is on again is kept, and stays over the passes that follow.
  assert.equal(mark(t0 + DAY + 3000), true);
  assert.equal(keepRecordedMoments(t0 + DAY + 5000, runExists).length, 1);
  assert.deepEqual(keepRecordedMoments(t0 + 2 * DAY + 5000, runExists), []);
  assert.deepEqual(listMoments(dir).map(moment => moment.at), [t0 + DAY + 3000]);
});

test("when the switch was last off is stored: the app closing before the daily pass does not save the moments kept before", async () => {
  const { root, dir } = await setup();
  const { conversation, run } = begun(root), t0 = Date.now();
  noteSentRequest(run.id, URL_SENT, BODY, t0); markGuardMoment(run.id, origin(run, conversation));
  assert.equal(keepRecordedMoments(t0 + 1000, runExists).length, 1);
  switchTo(false, t0 + 2000); switchTo(true, t0 + 2001);
  // The app closes and starts again: nothing is held in memory, and the first tick after a start is a pass.
  delete globalThis.sparkSentRequests; delete globalThis.sparkPendingMoments; delete globalThis.sparkMomentPassNext;
  assert.deepEqual(keepRecordedMoments(t0 + 60_000, runExists), []);
  assert.deepEqual(listMoments(dir), []);
});

test("off across a daily pass: the kept moments go, and a run that worked meanwhile leaves nothing to write when the switch is on again", async () => {
  const { root, dir } = await setup((body, response, count) => cutOffThenAnswer(response, count));
  const kept = begun(root), t0 = Date.now();
  noteSentRequest(kept.run.id, URL_SENT, BODY, t0); markGuardMoment(kept.run.id, origin(kept.run, kept.conversation));
  assert.equal(keepRecordedMoments(t0 + 1000, runExists).length, 1);
  switchTo(false);
  // A run works while the switch is off, and a guard acts in it.
  await cutOffRun(root);
  assert.equal(listMoments(dir).length, 1, "the kept moment waits for the daily pass");
  assert.deepEqual(keepRecordedMoments(t0 + 1000 + DAY, runExists), []);
  assert.deepEqual(listMoments(dir), []);
  switchTo(true);
  assert.deepEqual(keepRecordedMoments(t0 + 2000 + DAY, runExists), []);
  assert.deepEqual(keepRecordedMoments(t0 + 1000 + 2 * DAY, runExists), []);
  assert.deepEqual(listMoments(dir), []);
});

test("off with no time stored, as a profile has it whose switch was saved off before the time was kept: nothing is written and the kept moments go", async () => {
  const { root, dir } = await setup();
  const { conversation, run } = begun(root), t0 = Date.now();
  const mark = at => { noteSentRequest(run.id, URL_SENT, BODY, at); return markGuardMoment(run.id, origin(run, conversation)); };
  assert.equal(mark(t0), true);
  assert.equal(keepRecordedMoments(t0 + 1000, runExists).length, 1);
  // The settings row alone says off, as the app saved it before it stored the time, and as a backup of that day
  // brings it back: no time is stored, and nothing held in memory was let go.
  setSetting("harness.settings", JSON.stringify({ ...harnessSettings(), adjustFromExperience: false }));
  assert.equal(harnessSettings().adjustFromExperience, false); assert.equal(adjustFromExperienceOffAt(), 0);
  // Off is enough for the tick: a request that is marked all the same is not written.
  assert.equal(mark(t0 + 2000), true);
  assert.deepEqual(keepRecordedMoments(t0 + 5000, runExists), [], "off writes nothing, with or without a stored time");
  assert.equal(listMoments(dir).length, 1, "the kept moment waits for the daily pass");
  // The app starts with the switch off: nothing is held in memory, and the first tick after a start is a pass.
  delete globalThis.sparkSentRequests; delete globalThis.sparkPendingMoments; delete globalThis.sparkMomentPassNext;
  assert.deepEqual(keepRecordedMoments(t0 + 60_000, runExists), []);
  assert.deepEqual(listMoments(dir), [], "off removes every kept moment, with or without a stored time");
});

test("a save with the switch on stores no time: pausing work without you, the approval mode and a save of the settings remove no kept moment", async () => {
  const { root, dir } = await setup();
  const { conversation, run } = begun(root), t0 = Date.now();
  const mark = at => { noteSentRequest(run.id, URL_SENT, BODY, at); return markGuardMoment(run.id, origin(run, conversation)); };
  assert.equal(mark(t0), true);
  assert.equal(keepRecordedMoments(t0 + 1000, runExists).length, 1);
  // The run is over, and it still exists: the settings route saves only while no run is running.
  finishRun(run.id, "completed");
  // The settings are saved whole by whoever changes one of them: the Tasks panel, the approval mode in the chat, Settings.
  setAutonomyPaused(true); setAutonomyPaused(false);
  const mode = await approvalModeRoutePatch(new Request("http://localhost/api/tool-approvals",
    { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalMode: "ask" }) }));
  const saved = await settingsRoutePost(await withSettingsRevision(new Request("http://localhost/api/agent-settings",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...harnessSettings(), maxOutputTokens: 512 }) })));
  assert.deepEqual([mode.status, saved.status], [200, 200]);
  switchTo(true, t0 + 2000);
  const { approvalMode, maxOutputTokens, adjustFromExperience } = harnessSettings();
  assert.deepEqual({ approvalMode, maxOutputTokens, adjustFromExperience }, { approvalMode: "ask", maxOutputTokens: 512, adjustFromExperience: true });
  assert.equal(adjustFromExperienceOffAt(), 0, "the switch was never off, so no time says when it last was");
  assert.deepEqual(keepRecordedMoments(t0 + 1000 + DAY, runExists), []);
  assert.deepEqual(listMoments(dir).map(moment => moment.at), [t0], "the daily pass after those saves leaves what was kept");
  // Once the switch was off, the time stored is that of the save that turned it off: a later save with it on does not move it.
  switchTo(false, t0 + DAY + 2000); switchTo(true, t0 + DAY + 2001);
  assert.equal(mark(t0 + DAY + 3000), true);
  assert.equal(keepRecordedMoments(t0 + DAY + 5000, runExists).length, 1);
  setAutonomyPaused(true); setAutonomyPaused(false); switchTo(true, t0 + DAY + 6000);
  assert.equal(adjustFromExperienceOffAt(), t0 + DAY + 2000);
  assert.deepEqual(keepRecordedMoments(t0 + 1000 + 2 * DAY, runExists), []);
  assert.deepEqual(listMoments(dir).map(moment => moment.at), [t0 + DAY + 3000], "a request sent after the switch was on again stays over those saves");
});
