import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun, listMessages, listRuns, saveContract, saveReasoningFrom } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { putAgentMemory, recordAgentJournal } from "../lib/memory/agentMemory.ts";
import { rewindLatestTurn, rewindRefusal } from "../lib/agent/turnRewind.ts";
import { prepareMessages } from "../lib/prompt/assembly.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { PATCH } from "../app/api/conversations/[id]/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * A typo, or a poor answer from a small local model, stayed in the chat for good: in every later request's context,
 * costing tokens and steering the next answer (audit 2026-10-21). Edit and resend, and Regenerate, take the latest
 * exchange back first - but only one that changed nothing a deletion would not undo.
 */
const original = { ...process.env }, entries = [];
let workspace;
afterEach(() => {
  for (const entry of entries.splice(0)) entry.dispose();
  closeDb(); workspace?.cleanup(); workspace = null;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  workspace = tempWorkspace(); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", AGENT_WORKSPACE: workspace.path,
    SPARK_AGENT_HOME: join(workspace.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(workspace.path, "config.env") });
  return createConversation("Rewind", "spark");
}
/** One finished exchange: a question, the rows its run wrote, and the run. */
function exchange(conversation, question, rows = [{ role: "assistant", content: `Answer to ${question}` }], { finish = true, resume = false } = {}) {
  const run = beginRun(conversation.id, workspace.path, "test", "test-model", undefined, { resume });
  const asked = addMessage(conversation.id, "user", question, { runId: run.run.id });
  for (const row of rows) addMessage(conversation.id, row.role, row.content ?? "", { runId: run.run.id, ...row.extra });
  if (finish) { finishRun(run.run.id, "completed"); run.dispose(); } else entries.push(run);
  return { run: run.run, asked, entry: run };
}
const read = (name, args = {}) => [
  { role: "assistant", content: "", extra: { toolCalls: JSON.stringify([{ id: `call-${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }]) } },
  { role: "tool", content: "{}", extra: { toolCallId: `call-${name}`, name, state: "done" } },
  { role: "assistant", content: `Used ${name}.` },
];
const patch = (id, body) => PATCH(new Request(`http://localhost/api/conversations/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

test("the latest exchange is taken back whole: its rows, its run, its task, and the state it set", async () => {
  const conversation = setup();
  const first = exchange(conversation, "Kolik je 2+2?");
  const latest = exchange(conversation, "Jaký je hlavní město Francie? (překlep)", read("web_search", { query: "capital of France" }));
  saveContract(conversation.id, { objective: "latest", acceptance: [], constraints: [], risks: [] });
  saveReasoningFrom(conversation.id, listMessages(conversation.id).at(-1).id);
  assert.equal(rewindRefusal(conversation.id, latest.asked.id), "");

  const checked = await (await patch(conversation.id, { rewind: latest.asked.id, check: true })).json();
  assert.deepEqual(checked, { refusal: "" }, "a check changes nothing");
  assert.equal(listMessages(conversation.id).length, 6);

  const response = await patch(conversation.id, { rewind: latest.asked.id });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).rewound, { content: "Jaký je hlavní město Francie? (překlep)", removedMessages: 4 });
  assert.deepEqual(listMessages(conversation.id).map(row => row.content), ["Kolik je 2+2?", "Answer to Kolik je 2+2?"], "the earlier exchange is untouched");
  assert.equal(getRun(latest.run.id), null, "the run went with it");
  assert.deepEqual(listRuns(conversation.id).map(run => run.id), [first.run.id]);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM task_attempts WHERE run_id=?").get(latest.run.id).n, 0);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM agent_tasks WHERE conversation_id=?").get(conversation.id).n, 1, "only the first exchange's task is left");
  const state = getAgentState(conversation.id);
  assert.equal(state.contract, null);
  assert.equal(state.reasoningFrom, listMessages(conversation.id).at(-1).id, "reasoning echo restarts after the newest kept row");
});

test("the next request no longer carries the taken-back exchange", async () => {
  const conversation = setup();
  process.env.SPARK_MCP_SERVERS = "";
  exchange(conversation, "KEPT-QUESTION");
  const latest = exchange(conversation, "TYPO-QUESTION", [{ role: "assistant", content: "POOR-ANSWER" }]);
  saveReasoningFrom(conversation.id, latest.asked.id);
  rewindLatestTurn(conversation.id, latest.asked.id);
  addMessage(conversation.id, "user", "FIXED-QUESTION");
  const cfg = { endpoint: resolveEndpoint("test"), model: "fixture", maxTokens: 1024, contextTokens: 32768, temperature: 0, enableThinking: false };
  const wire = JSON.stringify((await prepareMessages(conversation.id, 1, cfg, workspace.path)).messages);
  assert.match(wire, /KEPT-QUESTION/);
  assert.match(wire, /FIXED-QUESTION/);
  assert.doesNotMatch(wire, /TYPO-QUESTION|POOR-ANSWER/, "neither the typo nor the poor answer costs tokens any more");
});

test("an exchange whose effects would outlive it is not taken back, and says why", async () => {
  const conversation = setup();
  exchange(conversation, "First question");
  const wrote = exchange(conversation, "Write the file", read("write_file", { path: "a.txt", content: "x" }));
  assert.match(rewindRefusal(conversation.id, wrote.asked.id), /took actions/);
  const response = await patch(conversation.id, { rewind: wrote.asked.id });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /took actions/);
  assert.equal(listMessages(conversation.id).length, 6, "nothing was removed");
  assert.match(rewindRefusal(conversation.id, listMessages(conversation.id)[0].id), /Only the latest message/);
});

test("a running task, a lesson saved, a continued task and summarised history are refused too", () => {
  let conversation = setup();
  const running = exchange(conversation, "Still working", [], { finish: false });
  assert.match(rewindRefusal(conversation.id, running.asked.id), /Stop the running agent/);
  finishRun(running.run.id, "stopped"); running.entry.dispose(); entries.splice(entries.indexOf(running.entry), 1);

  conversation = createConversation("Lesson", "spark");
  const learned = exchange(conversation, "Teach it", read("learn_run"));
  assert.match(rewindRefusal(conversation.id, learned.asked.id), /saved lessons/);

  conversation = createConversation("Continued", "spark");
  exchange(conversation, "Start the task");
  const continued = exchange(conversation, "Continue the previous task.", undefined, { resume: true });
  assert.match(rewindRefusal(conversation.id, continued.asked.id), /continued task/);

  conversation = createConversation("Summarised", "spark");
  const summarised = exchange(conversation, "Long one");
  db().prepare("INSERT INTO agent_state (conversation_id, omitted_ids) VALUES (?, ?)").run(conversation.id, JSON.stringify([summarised.asked.id]));
  assert.match(rewindRefusal(conversation.id, summarised.asked.id), /summarised/);
});

/** The two rows lib/agent/execution.ts writes after a completed run whose bot had evidence to learn from. */
const learnRun = (outcome, botId = "spark") => {
  const id = `learn_fixture_${botId}`, snapshot = JSON.stringify({ id: botId });
  return [
    { role: "assistant", content: "", extra: { botSnapshot: snapshot, toolCalls: JSON.stringify([{ id, type: "function", function: { name: "learn_run", arguments: "{}" } }]) } },
    { role: "tool", content: JSON.stringify(outcome), extra: { botSnapshot: snapshot, toolCallId: id, name: "learn_run", detail: "", state: "done" } },
  ];
};

test("an answer that used a tool can be taken back when learning after it saved nothing", async () => {
  // Learning runs after nearly every answer that read anything and usually saves nothing; every such answer was
  // refused as having "saved lessons" (review 2026-10-21).
  const conversation = setup();
  const nothing = exchange(conversation, "Search it", [...read("web_search"), ...learnRun({ saved: 0, retired: 0, status: "no-new-lessons" })]);
  assert.equal(rewindRefusal(conversation.id, nothing.asked.id), "");
  const response = await patch(conversation.id, { rewind: nothing.asked.id });
  assert.equal(response.status, 200);
  assert.equal(listMessages(conversation.id).length, 0, "its learning rows went with it");
  const unavailable = exchange(conversation, "Read it", [...read("read_file"), ...learnRun({ saved: 0, retired: 0, status: "unavailable" })]);
  assert.equal(rewindRefusal(conversation.id, unavailable.asked.id), "", "a small model that could not answer in JSON saved nothing either");
});

test("an answer after which lessons were saved or notes retired is still refused", () => {
  for (const outcome of [{ saved: 1, retired: 0, status: "saved" }, { saved: 0, retired: 1, status: "saved" }, "not json"]) {
    const conversation = setup();
    const learned = exchange(conversation, "Teach it", [...read("web_search"), ...(typeof outcome === "string"
      ? learnRun({}).map(row => row.role === "tool" ? { ...row, content: outcome } : row) : learnRun(outcome))]);
    assert.match(rewindRefusal(conversation.id, learned.asked.id), /saved lessons for the bot/, JSON.stringify(outcome));
    closeDb(); workspace.cleanup(); workspace = null;
  }
  // A learning call with no result row, and a note linked to the message whatever the rows say.
  let conversation = setup();
  const cut = exchange(conversation, "Teach it", [...read("web_search"), learnRun({ saved: 0, retired: 0 })[0]]);
  assert.match(rewindRefusal(conversation.id, cut.asked.id), /saved lessons for the bot/);
  conversation = createConversation("Linked", "spark");
  const linked = exchange(conversation, "Teach it", [...read("web_search"), ...learnRun({ saved: 0, retired: 0, status: "no-new-lessons" })]);
  putAgentMemory({ scope: "workspace", key: "learned:fixture", value: "A lesson saved during this exchange." }, workspace.path, { conversationId: conversation.id, runId: linked.run.id });
  assert.match(rewindRefusal(conversation.id, linked.asked.id), /saved lessons for the bot/);
});

test("taking an exchange back removes its journal files, which the chat's deletion could no longer find", () => {
  // The journal's files carry the request and the answer; the run row they are found by goes with the exchange.
  const conversation = setup();
  const first = exchange(conversation, "KEPT-REQUEST");
  const latest = exchange(conversation, "PASTED-BY-MISTAKE", [{ role: "assistant", content: "An answer." }, ...learnRun({ saved: 0, retired: 0, status: "no-new-lessons" }, "fixer")]);
  for (const run of [first.run, latest.run]) recordAgentJournal(run.id);
  const home = process.env.SPARK_AGENT_HOME;
  const files = id => [join(home, "history", `${id}.md`), join(home, "bots", "spark", "history", `${id}.md`), join(home, "bots", "fixer", "history", `${id}.md`)].filter(path => existsSync(path));
  assert.equal(files(latest.run.id).length, 3, "the shared copy, and one per bot that spoke");
  assert.match(readFileSync(files(latest.run.id)[0], "utf8"), /PASTED-BY-MISTAKE/);
  rewindLatestTurn(conversation.id, latest.asked.id);
  assert.deepEqual(files(latest.run.id), [], "no copy of the removed text is left on disk");
  assert.equal(files(first.run.id).length, 2, "the kept exchange's journal stays");
});

test("an edit ends once another exchange follows it, and Cancel edit keeps text the user changed", async () => {
  // Edit, then Continue: the edit stayed, every later send tried to replace a message that was no longer the latest and
  // was refused, and Cancel edit - the only way out - emptied the box of what had been typed since (review 2026-10-21).
  const conversation = setup();
  const edited = exchange(conversation, "Stopped at a limit");
  exchange(conversation, "Continue the previous task.", undefined, { resume: true });
  const response = await patch(conversation.id, { rewind: edited.asked.id });
  assert.equal(response.status, 409, "a refusal, which ends the edit on the page");
  assert.match((await response.json()).error, /Only the latest message/);
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /const latestQuestionId = visibleTurns\.at\(-1\)\?\.questionMessageId, editedMessageId = editingHere \? editing\?\.messageId : undefined;/);
  assert.match(page, /if \(editedMessageId && !conversationLoading && visibleTurns\.length && latestQuestionId !== editedMessageId\) setEditing\(null\);/, "another exchange ends the edit");
  assert.match(page, /refused: response\.status === 409/);
  assert.match(page, /if \(failure\) \{ setUploadError\(failure\); if \(refused\) setEditing\(null\); return; \}/, "so does a refusal");
  assert.match(page, /setEditing\(\{ conversationId, messageId: turn\.questionMessageId, text: turn\.question \}\);/);
  assert.match(page, /onClick=\{\(\) => \{ if \(draft === editing\?\.text\) setDraft\(""\); setEditing\(null\); \}\}>Cancel edit<\/button>/);
  assert.doesNotMatch(page, /setEditing\(null\); setDraft\(""\); \}\}>Cancel edit/);
});

test("the latest finished exchange offers Edit and Regenerate, which take it back before sending again", () => {
  // app/page.tsx has no component harness here, so this pins its wiring at the source.
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /body: JSON\.stringify\(\{ rewind: messageId, \.\.\.\(check \? \{ check: true \} : \{\}\) \}\)/);
  assert.match(page, /aria-label="Edit and resend"/);
  assert.match(page, />Regenerate<\/button>/);
  assert.match(page, /const \{ failure, refused \} = await rewind\(target\.conversationId, target\.messageId\);\s*if \(failure\)/, "Edit takes the exchange back before sending");
  assert.match(page, /void sendRef\.current\(undefined, content \|\| turn\.question\)/, "Regenerate sends the same words as a new message");
  assert.match(page, /onEdit=\{canRewind\(turn\) \? editLast : undefined\} onRegenerate=\{canRewind\(turn\) \? regenerateLast : undefined\}/);
  assert.match(page, /editingHere \? sendEdited\(\) : send\(\)/, "Enter and Send both go through it while editing");
});
