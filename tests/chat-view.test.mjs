import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chatViewReducer, EMPTY_CHAT_VIEW } from "../lib/client/chatView.ts";
import { panelShown, sessionShown, teamView } from "../lib/client/taskPanelState.ts";
import { newTurn, snapshotPreview } from "../lib/client/chatTurns.ts";

const spark = { id: "spark", name: "Spark", avatar: "S", color: "#000" }, mia = { id: "mia", name: "Mia", avatar: "M", color: "#111" };
const run = (id, status = "completed", extra = {}) => ({ id, conversation_id: "c1", status, workspace: "C:\\ws", endpoint: "test", model: "m", started: 1, ended: status === "running" ? null : 2, error: "", stats: "", receipt: "", ...extra });
const conversation = { id: "c1", bot_id: "spark", title: "Chat", model: "m", endpoint: "test", created: 1, updated: 2 };
const snapshot = (runs = [], extra = {}) => ({ conversation, messages: [], runs, plan: [{ step: "Read", status: "completed" }], contract: null, ...extra });
const reduce = (state, ...actions) => actions.reduce(chatViewReducer, state);
const stream = (state, event, turnId = "turn-1", extra = {}) => chatViewReducer(state, { type: "streamEvent", turnId, conversationId: "c1", fallbackBotId: "spark", event, ...extra });
const started = () => reduce(EMPTY_CHAT_VIEW, { type: "runStarted", resume: false }, { type: "turnAdded", id: "turn-1", question: "Q", attachments: [] });

test("a concurrent send refused before run creation does not invent a failed task or remove real history", () => {
  const history = { ...newTurn("history", "Build a website", []), run: run("built"), done: true };
  const pending = { ...started(), turns: [history, ...started().turns] };
  const refused = reduce(pending, { type: "turnNotStarted", turnId: "turn-1" }, { type: "runFinished", turnId: "turn-1" });
  assert.deepEqual(refused.turns, [history]);
  assert.equal(refused.running, false);
  assert.deepEqual(reduce(refused, { type: "turnNotStarted", turnId: "history" }).turns, [history], "Never remove a real run");
});

test("recovery removes a stale coding label after an ordinary turn and restores a saved coding team", () => {
  const pair = { orchestratorBotId: "spark", workerBotId: "mia" };
  const codingChat = { ...conversation, bot_id: "mia", coding: pair };
  const state = { ...started(), openedConversation: codingChat };
  const ordinary = { ...conversation, bot_id: "mia" };
  const recovered = chatViewReducer(state, { type: "recovered", snapshot: snapshot([run("plain")], { conversation: ordinary }), turns: [newTurn("plain", "Explain it", [])] });
  assert.equal(recovered.openedConversation.coding, undefined);
  assert.equal(recovered.openedConversation.bot_id, "mia");
  const coding = chatViewReducer(recovered, { type: "recovered", snapshot: snapshot([run("coding", "running", { coding: pair })], { conversation: codingChat }), turns: null });
  assert.deepEqual(coding.openedConversation.coding, pair); assert.equal(coding.turns, recovered.turns);
});

test("detach returns the frozen initial state, so a new per-conversation field cannot exist without a reset value", () => {
  const busy = reduce(EMPTY_CHAT_VIEW, { type: "runStarted", resume: false }, { type: "turnAdded", id: "t", question: "Q", attachments: [] }, { type: "notice", notice: "Save first" },
    { type: "reviewOpened", target: { kind: "snippet", content: "x", language: "ts" } }, { type: "routingFinished", offer: { bot: mia, reason: "r", question: "q", attachments: [] } }, { type: "tick", seconds: 3 });
  assert.equal(chatViewReducer(busy, { type: "detach" }), EMPTY_CHAT_VIEW, "Same reference, not a copy.");
  assert.ok(Object.isFrozen(EMPTY_CHAT_VIEW)); assert.ok(Object.isFrozen(EMPTY_CHAT_VIEW.turns)); assert.ok(Object.isFrozen(EMPTY_CHAT_VIEW.plan));
  assert.deepEqual(Object.keys(EMPTY_CHAT_VIEW).sort(), ["closedPreviewRunId", "contextInfo", "contract", "conversationLoading", "elapsed", "openedConversation", "panel", "plan", "reviewNotice", "reviewTarget", "routingChecking", "routingOffer", "runId", "running", "stopping", "transport", "turnRedirects", "turns"]);
  assert.ok(Object.isFrozen(EMPTY_CHAT_VIEW.turnRedirects));
});

test("opening a conversation loads its snapshot; a running run keeps the indicator and elapsed time, a finished one clears them", () => {
  // The prior state carries a context estimate and a tracked run, so the reset of contextInfo and the adoption of the snapshot's run are observable.
  const ticking = stream(stream(reduce(started(), { type: "tick", seconds: 4 }), { type: "context", estimatedTokens: 10, limit: 100, omittedMessages: 0 }), { type: "run", run: run("r0", "running") });
  assert.equal(ticking.runId, "r0"); assert.equal(ticking.contextInfo.estimatedTokens, 10);
  const openedRunning = chatViewReducer(ticking, { type: "opened", snapshot: snapshot([run("r1", "running")], { contract: { objective: "o", scope: [], constraints: [], acceptance: [], checks: [], decisions: [], risks: [], proposedBy: "agent", runId: "r1" } }), turns: [newTurn("turn-1", "Q", [])] });
  assert.equal(openedRunning.running, true); assert.equal(openedRunning.runId, "r1"); assert.equal(openedRunning.elapsed, 0); assert.equal(openedRunning.contract.objective, "o"); assert.equal(openedRunning.contextInfo, null);
  assert.equal(openedRunning.openedConversation, conversation); assert.equal(openedRunning.turns.length, 1); assert.deepEqual(openedRunning.plan, [{ step: "Read", status: "completed" }]);
  const openedDone = chatViewReducer(ticking, { type: "opened", snapshot: snapshot([run("r1")], { plan: undefined, contract: undefined }), turns: [] });
  assert.equal(openedDone.running, false); assert.equal(openedDone.runId, null); assert.equal(openedDone.elapsed, 0); assert.deepEqual(openedDone.plan, []); assert.equal(openedDone.contract, null);
  assert.equal(chatViewReducer(EMPTY_CHAT_VIEW, { type: "loading", loading: true }).conversationLoading, true);
  assert.equal(chatViewReducer(EMPTY_CHAT_VIEW, { type: "conversationCreated", conversation }).openedConversation, conversation);
});

