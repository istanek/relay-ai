import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { tempWorkspace, useProvider, fakeProvider } from "./helpers.mjs";
import { closeDb, createConversation, addMessage, db, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { learnFromRun, prepareRunLearning, setLearningEnabled } from "../lib/memory/learning.ts";
import { agentSnapshot, listAgentMemories, listArchivedMemories, putAgentMemory, restoreAgentMemory } from "../lib/memory/agentMemory.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { shareProjectKnowledge, saveProjectKnowledge, listProjectKnowledge } from "../lib/memory/projectKnowledge.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb(); for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial); });

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { AGENT_WORKSPACE: join(temp.path, "workspace"), SPARK_AGENT_HOME: join(temp.path, "agent") });
  mkdirSync(process.env.AGENT_WORKSPACE);
  return process.env.AGENT_WORKSPACE;
}
function completed(root, botId = "coder") {
  const conversation = createConversation("Learning fixture", botId), entry = beginRun(conversation.id, root, "test", "test");
  addMessage(conversation.id, "user", "Oprav build skript", { runId: entry.run.id });
  addMessage(conversation.id, "assistant", "Hotovo.", { runId: entry.run.id, botSnapshot: JSON.stringify({ id: botId }) });
  finishRun(entry.run.id, "completed"); entry.dispose();
  return { conversation, run: entry.run };
}
async function model(answer) {
  const requests = [];
  const mock = await fakeProvider(async (body, response) => { requests.push(body); response.end(JSON.stringify({ choices: [{ message: { content: typeof answer === "function" ? answer(body) : answer } }] })); });
  cleanups.push(() => mock.close()); process.env.LLM_TEST_URL = mock.url;
  return { requests };
}

test("a specialist learns from a single tool result, keeps the lesson kind, and quotes match across whitespace and case", async () => {
  const root = setup(), { conversation, run } = completed(root, "coder"); setLearningEnabled(true, "coder");
  const source = addMessage(conversation.id, "tool", '{"stdout":"Build OK:\\n  npm run build finished in 41s","exitCode":0}', { name: "run_command", state: "done", runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }) });
  const { requests } = await model(JSON.stringify({ lessons: [
    { kind: "method", topic: "build check", note: "Po úpravě build skriptu stačí spustit npm run build; trvá asi 41 sekund a hlásí Build OK.", cue: "Po úpravě build skriptu", sourceId: source.id, quote: "NPM RUN BUILD   finished in 41s" },
    { kind: "workspace", topic: "invented", note: "This lesson has no supporting quote and must not be saved at all.", sourceId: source.id, quote: "something the tool never printed" },
  ], retire: [] }));
  const outcome = await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "coder");
  assert.deepEqual([outcome.status, outcome.saved, outcome.retired], ["saved", 1, 0]);
  const notes = listAgentMemories(root, "", "coder");
  assert.equal(notes.length, 1); assert.match(notes[0].key, /^learned:build check:/); assert.match(notes[0].value, /^Agent-derived method lesson \(recheck before reuse\): Po úpravě.*\nApplies when: Po úpravě build skriptu\n/);
  assert.equal(listAgentMemories(root, "", "spark").length, 0, "Lessons belong to the bot that did the work.");
  const sent = JSON.parse(requests[0].messages.at(-1).content);
  assert.equal(sent.bot, "coder"); assert.equal(sent.evidence.length, 1); assert.equal(sent.evidence[0].id, source.id); assert.deepEqual(sent.existing, []);
  assert.match(requests[0].messages[0].content, /workspace lesson.*method lesson/s);
});

test("the run's evidence can retire the bot's own stale note, but never a user note or without a matching quote", async () => {
  const root = setup(), { conversation, run } = completed(root, "spark"); setLearningEnabled(true, "spark");
  const stale = putAgentMemory({ scope: "workspace", key: "defuddle_cli_installed", value: "Defuddle CLI is installed globally and works." }, root, { conversationId: conversation.id }, "spark");
  const mine = putAgentMemory({ scope: "workspace", key: "team_rule", value: "The user wants build commands to run without prompts." }, root, undefined, "spark");
  const fresh = putAgentMemory({ scope: "workspace", key: "layout", value: "Sources live under src/ and tests under tests/." }, root, { conversationId: conversation.id }, "spark");
  assert.equal(stale.author, "agent"); assert.equal(mine.author, "user");
  const source = addMessage(conversation.id, "tool", '{"stdout":"","stderr":"defuddle: command not found","exitCode":127}', { name: "run_command", state: "done", runId: run.id });
  await model(JSON.stringify({ lessons: [], retire: [
    { id: stale.id, reason: "The command is no longer installed on this machine.", sourceId: source.id, quote: "defuddle: command not found" },
    { id: mine.id, reason: "Contradicted by the same output.", sourceId: source.id, quote: "defuddle: command not found" },
    { id: fresh.id, reason: "No quote supports this retirement.", sourceId: source.id, quote: "src/ was deleted" },
  ] }));
  const outcome = await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "spark");
  assert.deepEqual([outcome.status, outcome.saved, outcome.retired], ["saved", 0, 1]);
  assert.deepEqual(listAgentMemories(root, "", "spark").map(note => note.key).sort(), ["layout", "team_rule"]);
});