test("a fresh request clears plan and contract, Continue keeps them, and switching bots keeps the run alive", () => {
  const withPlan = reduce(EMPTY_CHAT_VIEW, { type: "opened", snapshot: snapshot([run("r0", "running")]), turns: [newTurn("old", "Old", [])] }, { type: "reviewOpened", target: { kind: "snippet", content: "x", language: "ts" } });
  assert.equal(withPlan.runId, "r0", "The prior state tracks a run, so runStarted's reset is observable.");
  const fresh = chatViewReducer(withPlan, { type: "runStarted", resume: false });
  assert.deepEqual([fresh.running, fresh.stopping, fresh.runId, fresh.plan, fresh.contract], [true, false, null, [], null]);
  const resumed = chatViewReducer({ ...withPlan, contract: { objective: "keep" } }, { type: "runStarted", resume: true });
  assert.deepEqual(resumed.plan, [{ step: "Read", status: "completed" }]); assert.equal(resumed.contract.objective, "keep");
  const switched = chatViewReducer(fresh, { type: "botSwitched" });
  assert.deepEqual(switched.turns, []); assert.equal(switched.reviewTarget, null); assert.equal(switched.running, true, "botSwitched is not detach.");
  const added = chatViewReducer(switched, { type: "turnAdded", id: "turn-1", question: "Q", attachments: [] });
  assert.deepEqual(added.turns, [{ id: "turn-1", question: "Q", attachments: [], stages: [], thinking: "", reply: "", stats: null, error: null, done: false }]); assert.equal(added.running, true);
});

test("a server continuation finished between polls replaces the Team attempt without reopening closed UI or changing an editor target", () => {
  const previous = { ...EMPTY_CHAT_VIEW, openedConversation: conversation,
    panel: { ...EMPTY_CHAT_VIEW.panel, open: true, runId: "before" } };
  const observed = { type: "polled", snapshot: snapshot([run("before"), run("after")]), turns: [{ ...newTurn("latest", "Follow-up", []), run: run("after"), done: true }] };
  const next = chatViewReducer(previous, observed);
  assert.equal(next.panel.runId, "after"); assert.equal(next.running, false); assert.equal(next.runId, null);
  assert.equal(chatViewReducer(next, observed), next, "An unchanged completed snapshot should not keep rerendering.");
  const closed = chatViewReducer({ ...previous, panel: { ...previous.panel, open: false, dismissed: true } }, observed);
  assert.equal(closed.panel.runId, "after"); assert.equal(closed.panel.open, false); assert.equal(closed.panel.dismissed, true);
  for (const tab of ["code", "browser"]) {
    const inspecting = { ...previous.panel, tab, code: { kind: "file", path: "saved.ts", root: "C:\\ws", runId: "before" } };
    assert.equal(chatViewReducer({ ...previous, panel: inspecting }, observed).panel, inspecting);
  }
  const locked = { ...previous.panel, locked: true };
  assert.equal(chatViewReducer({ ...previous, panel: locked }, observed).panel, locked);
});

test("stream events update only their turn: stages merge by id, text accumulates on the last speaker, replace_reply marks the rejected part withdrawn", () => {
  let state = started();
  state = stream(state, { type: "stage", id: "s1", label: "Reading a file", icon: "docs", state: "active" });
  assert.deepEqual(state.turns[0].stages.map(stage => [stage.id, stage.botId, stage.state]), [["s1", "spark", "active"]], "A stage before any speaker is attributed to the sending bot.");
  state = stream(state, { type: "stage", id: "s2", label: "Late", icon: "docs", state: "done" });
  assert.equal(state.turns[0].stages.length, 1, "A first-seen stage that is already done is not added.");
  state = stream(state, { type: "speaker", messageId: "m1", bot: mia });
  state = stream(state, { type: "stage", id: "s3", label: "Writing a file", icon: "draft", state: "active" });
  assert.equal(state.turns[0].stages[1].botId, "mia", "After a speaker, new stages belong to that bot.");
  state = stream(state, { type: "stage", id: "s1", label: "", icon: undefined, state: "done", detail: "notes.md - 12 bytes" });
  assert.deepEqual(state.turns[0].stages[0], { ...state.turns[0].stages[0], label: "Reading a file", icon: "docs", state: "done", detail: "notes.md - 12 bytes" });
  state = stream(state, { type: "thinking", delta: "hm " }); state = stream(state, { type: "delta", text: "Hello" }); state = stream(state, { type: "delta", text: " world" });
  assert.equal(state.turns[0].reply, "Hello world"); assert.equal(state.turns[0].thinking, "hm ");
  // s3 started while m1 was speaking, so it rides with that round as well as in the turn's flat list: that pairing
  // is what lets the transcript show a step where it happened instead of in a box at the end.
  assert.deepEqual(state.turns[0].responses.map(({ steps: _steps, ...part }) => part), [{ id: "m1", bot: mia, content: "Hello world", thinking: "hm " }]);
  assert.deepEqual(state.turns[0].responses[0].steps.map(step => [step.id, step.state]), [["s3", "active"]]);
  // A step that began before anyone was speaking belongs to no round, and stays in the flat list only.
  assert.ok(state.turns[0].stages.some(stage => stage.id === "s1"));
  state = stream(state, { type: "speaker", messageId: "m2", bot: spark }); state = stream(state, { type: "delta", text: "Draft" });
  assert.equal(state.turns[0].responses[1].content, "Draft");
  // A withdrawn round is kept and marked, never removed: the user was reading it, and deleting it was the text
  // disappearing mid-sentence. presentResponses folds it away and the replacement is written below it.
  state = stream(state, { type: "replace_reply", text: "Hello world", rejectedMessageId: "m2", reason: "Replaced after review: an unsupported claim." });
  assert.equal(state.turns[0].reply, "Hello world"); assert.deepEqual(state.turns[0].responses.map(part => part.id), ["m1", "m2"]);
  assert.equal(state.turns[0].responses[1].withdrawn, "Replaced after review: an unsupported claim.");
  assert.equal(state.turns[0].responses[1].content, "Draft", "The withdrawn text is still there to be folded away.");
  // A round that wrote nothing has nothing to fold: it goes, so an empty bubble is not left behind.
  state = stream(state, { type: "speaker", messageId: "m3", bot: spark });
  state = stream(state, { type: "replace_reply", text: "Hello world", rejectedMessageId: "m3" });
  assert.deepEqual(state.turns[0].responses.map(part => part.id), ["m1", "m2"]);
  state = stream(state, { type: "stats", stats: { ms: 1, promptTokens: 1, completionTokens: 1, tokensPerSecond: 1, estimated: false, model: "m", endpoint: "test" } });
  state = stream(state, { type: "error", message: "boom" });
  assert.equal(state.turns[0].stats.model, "m"); assert.equal(state.turns[0].error, "boom"); assert.equal(state.turns[0].done, false, "error does not end the turn by itself.");
  state = stream(state, { type: "done" }); assert.equal(state.turns[0].done, true);
  const other = stream(state, { type: "delta", text: "elsewhere" }, "turn-9");
  assert.equal(other.turns[0].reply, "Hello world", "Events for an unknown turn change nothing visible.");
});