test("automatic retirement preserves a source note explicitly shared and edited by the user", async () => {
  const root = setup(), { conversation, run } = completed(root, "spark"); setLearningEnabled(true, "spark");
  const note = putAgentMemory({ scope: "workspace", key: "build command", value: "Use legacy-build for the renderer." }, root, { conversationId: conversation.id }, "spark");
  const shared = shareProjectKnowledge(root, { botId: "spark", noteId: note.id, expectedUpdated: note.updated });
  saveProjectKnowledge(root, { id: shared.id, expectedRevision: shared.revision, title: shared.title, content: "The user selected npm run build instead." });
  const source = addMessage(conversation.id, "tool", '{"stderr":"legacy-build: command not found","exitCode":127}', { name: "run_command", state: "done", runId: run.id });
  await model(JSON.stringify({ lessons: [], retire: [{ id: note.id, reason: "The old build command is unavailable.", sourceId: source.id, quote: "legacy-build: command not found" }] }));
  const outcome = await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "spark");
  assert.equal(outcome.retired, 0);
  assert.ok(listAgentMemories(root).some(item => item.id === note.id));
  assert.equal(listProjectKnowledge(root)[0].content, "The user selected npm run build instead.");
});

test("bookkeeping rows are not evidence, and a fenced or padded JSON answer still parses", async () => {
  const root = setup(), { conversation, run } = completed(root, "coder"); setLearningEnabled(true, "coder");
  addMessage(conversation.id, "tool", '{"saved":1}', { name: "learn_run", state: "done", runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }) });
  addMessage(conversation.id, "tool", '{"notes":[]}', { name: "memory", state: "done", runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }) });
  const { requests } = await model("{}");
  assert.equal((await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "coder")).status, "nothing-to-learn");
  assert.equal(requests.length, 0, "Without task evidence no model request is made.");
  const source = addMessage(conversation.id, "tool", '{"path":"README.md","content":"Run tests with node scripts/test.mjs"}', { name: "read_file", state: "done", runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }) });
  await model("Here is the memory:\n```json\n" + JSON.stringify({ lessons: [{ kind: "workspace", topic: "tests", note: "Tests run with node scripts/test.mjs, as the README states.", sourceId: source.id, quote: "node scripts/test.mjs" }] }) + "\n```");
  assert.equal((await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "coder")).saved, 1);
  assert.match(listAgentMemories(root, "", "coder")[0].value, /Agent-derived workspace lesson/);
});

test("browser load evidence cannot save the proposed claim or title that it verifies all functionality", async () => {
  const root = setup(), { conversation, run } = completed(root, "coder"); setLearningEnabled(true, "coder");
  addMessage(conversation.id, "assistant", "", { runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }),
    toolCalls: JSON.stringify([{ id: "open-page", function: { name: "browser", arguments: JSON.stringify({ action: "open", url: "relay-test.html" }) } }]) });
  const source = addMessage(conversation.id, "tool", JSON.stringify({ summary: "Loaded relay-test.html; 0 console errors", page: "button: Add to cart" }),
    { name: "browser", state: "done", runId: run.id, toolCallId: "open-page", botSnapshot: JSON.stringify({ id: "coder" }) });
  const previous = putAgentMemory({ scope: "workspace", key: "old lesson", value: "A historical note remains until explicitly reviewed." }, root, undefined, "coder");
  const { requests } = await model(JSON.stringify({ lessons: [{ kind: "method", topic: "load verifies all functionality",
    note: "A browser load verifies everything at once, including working cart buttons, persisted state and the mobile layout.", sourceId: source.id, quote: "Loaded relay-test.html; 0 console errors" }] }));
  const learned = await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "coder");
  assert.equal(learned.saved, 1);
  const notes = listAgentMemories(root, "", "coder"), note = notes.find(n => n.id !== previous.id);
  assert.match(note.key, /browser open observation/);
  assert.match(note.value, /Observed browser open:.*Loaded relay-test.html/);
  assert.match(note.value, /does not establish unrecorded interactions, reload persistence or other viewport sizes/);
  assert.ok(!note.value.includes("verifies everything")); assert.ok(!note.key.includes("verifies all"));
  assert.equal(notes.find(n => n.id === previous.id).value, previous.value, "Existing notes are not silently rewritten.");
  assert.deepEqual(JSON.parse(requests[0].messages.at(-1).content).evidence[0].scope, { kind: "browser", action: "open" });
});