test("run, plan, contract, context and handoff events update the view and the opened conversation of the same chat only", () => {
  let state = reduce(started(), { type: "conversationCreated", conversation });
  state = stream(state, { type: "run", run: run("r1", "running") });
  assert.equal(state.runId, "r1"); assert.equal(state.turns[0].run.id, "r1"); assert.equal(state.turns[0].done, false);
  state = stream(state, { type: "plan", steps: [{ step: "A", status: "in_progress" }] }); state = stream(state, { type: "contract", contract: { objective: "Build" } }); state = stream(state, { type: "context", estimatedTokens: 10, limit: 100, omittedMessages: 0 });
  assert.equal(state.plan[0].step, "A"); assert.equal(state.contract.objective, "Build"); assert.equal(state.contextInfo.estimatedTokens, 10);
  state = stream(state, { type: "speaker", messageId: "m1", bot: spark });
  state = stream(state, { type: "handoff", messageId: "m1", handoff: { from: spark, to: mia, reason: "Design" } });
  assert.equal(state.turns[0].responses[0].handoff.to.id, "mia");
  assert.equal(state.openedConversation.bot_id, "mia"); assert.deepEqual(state.openedConversation.handoffBotIds, ["spark"]);
  const elsewhere = stream(state, { type: "handoff", messageId: "m1", handoff: { from: mia, to: spark, reason: "Back" } }, "turn-1", { conversationId: "other" });
  assert.equal(elsewhere.openedConversation.bot_id, "mia", "A handoff in another chat does not rewrite this conversation.");
  state = stream(state, { type: "run", run: run("r1", "completed") });
  assert.equal(state.turns[0].done, true);
  assert.equal(stream(state, { type: "run" }), state, "A run frame without its payload is dropped; the reducer runs inside render, so it must not throw.");
  assert.equal(stream(state, { type: "handoff", messageId: "m1" }), state, "Same for a handoff frame without its payload.");
  assert.equal(stream(state, { type: "title", title: "New" }), state); assert.equal(stream(state, { type: "code_preview", preview: { id: "p", runId: "r1", root: "C:\\ws", path: "a.md", content: "", phase: "saved", operation: "write" } }), state);
});

test("finishing, failing, recovering and polling a run clear or keep the indicators exactly as the snapshot says", () => {
  let state = reduce(started(), { type: "tick", seconds: 9 });
  assert.equal(state.elapsed, 9);
  const failed = chatViewReducer(state, { type: "turnFailed", turnId: "turn-1", message: "Request failed with status 409." });
  assert.equal(failed.turns[0].error, "Request failed with status 409."); assert.equal(failed.turns[0].done, true); assert.equal(failed.running, true, "turnFailed alone does not clear the indicator.");
  const halting = chatViewReducer(state, { type: "stopping", stopping: true });
  assert.equal(halting.stopping, true);
  const finished = chatViewReducer(halting, { type: "runFinished", turnId: "turn-1" });
  assert.deepEqual([finished.running, finished.stopping, finished.elapsed, finished.turns[0].done], [false, false, 0, true]);
  assert.equal(chatViewReducer(finished, { type: "tick", seconds: 3 }), finished, "Ticks are ignored while not running.");
  const recoveredActive = chatViewReducer(state, { type: "recovered", snapshot: snapshot([run("r2", "running")]), turns: null });
  assert.equal(recoveredActive.running, true); assert.equal(recoveredActive.runId, "r2"); assert.equal(recoveredActive.turns, state.turns, "A rejected request keeps the rendered turns."); assert.equal(recoveredActive.elapsed, 0);
  const recoveredDone = chatViewReducer(state, { type: "recovered", snapshot: snapshot([run("r2")]), turns: [newTurn("turn-1", "Q", [])] });
  assert.equal(recoveredDone.running, false); assert.equal(recoveredDone.runId, null); assert.equal(recoveredDone.elapsed, 0); assert.equal(recoveredDone.turns.length, 1);
  const tracked = reduce({ ...state, runId: "r3" }, { type: "stopping", stopping: true });
  const polledActive = chatViewReducer(tracked, { type: "polled", snapshot: snapshot([run("r4", "running")]), turns: [] });
  assert.deepEqual([polledActive.runId, polledActive.running, polledActive.stopping, polledActive.elapsed], ["r4", true, false, 0], "A newer server run replaces stale identity, Stop intent and elapsed time.");
  assert.equal(polledActive.openedConversation, conversation);
  const polledDone = chatViewReducer(tracked, { type: "polled", snapshot: snapshot([run("r3")], { plan: undefined }), turns: [] });
  assert.deepEqual([polledDone.running, polledDone.stopping, polledDone.runId, polledDone.elapsed, polledDone.plan], [false, false, null, 0, []]);
});