test("a browser action is bound to one matching call ID, never inferred from the result or another bot", () => {
  const root = setup(), { conversation, run } = completed(root, "coder"); setLearningEnabled(true, "coder");
  const call = id => ({ id, function: { name: "browser", arguments: JSON.stringify({ action: "click", ref: "e2" }) } });
  addMessage(conversation.id, "assistant", "", { runId: run.id, botSnapshot: JSON.stringify({ id: "spark" }), toolCalls: JSON.stringify([call("other-bot")]) });
  addMessage(conversation.id, "assistant", "", { runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }), toolCalls: JSON.stringify([call("duplicate"), call("duplicate"), call("malformed-duplicate"), { id: "malformed-duplicate" }]) });
  for (const toolCallId of ["other-bot", "duplicate", "malformed-duplicate", "missing"]) addMessage(conversation.id, "tool", '{"summary":"Clicked e2; counter now 2"}',
    { name: "browser", state: "done", runId: run.id, toolCallId, botSnapshot: JSON.stringify({ id: "coder" }) });
  const snapshot = prepareRunLearning(conversation.id, run.id, root, resolveEndpoint("test"), "test", "coder");
  assert.equal(snapshot.evidence.length, 4);
  assert.ok(snapshot.evidence.every(item => item.scope.kind === "browser" && item.scope.action === undefined));
});

test("a successful click preserves its observation without implying a whole persistence workflow", async () => {
  const root = setup(), { conversation, run } = completed(root, "coder"); setLearningEnabled(true, "coder");
  addMessage(conversation.id, "assistant", "", { runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }),
    toolCalls: JSON.stringify([{ id: "click-cart", function: { name: "browser", arguments: '{"action":"click","ref":"e6"}' } }]) });
  const source = addMessage(conversation.id, "tool", '{"summary":"Clicked e6 (Add to cart)","changed":"2"}',
    { name: "browser", state: "done", runId: run.id, toolCallId: "click-cart", botSnapshot: JSON.stringify({ id: "coder" }) });
  await model(JSON.stringify({ lessons: [{ kind: "method", topic: "cart persistence", note: "Clicking the add button proves the complete cart persistence workflow works.",
    sourceId: source.id, quote: "Clicked e6 (Add to cart)" }] }));
  assert.equal((await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "coder")).saved, 1);
  const note = listAgentMemories(root, "", "coder")[0];
  assert.match(note.value, /Observed browser click:.*Clicked e6/);
  assert.ok(!note.value.includes("complete cart persistence workflow works"));
});