test("automatic previews respect the closed run and identical targets, while an explicit open resets both", () => {
  const file = { kind: "file", path: "notes.md", root: "C:\\ws", runId: "r1", sha256: "a" };
  let state = chatViewReducer(EMPTY_CHAT_VIEW, { type: "previewShown", target: file });
  assert.equal(state.reviewTarget, file);
  assert.equal(chatViewReducer(state, { type: "previewShown", target: { ...file } }), state, "An identical file target keeps the same reference so the panel does not refetch.");
  assert.notEqual(chatViewReducer(state, { type: "previewShown", target: { ...file, sha256: "b" } }).reviewTarget, file);
  state = chatViewReducer(state, { type: "previewClosed" });
  assert.equal(state.reviewTarget, null); assert.equal(state.closedPreviewRunId, "r1");
  assert.equal(chatViewReducer(state, { type: "previewShown", target: file }), state, "The run the user closed does not reopen automatically.");
  assert.equal(chatViewReducer(state, { type: "previewShown", target: { ...file, runId: "r2" } }).reviewTarget.runId, "r2");
  assert.equal(chatViewReducer(state, { type: "previewShown", target: { kind: "file", path: "x.md", root: "C:\\ws" } }).reviewTarget.path, "x.md", "A file target without a run id is never refused.");
  const opened = chatViewReducer({ ...state, reviewNotice: "Save first" }, { type: "reviewOpened", target: file });
  assert.equal(opened.reviewTarget, file); assert.equal(opened.closedPreviewRunId, null); assert.equal(opened.reviewNotice, "");
  const snippet = chatViewReducer(opened, { type: "reviewOpened", target: { kind: "snippet", content: "x", language: "ts" } });
  const closedSnippet = chatViewReducer(snippet, { type: "previewClosed" });
  assert.equal(closedSnippet.closedPreviewRunId, null, "Closing a snippet does not remember a run.");
  assert.equal(chatViewReducer(opened, { type: "notice", notice: "Locked" }).reviewNotice, "Locked");
  assert.equal(chatViewReducer(EMPTY_CHAT_VIEW, { type: "routingStarted" }).routingChecking, true);
  const offered = chatViewReducer(EMPTY_CHAT_VIEW, { type: "routingFinished", offer: { bot: mia, reason: "r", question: "q", attachments: [] } });
  assert.equal(offered.routingChecking, false); assert.equal(offered.routingOffer.bot.id, "mia"); assert.equal(chatViewReducer(offered, { type: "routingCleared" }).routingOffer, null);
});

test("a run's live browser view opens like a preview: once per run, not after the user closed it, and its own screenshots leave it in place", () => {
  const live = { kind: "browser", conversationId: "c1", runId: "r1" }, notes = { kind: "file", path: "notes.md", root: "C:\\ws", runId: "r1", sha256: "a" };
  const shot = { kind: "file", path: "screenshots/browser-0123456789.png", root: "C:\\ws", runId: "r1", sha256: "b" };
  const before = started();
  assert.equal(stream(before, { type: "browser_view", conversationId: "c1", runId: "r1" }), before, "the stream event changes nothing in the reducer; the page shows the view");
  let state = chatViewReducer(EMPTY_CHAT_VIEW, { type: "previewShown", target: live });
  assert.equal(state.reviewTarget, live);
  assert.equal(chatViewReducer(state, { type: "previewShown", target: { ...live } }), state, "every open of the same run shows the same view: same state, no remount");
  for (const path of [shot.path, "screenshots/browser-01234567890123456789.png", "screenshots/browser-0123456789-0a1b2c3d.png"]) {
    assert.equal(chatViewReducer(state, { type: "previewShown", target: { ...shot, path } }), state, `the run's screenshot ${path} stays out of its live view`);
  }
  assert.equal(chatViewReducer(state, { type: "previewShown", target: notes }).reviewTarget, notes, "a file the run writes replaces the view, as a draft does");
  assert.equal(chatViewReducer(state, { type: "previewShown", target: { ...shot, runId: "r2" } }).reviewTarget.runId, "r2", "another run's screenshot is an ordinary preview");
  assert.equal(chatViewReducer(state, { type: "previewShown", target: { ...live, runId: "r2" } }).reviewTarget.runId, "r2", "another run's view replaces this one");
  // Back after a file preview: the next open shows the view again.
  state = chatViewReducer(chatViewReducer(state, { type: "previewShown", target: notes }), { type: "previewShown", target: live });
  assert.equal(state.reviewTarget, live);
  state = chatViewReducer(state, { type: "previewClosed" });
  assert.equal(state.reviewTarget, null); assert.equal(state.closedPreviewRunId, "r1", "closing the view remembers its run");
  assert.equal(chatViewReducer(state, { type: "previewShown", target: live }), state, "the run the user closed does not reopen its view");
  assert.equal(chatViewReducer(state, { type: "previewShown", target: notes }), state, "nor any other preview of that run");
  assert.equal(chatViewReducer(state, { type: "previewShown", target: { ...live, runId: "r2" } }).reviewTarget.runId, "r2", "the next run's view opens");
  assert.equal(chatViewReducer(state, { type: "reviewOpened", target: live }).reviewTarget, live, "an explicit open shows it again");
});