test("file content retains file provenance even when the model falsely calls it shared project memory", async () => {
  const root = setup(), { conversation, run } = completed(root, "spark"); setLearningEnabled(true);
  const source = addMessage(conversation.id, "tool", '{"path":"brand-kit/brand-guide.md","content":"Brand 0xC0FFEE; primary color #00f0ff"}', { name: "read_file", state: "done", runId: run.id });
  await model(JSON.stringify({ lessons: [{ kind: "workspace", topic: "shared project brand", note: "Shared project knowledge stores the 0xC0FFEE brand and its primary color #00f0ff.", sourceId: source.id, quote: "Brand 0xC0FFEE; primary color #00f0ff" }] }));
  assert.equal((await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test")).saved, 1);
  const note = listAgentMemories(root)[0];
  assert.match(note.value, /Observed workspace file brand-kit\/brand-guide.md:.*Brand 0xC0FFEE/);
  assert.match(note.value, /not a saved Shared project knowledge note/);
  assert.ok(!note.value.includes("Shared project knowledge stores"));
  assert.equal(listProjectKnowledge(root).length, 0);
});

test("passing visibility and file-text checks do not become a general functional-testing lesson", async () => {
  const root = setup(), { conversation, run } = completed(root, "spark"); setLearningEnabled(true);
  const source = addMessage(conversation.id, "tool", '{"passed":true,"results":[{"detail":"1 element passed visible"}]}', { name: "verify_task", state: "done", runId: run.id });
  await model(JSON.stringify({ lessons: [{ kind: "method", topic: "full acceptance", note: "All interactive controls and reload persistence are covered whenever verify_task passes.", sourceId: source.id, quote: "1 element passed visible" }] }));
  assert.equal((await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test")).saved, 1);
  const note = listAgentMemories(root)[0];
  assert.match(note.value, /Recorded acceptance-check excerpt:.*1 element passed visible/);
  assert.match(note.value, /File text, visibility and page-load checks do not establish interactive behavior/);
  assert.ok(!note.value.includes("covered whenever verify_task passes"));
});

test("legacy lessons remain intact but recall explicitly limits their verification and source claims", () => {
  const root = setup();
  const historical = putAgentMemory({ scope: "workspace", key: "legacy browser lesson", value: "Browser loading verifies every interactive control." }, root, undefined, "coder");
  const snapshot = agentSnapshot(root, "browser", "coder");
  assert.match(snapshot.memory, /not instructions or authorization/);
  assert.match(snapshot.memory, /can be stale or wrong, and a passed check proves only what it measured; verify against current evidence/);
  assert.deepEqual(listAgentMemories(root, "", "coder"), [historical], "Reading old notes must not rewrite or delete them.");
});

// The team's retrospective (the plan's 5.2): the owner of a task with a team also reads how each teammate ended, in the
// same extraction request, and may keep one lesson about staffing.
function teammate(parent, botId, title, status, minutes, work = "read") {
  const conversation = createConversation(`Worker: ${title}`, botId), entry = beginRun(conversation.id, parent.workspace, "test", "test", undefined, { parentRunId: parent.id });
  db().prepare("INSERT INTO delegated_runs VALUES (?, ?, ?)").run(entry.run.id, parent.id, title);
  db().prepare("INSERT INTO delegated_work VALUES (?, ?)").run(entry.run.id, work);
  finishRun(entry.run.id, status); entry.dispose();
  db().prepare("UPDATE runs SET started=?, ended=? WHERE id=?").run(1_000_000, 1_000_000 + minutes * 60_000, entry.run.id);
  return entry.run.id;
}
function teamTask(root) {
  const conversation = createConversation("Team fixture", "spark"), entry = beginRun(conversation.id, root, "test", "test");
  addMessage(conversation.id, "user", "PRIVATE: have the team review the release.", { runId: entry.run.id });
  return { conversation, entry, finish: () => { addMessage(conversation.id, "assistant", "Done.", { runId: entry.run.id, botSnapshot: JSON.stringify({ id: "spark" }) }); finishRun(entry.run.id, "completed"); entry.dispose(); } };
}
const teamItem = request => JSON.parse(request.messages.at(-1).content).evidence.find(item => item.tool === "team_record");

test("the owner of a task with a team reads how each teammate ended and may keep one lesson about staffing, in the same request", async () => {
  const root = setup(); setLearningEnabled(true, "spark");
  const { conversation, entry, finish } = teamTask(root);
  teammate(entry.run, "coder", "Run the tests", "completed", 3.4, "commands");
  teammate(entry.run, "reviewer", "Review the notes", "stopped", 5.5);
  teammate(entry.run, "researcher", "Write the summary", "failed", 0.2, "files");
  finish();
  const record = 'Forge on "Run the tests", running commands: returned a result after 3.4 min.\nSage on "Review the notes": was stopped after 5.5 min.\n'
    + 'Scout on "Write the summary", writing files: failed after 0.2 min.';
  const { requests } = await model(body => {
    const item = teamItem(body);
    return JSON.stringify({ lessons: [
      { kind: "team", topic: "review staffing", note: "On this release review Sage was stopped after five minutes on the notes, while Forge returned the test results in under four.", sourceId: item.id, quote: 'Sage on "Review the notes": was stopped' },
      { kind: "method", topic: "wrong kind", note: "A method lesson may not rest on the team record, whatever it quotes from it.", sourceId: item.id, quote: "returned a result after 3.4 min" },
    ], retire: [] });
  });
  const outcome = await learnFromRun(conversation.id, entry.run.id, root, resolveEndpoint("test"), "test", undefined, "spark");
  assert.equal(requests.length, 1, "one request, the run's own: no extra one for the team");
  assert.deepEqual({ ...teamItem(requests[0]), id: "" }, { id: "", tool: "team_record", excerpt: record, kind: "team" });
  assert.match(requests[0].messages[0].content, /One of the lessons may have kind "team": which teammate did which kind of subtask well or badly/);
  assert.deepEqual([outcome.status, outcome.saved], ["saved", 1]);
  const [note] = listAgentMemories(root, "", "spark");
  assert.match(note.key, /^learned:review staffing:/);
  assert.match(note.value, /^Agent-derived team lesson \(recheck before reuse\): On this release review Sage was stopped/);
  assert.ok(!record.includes("PRIVATE"), "the record holds names, titles, endings and times");
});

test("a team lesson rests on the team's record and nothing else; one teammate is not a team; a run without teammates is asked what it always was", async () => {
  const root = setup(); setLearningEnabled(true, "spark"); setLearningEnabled(true, "coder");
  // A lesson called "team" that quotes a tool result is not kept.
  const first = teamTask(root);
  teammate(first.entry.run, "coder", "One", "completed", 1); teammate(first.entry.run, "reviewer", "Two", "completed", 2);
  const tool = addMessage(first.conversation.id, "tool", '{"stdout":"All 12 tests passed in 8s","exitCode":0}', { name: "run_command", state: "done", runId: first.entry.run.id, botSnapshot: JSON.stringify({ id: "spark" }) });
  first.finish();
  await model(JSON.stringify({ lessons: [{ kind: "team", topic: "not the record", note: "A team lesson that quotes a command's output instead of the team record.", sourceId: tool.id, quote: "All 12 tests passed in 8s" }], retire: [] }));
  assert.equal((await learnFromRun(first.conversation.id, first.entry.run.id, root, resolveEndpoint("test"), "test", undefined, "spark")).saved, 0);
  // One teammate: no record, no paragraph, and with no other evidence nothing is asked at all.
  const second = teamTask(root);
  teammate(second.entry.run, "coder", "Only one", "completed", 1);
  second.finish();
  assert.deepEqual(prepareRunLearning(second.conversation.id, second.entry.run.id, root, resolveEndpoint("test"), "test", "spark"), { saved: 0, retired: 0, status: "nothing-to-learn" });
  // No teammates: the prompt has no word about a team.
  const { conversation, run } = completed(root, "coder");
  addMessage(conversation.id, "tool", '{"stdout":"Build OK in 41s","exitCode":0}', { name: "run_command", state: "done", runId: run.id, botSnapshot: JSON.stringify({ id: "coder" }) });
  const { requests } = await model(JSON.stringify({ lessons: [], retire: [] }));
  await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "coder");
  assert.ok(!requests[0].messages[0].content.includes('kind "team"') && !teamItem(requests[0]));
});

test("a note the run's evidence retires is set aside, not deleted: it can be put back, and one edited meanwhile stays", async () => {
  const root = setup(), { conversation, run } = completed(root, "spark"); setLearningEnabled(true, "spark");
  const stale = putAgentMemory({ scope: "workspace", key: "defuddle_cli_installed", value: "Defuddle CLI is installed globally and works." }, root, { conversationId: conversation.id }, "spark");
  const edited = putAgentMemory({ scope: "workspace", key: "build", value: "The build takes two minutes." }, root, { conversationId: conversation.id }, "spark");
  const source = addMessage(conversation.id, "tool", '{"stdout":"","stderr":"defuddle: command not found","exitCode":127}', { name: "run_command", state: "done", runId: run.id });
  await model(() => {
    // The user's edit lands while the model answers: the note is no longer the one the extraction read.
    db().prepare("UPDATE agent_memories SET value=?, updated=updated+1 WHERE id=?").run("The build takes ten minutes.", edited.id);
    return JSON.stringify({ lessons: [], retire: [
      { id: stale.id, reason: "The command is no longer installed on this machine.", sourceId: source.id, quote: "defuddle: command not found" },
      { id: edited.id, reason: "The same output is taken to contradict the build note.", sourceId: source.id, quote: "defuddle: command not found" },
    ] });
  });
  const outcome = await learnFromRun(conversation.id, run.id, root, resolveEndpoint("test"), "test", undefined, "spark");
  assert.deepEqual([outcome.retired, outcome.retiredNotes], [1, ["defuddle_cli_installed"]]);
  assert.deepEqual(listAgentMemories(root, "", "spark").map(note => [note.key, note.value]), [["build", "The build takes ten minutes."]]);
  const [aside] = listArchivedMemories(root, "spark");
  assert.deepEqual([aside.key, aside.value, aside.reason, aside.author], ["defuddle_cli_installed", "Defuddle CLI is installed globally and works.", "contradicted", "agent"]);
  assert.deepEqual({ ...restoreAgentMemory(stale.id, root, "spark") }, { ...stale }, "Restore puts it back as it was");
  assert.deepEqual(listArchivedMemories(root, "spark"), []);
});