test("the reducer is pure: inputs are never mutated and one action of every type survives structuredClone and replays identically", () => {
  const file = { kind: "file", path: "notes.md", root: "C:\\ws", runId: "r1", sha256: "a" }, offer = { bot: mia, reason: "r", question: "q", attachments: [] };
  const events = [{ type: "speaker", messageId: "m1", bot: spark }, { type: "delta", text: "Hi" }, { type: "stage", id: "s", label: "L", icon: "docs", state: "active" }, { type: "run", run: run("r1", "running") },
    { type: "browser_view", conversationId: "c1", runId: "r1" }, { type: "done" }];
  const actions = [{ type: "loading", loading: true }, { type: "conversationCreated", conversation }, { type: "opened", snapshot: snapshot([run("r0")]), turns: [newTurn("old", "Old", [])] },
    { type: "routingStarted" }, { type: "routingFinished", offer }, { type: "routingCleared" }, { type: "runStarted", resume: false }, { type: "turnAdded", id: "turn-1", question: "Q", attachments: [] },
    ...events.map(event => ({ type: "streamEvent", turnId: "turn-1", conversationId: "c1", fallbackBotId: "spark", event })),
    { type: "tick", seconds: 2 }, { type: "stopping", stopping: true }, { type: "previewShown", target: file }, { type: "previewClosed" }, { type: "reviewOpened", target: file }, { type: "notice", notice: "Save first" },
    { type: "streamDetached" }, { type: "turnNotStarted", turnId: "unknown" }, { type: "turnFailed", turnId: "turn-1", message: "boom" }, { type: "runFinished", turnId: "turn-1" }, { type: "recovered", snapshot: snapshot([run("r2", "running")]), turns: null },
    { type: "polled", snapshot: snapshot([run("r2")]), turns: [] }, { type: "botSwitched" }, { type: "detach" }];
  assert.equal(new Set(actions.map(action => action.type)).size, 23, "One action for each member of ChatViewAction; extend this list with the union.");
  const frozen = actions.map(action => structuredClone(action));
  const before = JSON.stringify(frozen);
  const busy = frozen.slice(0, -1);
  const once = reduce(EMPTY_CHAT_VIEW, ...busy), twice = reduce(EMPTY_CHAT_VIEW, ...busy);
  assert.equal(JSON.stringify(frozen), before, "Actions are not mutated.");
  assert.deepEqual(once, twice, "Replaying the same actions yields the same state.");
  assert.notEqual(once, EMPTY_CHAT_VIEW); assert.equal(chatViewReducer(once, frozen.at(-1)), EMPTY_CHAT_VIEW, "detach ends the sequence at the frozen initial state.");
  assert.deepEqual(EMPTY_CHAT_VIEW.turns, [], "The initial state is untouched.");
});


test("transport loss preserves task activity until a server snapshot resolves it, including persisted Stop", () => {
  const active = stream(started(), { type: "run", run: run("r1", "running") });
  const detached = chatViewReducer(active, { type: "streamDetached" });
  assert.equal(detached.running, true); assert.equal(detached.runId, "r1"); assert.equal(detached.transport, "reconnecting");
  assert.equal(detached.turns[0].done, false);
  const stopping = chatViewReducer(detached, { type: "polled", snapshot: snapshot([run("r2", "running", { cancel_requested: 123 })]), turns: [] });
  assert.equal(stopping.runId, "r2"); assert.equal(stopping.stopping, true); assert.equal(stopping.transport, "idle");
  const finished = chatViewReducer(stopping, { type: "polled", snapshot: snapshot([run("r2", "stopped", { cancel_requested: 123 })]), turns: [] });
  assert.equal(finished.running, false); assert.equal(finished.stopping, false); assert.equal(finished.runId, null);
  const opened = chatViewReducer(EMPTY_CHAT_VIEW, { type: "opened", snapshot: snapshot([run("r3", "running", { cancel_requested: 456 })]), turns: [] });
  assert.equal(opened.stopping, true, "Reload observes durable cancellation without a renderer-local veto");
});

// Owner's decision of 2026-12-18, said again for the redesigned interface on 2026-12-19: the panel stays closed until
// the user opens it or turns on "Open Team with chats and new tasks" (teamViewOnTask). The next three cases are that
// default; the two after them keep the opening covered for the choice.
function openTeamWithTasks(t) {
  teamView.opensOnTask = true;
  t.after(() => { teamView.opensOnTask = false; });
}
test("a new task leaves the panel closed and a manual open binds the id without stealing tabs or previews", () => {
  assert.equal(teamView.opensOnTask, false);
  let state = started();
  assert.deepEqual([state.panel.open, state.panel.tab, state.panel.pending, state.panel.dismissed], [false, 'team', true, true]);
  // An automatic preview is stored for its tab and does not open the panel either.
  const early = { kind: 'file', root: '/workspace', path: 'early.txt', runId: 'panel-1' };
  state = reduce(state, { type: 'previewShown', target: early });
  assert.deepEqual([state.panel.open, state.panel.code], [false, early]);
  state = reduce(state, { type: 'panelTab', tab: 'code' });
  assert.deepEqual([state.panel.open, state.panel.dismissed], [true, false]);
  state = stream(state, { type: 'run', run: run('panel-1', 'running') });
  assert.equal(state.panel.tab, 'code'); assert.equal(state.panel.runId, 'panel-1');
  const code = { kind: 'snippet', content: 'hello', language: 'text' }, browser = { kind: 'browser', runId: 'child', conversationId: 'child-chat' };
  state = reduce(state, { type: 'previewShown', target: code }, { type: 'previewShown', target: browser });
  assert.equal(state.panel.tab, 'code'); assert.equal(state.panel.code, code); assert.equal(state.panel.browser, browser);
  state = reduce(state, { type: 'panelTab', tab: 'browser' }, { type: 'previewShown', target: { ...code, content: 'changed' } });
  assert.equal(state.panel.tab, 'browser'); assert.equal(state.panel.code.content, 'changed');
  assert.equal(reduce(state, { type: 'detach' }), EMPTY_CHAT_VIEW);
});

test("closing before the run id arrives stays closed through previews, completion and the next task", () => {
  let state = reduce(started(), { type: 'panelTab', tab: 'team' }, { type: 'previewClosed' });
  state = stream(state, { type: 'run', run: run('panel-2', 'running') });
  state = reduce(state, { type: 'previewShown', target: { kind: 'browser', runId: 'child', conversationId: 'child-chat' } });
  assert.equal(state.panel.open, false);
  state = stream(state, { type: 'run', run: run('panel-2', 'completed') });
  assert.equal(state.panel.open, false);
  state = reduce(state, { type: 'runStarted', resume: true });
  assert.deepEqual([state.panel.open, state.panel.tab, state.panel.browser], [false, 'team', null]);
  // The user opens it, on another tab, and sends the next request: it stays open and shows Team for the new task.
  state = reduce(state, { type: 'panelTab', tab: 'browser' }, { type: 'runStarted', resume: false });
  assert.deepEqual([state.panel.open, state.panel.tab, state.panel.pending, state.panel.dismissed, state.panel.browser], [true, 'team', true, false, null]);
});

test("observing a run keeps a closed panel closed, follows an open panel and preserves an unsaved editor", () => {
  let state = reduce(EMPTY_CHAT_VIEW, { type: 'opened', snapshot: snapshot([run('live', 'running')]), turns: [] });
  assert.deepEqual([state.panel.open, state.panel.runId, state.panel.dismissed], [false, 'live', true]);
  state = reduce(state, { type: 'panelTab', tab: 'team' }, { type: 'polled', snapshot: snapshot([run('next', 'running')]), turns: [] });
  assert.deepEqual([state.panel.open, state.panel.tab, state.panel.runId], [true, 'team', 'next'], "an open panel stays open for the run that follows");
  state = reduce(state, { type: 'previewClosed' }, { type: 'polled', snapshot: snapshot([run('next', 'running')]), turns: [] });
  assert.equal(state.panel.open, false);
  const file = { kind: 'file', root: '/workspace', path: 'test.txt' };
  state = reduce(state, { type: 'reviewOpened', target: file }, { type: 'editorLock', locked: true }, { type: 'polled', snapshot: snapshot([run('new-live', 'running')]), turns: [] });
  assert.equal(state.panel.tab, 'code'); assert.equal(state.panel.code, file); assert.equal(state.panel.runId, 'new-live');
});

test("with the choice on, Team opens for a new task, a live chat and a finished chat", t => {
  openTeamWithTasks(t);
  let state = started();
  assert.deepEqual([state.panel.open, state.panel.tab, state.panel.pending, state.panel.dismissed], [true, 'team', true, false]);
  // The user closes it; the next task opens it again, on Team.
  state = reduce(state, { type: 'previewClosed' }, { type: 'runStarted', resume: true });
  assert.deepEqual([state.panel.open, state.panel.tab, state.panel.browser], [true, 'team', null]);
  state = reduce(EMPTY_CHAT_VIEW, { type: 'opened', snapshot: snapshot([run('live', 'running')]), turns: [] });
  assert.deepEqual([state.panel.open, state.panel.runId, state.panel.dismissed], [true, 'live', false]);
  const history = snapshot([run('older'), run('latest')]);
  state = reduce(EMPTY_CHAT_VIEW, { type: 'opened', snapshot: history, turns: [] });
  assert.deepEqual([state.panel.open, state.panel.tab, state.panel.runId], [true, 'team', 'latest']);
  state = reduce(state, { type: 'previewClosed' }, { type: 'polled', snapshot: history, turns: [] });
  assert.equal(state.panel.open, false, "closing Team lasts for the rest of the same visit");
  state = reduce(state, { type: 'detach' }, { type: 'opened', snapshot: history, turns: [] });
  assert.equal(state.panel.open, true, "returning to this chat reopens Team");
  state = reduce(EMPTY_CHAT_VIEW, { type: 'opened', snapshot: snapshot(), turns: [] });
  assert.equal(state.panel.open, false, "an empty chat has no run to show on the map");
});

test("with the choice on, Team's opening respects a close or tab change before the server identifies the run", t => {
  openTeamWithTasks(t);
  const pending = started();
  const event = { type: 'run', run: run('bound', 'running') };
  const closed = stream(reduce(pending, { type: 'previewClosed' }), event);
  assert.deepEqual([closed.panel.open, closed.panel.runId], [false, 'bound']);
  const browsing = stream(reduce(pending, { type: 'panelTab', tab: 'browser' }), event);
  assert.deepEqual([browsing.panel.open, browsing.panel.tab, browsing.panel.runId], [true, 'browser', 'bound']);
});

test("manual Session and Team choices belong to the current chat, not a future compact window or task", () => {
  const session = reduce(EMPTY_CHAT_VIEW, { type: 'previewClosed', showSession: true });
  assert.equal(session.panel.manual, 'session');
  const team = reduce(session, { type: 'panelTab', tab: 'team' });
  assert.equal(team.panel.manual, 'panel');
  assert.equal(reduce(team, { type: 'runStarted', resume: false }).panel.manual, undefined);
  assert.equal(reduce(session, { type: 'detach' }).panel.manual, undefined);
});

// Owner's word of 2026-12-19, after the Team view was closed again: "urcite session nech default at je neco videt,
// nechci vsechno zavrene".
test("Session stands beside the chat whenever the panel is closed, until the user hides it in that chat", () => {
  const wide = state => sessionShown(state.panel, true), compact = state => sessionShown(state.panel, false);
  assert.equal(wide(EMPTY_CHAT_VIEW), true, "an empty chat");
  let state = started();
  assert.deepEqual([state.panel.open, wide(state)], [false, true], "a task that starts with the panel closed");
  state = stream(state, { type: 'run', run: run('r1', 'running') });
  assert.deepEqual([state.panel.open, wide(state)], [false, true], "while the task works");
  state = reduce(EMPTY_CHAT_VIEW, { type: 'opened', snapshot: snapshot([run('older'), run('latest')]), turns: [] });
  assert.deepEqual([state.panel.open, wide(state)], [false, true], "a saved chat with earlier runs");
  assert.equal(compact(state), false, "a window with no room for both shows the chat alone");
  // Team takes its place and gives it back.
  state = reduce(state, { type: 'panelTab', tab: 'team' });
  assert.deepEqual([state.panel.open, wide(state)], [true, false]);
  state = reduce(state, { type: 'previewClosed' });
  assert.equal(wide(state), true, "closing Team shows Session again");
  // Hidden by its own control it stays hidden through Team and the chat's next task.
  state = reduce(state, { type: 'previewClosed', showSession: false });
  assert.equal(wide(state), false);
  state = reduce(state, { type: 'panelTab', tab: 'team' }, { type: 'previewClosed' });
  assert.equal(wide(state), false, "closing Team does not bring a hidden Session back");
  state = reduce(state, { type: 'runStarted', resume: false });
  assert.equal(wide(state), false, "the next task of the chat leaves it hidden");
  state = stream(state, { type: 'run', run: run('r2', 'running') });
  assert.equal(wide(state), false, "also once the server names the run");
  // Asked for, it shows, also where there is no room; and another chat starts with it.
  state = reduce(state, { type: 'previewClosed', showSession: true });
  assert.deepEqual([wide(state), compact(state)], [true, true]);
  state = reduce(state, { type: 'previewClosed', showSession: false }, { type: 'detach' });
  assert.equal(wide(state), true, "another chat starts with Session");
});

// Owner's word of 2026-12-19 on the redesigned interface: "Vygenerovaný obrázek se v znovu otevřeném chatu sám neotevře
// - tohle oprav". Before the redesign the panel of a chat whose last run had ended was closed without being dismissed,
// so the picture or document that run left opened it on its own tab (0e29acb: lib/client/taskPanelState.ts:31 and :40,
// for the snapshot that app/page.tsx:721 opens and the preview of app/page.tsx:727-728). The redesign dismissed that
// panel (840a18e8), and the picture waited behind a closed panel until the user opened it.
const hero = { path: "images\\hero.png", operation: "generate_image", sha256: "3" };
const pictured = id => run(id, "completed", { receipt: JSON.stringify({ changes: [hero] }) });
const picture = runId => ({ kind: "file", path: hero.path, root: "C:\\ws", runId, sha256: hero.sha256 });
/** What app/page.tsx does when a chat is opened: the view is cleared, the snapshot opens, then the preview it brings. */
function openChat(state, opened) {
  const loaded = reduce(state, { type: "detach" }, { type: "opened", snapshot: opened, turns: [] });
  const target = snapshotPreview(opened.runs, opened.codePreview);
  return target ? reduce(loaded, { type: "previewShown", target }) : loaded;
}

test("a reopened chat opens the picture its last run left: on Files, in Session's place, with Team closed", () => {
  assert.equal(teamView.opensOnTask, false);
  const history = snapshot([run("older"), pictured("latest")]), image = picture("latest");
  let state = openChat(EMPTY_CHAT_VIEW, history);
  assert.deepEqual([state.panel.open, state.panel.tab, state.panel.code, state.reviewTarget], [true, "code", image, image]);
  assert.deepEqual([panelShown(state.panel, true), sessionShown(state.panel, true)], [true, false], "the picture stands where Session stood");
  assert.deepEqual([panelShown(state.panel, false), sessionShown(state.panel, false)], [false, false],
    "a window with no room for both keeps the chat: only what the user asks for takes its place");
  // Closed, it gives the place back to Session and stays closed for the visit, whatever the chat's next reading brings.
  state = reduce(state, { type: "previewClosed" }, { type: "polled", snapshot: history, turns: [] }, { type: "previewShown", target: { ...image } });
  assert.deepEqual([state.panel.open, sessionShown(state.panel, true), state.reviewTarget], [false, true, null]);
  assert.deepEqual(state.panel.code, image, "the picture is still one click away, under Files");
  // Coming back to the chat opens it again.
  state = openChat(state, history);
  assert.deepEqual([state.panel.open, state.panel.tab, state.reviewTarget], [true, "code", image]);
  // Team was not asked for: the user's own press shows it, in the same panel, and Files keeps the picture.
  state = reduce(state, { type: "panelTab", tab: "team" });
  assert.deepEqual([state.panel.open, state.panel.tab, state.panel.code], [true, "team", image]);
});

test("a reopened chat opens by itself only for what its last, ended run left", t => {
  // Nothing to show: closed, and Session stands beside the chat.
  let state = openChat(EMPTY_CHAT_VIEW, snapshot([run("older"), run("latest")]));
  assert.deepEqual([state.panel.open, state.panel.dismissed, state.panel.runId, sessionShown(state.panel, true)], [false, false, "latest", true]);
  // An earlier run's picture stays with its own turn once a later run has ended without one.
  state = openChat(EMPTY_CHAT_VIEW, snapshot([pictured("older"), run("latest")]));
  assert.deepEqual([state.panel.open, state.panel.code, state.reviewTarget], [false, null, null]);
  // A run still at work: the panel starts as for any new attempt, closed, and what the run is writing is kept for Files.
  const draft = { id: "p", runId: "live", root: "C:\\ws", path: "index.html", content: "<h1>", phase: "generating", operation: "write" };
  state = openChat(EMPTY_CHAT_VIEW, snapshot([pictured("older"), run("live", "running")], { codePreview: draft }));
  assert.deepEqual([state.panel.open, state.panel.dismissed, state.panel.code?.kind, sessionShown(state.panel, true)], [false, true, "draft", true]);
  // Session hidden while the chat was still loading: that close is kept, and the picture waits under Files.
  const history = snapshot([pictured("latest")]);
  state = reduce(EMPTY_CHAT_VIEW, { type: "previewClosed", showSession: false }, { type: "opened", snapshot: history, turns: [] },
    { type: "previewShown", target: snapshotPreview(history.runs, undefined) });
  assert.deepEqual([state.panel.open, sessionShown(state.panel, true), state.panel.code], [false, false, picture("latest")]);
  // "Open Team with chats and new tasks": Team is what the user asked a chat to open with, and the picture is one tab away.
  openTeamWithTasks(t);
  state = openChat(EMPTY_CHAT_VIEW, history);
  assert.deepEqual([state.panel.open, state.panel.tab, state.panel.code], [true, "team", picture("latest")]);
});

test("an edit started in a panel that opened by itself makes the panel the user's own", () => {
  // A panel nobody asked for leaves the screen when the window gets too small for it and the chat, and the editor of
  // app/CodeReview.tsx drops its unsaved text when it is taken off the screen. Before the redesign an open panel was
  // always drawn; in the redesign every panel that could hold an editor had been asked for, until a reopened chat
  // opened its document by itself again.
  const notes = run("latest", "completed", { receipt: JSON.stringify({ changes: [{ path: "notes.md", sha256: "2" }] }) });
  let state = openChat(EMPTY_CHAT_VIEW, snapshot([notes]));
  assert.deepEqual([state.panel.open, state.panel.code?.path, panelShown(state.panel, false)], [true, "notes.md", false]);
  state = reduce(state, { type: "editorLock", locked: true });
  assert.deepEqual([state.panel.locked, panelShown(state.panel, true), panelShown(state.panel, false)], [true, true, true],
    "a window that gets small shows the editor in the chat's place");
  state = reduce(state, { type: "editorLock", locked: false });
  assert.deepEqual([state.panel.locked, panelShown(state.panel, false)], [false, true], "and the saved file stays until the user closes it");
  state = reduce(state, { type: "previewClosed" });
  assert.deepEqual([panelShown(state.panel, false), sessionShown(state.panel, true)], [false, true]);
});

// Owner's decision of 2026-12-18, said again for the redesigned interface on 2026-12-19: Team stays closed until the
// user opens it; a panel they left open stays open, on Team, for the next task. On main the panel that a reopened
// chat's picture had opened by itself counted as left open, so the next request turned it to Team
// (0e29acb:lib/client/taskPanelState.ts:21-23).
test("a panel that only a reopened chat's picture opened does not turn to Team with the next task", () => {
  const reopened = openChat(EMPTY_CHAT_VIEW, snapshot([pictured("latest")]));
  assert.deepEqual([reopened.panel.open, reopened.panel.tab, reopened.panel.manual], [true, "code", undefined]);
  let state = reduce(reopened, { type: "runStarted", resume: false }, { type: "turnAdded", id: "turn-1", question: "Q", attachments: [] });
  assert.deepEqual([state.panel.open, state.panel.dismissed, state.panel.code, state.reviewTarget], [false, true, null, null]);
  assert.equal(sessionShown(state.panel, true), true, "Session stands beside the chat while the task works");
  // What the new run makes is kept for Files, as for any task that started with the panel closed.
  state = reduce(stream(state, { type: "run", run: run("next", "running") }), { type: "previewShown", target: picture("next") });
  assert.deepEqual([state.panel.open, state.panel.runId, state.panel.code], [false, "next", picture("next")]);
  assert.equal(reduce(reopened, { type: "runStarted", resume: true }).panel.open, false, "Continue is a new attempt too");
  // A run this window did not start, in the open chat.
  state = reduce(reopened, { type: "polled", snapshot: snapshot([pictured("latest"), run("scheduled", "running")]), turns: [] });
  assert.deepEqual([state.panel.open, state.panel.dismissed, state.panel.runId], [false, true, "scheduled"]);
  // A tab or a file the user picked there, or an edit of the document: the panel is theirs and stays open, on Team.
  const own = [[{ type: "panelTab", tab: "code" }], [{ type: "panelTab", tab: "team" }], [{ type: "reviewOpened", target: picture("latest") }],
    [{ type: "editorLock", locked: true }, { type: "editorLock", locked: false }]];
  for (const actions of own) {
    state = reduce(reopened, ...actions, { type: "runStarted", resume: false });
    assert.deepEqual([state.panel.open, state.panel.tab, state.panel.dismissed], [true, "team", false], actions[0].type);
  }
  // Left open, it stays open task after task, though the mark of the user's choice does not outlive a task.
  state = stream(state, { type: "run", run: run("one", "running") });
  state = reduce(stream(state, { type: "run", run: run("one", "completed") }), { type: "runStarted", resume: false });
  assert.deepEqual([state.panel.open, state.panel.tab, state.panel.manual], [true, "team", undefined]);
  state = reduce(stream(state, { type: "run", run: run("two", "running") }), { type: "runStarted", resume: true });
  assert.deepEqual([state.panel.open, state.panel.tab], [true, "team"]);
});

test("the page hands a reopened chat's preview to the panel right after its snapshot", () => {
  // app/page.tsx has no component harness here, so the order the two cases above replay is pinned at its source.
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  const open = page.slice(page.indexOf("const openConversation = useCallback("), page.indexOf("const openSearchResult = "));
  const opened = open.indexOf('dispatch({ type: "opened", snapshot: data, turns: loadedTurns });');
  const shown = open.indexOf("const target = browser ?? snapshotPreview(data.runs, data.codePreview);");
  assert.ok(opened > 0 && shown > opened, "the snapshot opens, then its preview is looked for");
  assert.match(open.slice(shown), /^const target = browser \?\? snapshotPreview\(data\.runs, data\.codePreview\);\s+if \(target\) showAutomaticReview\(target\);/);
  assert.match(page, /const showAutomaticReview = useCallback\([^\n]*dispatch\(\{ type: "previewShown", target \}\);/, "and it is shown as an automatic preview");
});

test('a closed task panel caches changed files without reopening and resuming it restores live previews', () => {
  const first = { kind: 'file', root: '/workspace', path: 'index.html', runId: 'r1', sha256: 'first' };
  const second = { ...first, sha256: 'second' };
  let state = reduce(started(), { type: 'previewShown', target: first }, { type: 'previewClosed' }, { type: 'previewShown', target: second });
  assert.equal(state.panel.open, false); assert.equal(state.panel.code, second); assert.equal(state.reviewTarget, null);
  state = reduce(state, { type: 'panelTab', tab: 'code' });
  assert.equal(state.closedPreviewRunId, null); assert.equal(state.panel.code, second);
});
