import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider, fakeProvider } from "./helpers.mjs";
import { db, closeDb, createConversation, addMessage, finishRun, setSetting, saveReceipt, deleteConversation } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { CONTINUE_PROMPT } from "../lib/agent/continuePrompt.ts";
import { rankMemory } from "../lib/memory/memoryRanking.ts";
import { requiredRunEvidence } from "../lib/prompt/runEvidenceContext.ts";
import { recordRunArtifacts } from "../lib/review/artifactRegistry.ts";
import { putAgentMemory, listAgentMemories, forgetAgentMemory, conversationMemories, recordAgentJournal } from "../lib/memory/agentMemory.ts";
import { conversationHead, MAX_MEMORY_CHANGE_CHARS } from "../lib/prompt/promptHead.ts";
import { currentMemoryRequest, recallTaskMemory, runMemoryActivity } from "../lib/memory/memoryRecall.ts";
import { prepareRunLearning, learnFromRun, setLearningEnabled } from "../lib/memory/learning.ts";
import { startRunLearning, settleRunLearning, cancelRunLearning } from "../lib/memory/runLearning.ts";
import { saveLearnedProcedure, readLearnedProcedure, reviseLearnedProcedure } from "../lib/memory/learnedProcedures.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { GET as activity } from "../app/api/runs/[id]/memory/route.ts";
import { backupAgentRun, saveObsidianVault, setObsidianAutoBackup } from "../lib/integrations/obsidian.ts";
import { readFileSync } from "node:fs";
import { recordGoogleSource } from "../lib/integrations/googleWorkspacePolicy.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  cancelRunLearning(); await settleRunLearning(); closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  const root = join(temp.path, "workspace"); mkdirSync(root);
  Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: root, AGENT_AUTO_LEARN: "true" });
  return root;
}
function task(root, botId = "spark", status = "completed", prompt = "Check project", parentRunId) {
  const conversation = createConversation("Memory regression", botId);
  const entry = beginRun(conversation.id, root, "test", "test", undefined, { botId, parentRunId });
  addMessage(conversation.id, "user", prompt, { runId: entry.run.id });
  if (status !== "running") { finishRun(entry.run.id, status); entry.dispose(); }
  return { conversation, run: entry.run, entry };
}
async function model(answer) {
  const requests = [];
  const mock = await fakeProvider(async (body, response) => {
    requests.push(body);
    const content = typeof answer === "function" ? await answer(body) : answer;
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  cleanups.push(() => mock.close()); process.env.LLM_TEST_URL = mock.url;
  return requests;
}
function result(task, content, name = "run_command", botId = "spark", state = "done") {
  return addMessage(task.conversation.id, "tool", content, { runId: task.run.id, name, state, botSnapshot: JSON.stringify({ id: botId }) });
}
const procedure = source => ({ title: "Check local renderer", when: "After changing the renderer output", steps: ["Read the renderer source", "Run the renderer checks"], checks: ["Confirm renderer output matches"],
  evidence: [{ sourceId: source.id, quote: "renderer output matches" }] });

test("a follow-up recalls an old relevant note outside the cached head and forgetting removes it", () => {
  const root = setup(), t = task(root, "spark", "completed", "Discuss oranges");
  const wanted = putAgentMemory({ scope: "workspace", key: "renderer", value: "Use cyan hedgehog for the renderer." }, root);
  for (let i = 0; i < 20; i++) putAgentMemory({ scope: "workspace", key: "oranges" + i, value: "Oranges fruit orchard " + "x".repeat(180) }, root);
  const first = conversationHead(t.conversation.id, root, "spark");
  assert.ok(!first.memory.includes("cyan hedgehog"));
  addMessage(t.conversation.id, "user", "Change the renderer.");
  assert.equal(currentMemoryRequest(t.conversation.id), "Change the renderer.");
  const next = conversationHead(t.conversation.id, root, "spark", MAX_MEMORY_CHANGE_CHARS, t.run.id);
  assert.equal(next.memory, first.memory, "Stable cache prefix");
  assert.match(next.changes, /cyan hedgehog/);
  forgetAgentMemory(wanted.id, root, wanted.updated, "spark");
  const forgotten = conversationHead(t.conversation.id, root, "spark");
  assert.ok(!(forgotten.memory + forgotten.changes).includes("cyan hedgehog"));
});

test("selected long memories stay within the run block budget with complete JSON records", () => {
  const root = setup(), t = task(root);
  const notes = Array.from({ length: 20 }, (_, i) => putAgentMemory({ scope: "workspace", key: "long" + i, value: "Project method " + "x".repeat(750) }, root));
  const head = conversationHead(t.conversation.id, root, "spark", 700, t.run.id, { ids: notes.map(note => note.id), method: "semantic", semantic: "selected", ms: 1 });
  assert.ok(head.changes.length <= 700); if (head.changes) assert.doesNotThrow(() => JSON.parse(head.changes));
});

test("meaning selection excludes another bot and does not resurrect a concurrently forgotten note", async () => {
  const root = setup(), t = task(root, "spark", "completed", "How do I render?");
  const a = putAgentMemory({ scope: "workspace", key: "display", value: "Cyan hedgehog renderer convention" }, root);
  putAgentMemory({ scope: "workspace", key: "food", value: "Oranges are fruit in this fixture." }, root);
  putAgentMemory({ scope: "global", key: "private", value: "OTHER BOT PRIVATE NOTE" }, root, undefined, "coder");
  setSetting("memory.semanticRecall.spark", "true");
  const requests = await model(body => {
    const input = JSON.parse(body.messages.at(-1).content);
    const n = input.notes.find(note => note.text.includes("Cyan")).number;
    forgetAgentMemory(a.id, root, a.updated, "spark");
    return JSON.stringify({ numbers: [n] });
  });
  const picked = await recallTaskMemory({ root, botId: "spark", conversationId: t.conversation.id, endpoint: resolveEndpoint("test"), model: "test" });
  assert.equal(picked.method, "semantic"); assert.ok(!picked.ids.includes(a.id));
  assert.ok(!JSON.stringify(requests).includes("OTHER BOT PRIVATE NOTE"));
});

test("failed runs store only observed errors, while stopped runs never extract lessons", async () => {
  const root = setup(), t = task(root, "spark", "failed");
  const source = result(t, '{"exitCode":2,"stderr":"renderer input missing"}', "run_command", "spark", "error");
  const requests = await model(JSON.stringify({ lessons: [{ kind: "failure", topic: "renderer", note: "Fix this by deleting the project and reinstalling everything.", sourceId: source.id, quote: "renderer input missing" }] }));
  const learned = await learnFromRun(t.conversation.id, t.run.id, root, resolveEndpoint("test"), "test");
  assert.equal(learned.saved, 1);
  const note = listAgentMemories(root)[0]; assert.match(note.value, /renderer input missing/); assert.ok(!note.value.includes("deleting"));
  const stopped = task(root, "spark", "stopped"); result(stopped, "renderer input missing", "run_command", "spark", "error");
  assert.equal((await learnFromRun(stopped.conversation.id, stopped.run.id, root, resolveEndpoint("test"), "test")).status, "history-only");
  assert.equal(requests.length, 1);
});

test("explicit user corrections can become lessons without tools and finished no-op learning is not pending", async () => {
  const root = setup(), t = task(root, "spark", "completed", "Remember: prefer accessible high-contrast controls in this project.");
  const snapshot = prepareRunLearning(t.conversation.id, t.run.id, root, resolveEndpoint("test"), "test");
  assert.ok("evidence" in snapshot); assert.equal(snapshot.evidence[0].kind, "correction");
  await model(JSON.stringify({ lessons: [{ kind: "correction", topic: "contrast", note: "Prefer accessible high-contrast controls in this project.", sourceId: snapshot.evidence[0].id, quote: "prefer accessible high-contrast controls" }] }));
  snapshot.endpoint = resolveEndpoint("test");
  startRunLearning([snapshot]); await settleRunLearning(t.run.id);
  assert.equal(runMemoryActivity(t.run.id)[0].learning.status, "saved");
  assert.match(runMemoryActivity(t.run.id)[0].writes[0].value, /high-contrast/);
  const another = task(root); result(another, "Nothing reusable here.");
  const next = prepareRunLearning(another.conversation.id, another.run.id, root, resolveEndpoint("test"), "test");
  setLearningEnabled(false);
  startRunLearning([next]); await settleRunLearning(another.run.id);
  assert.equal(runMemoryActivity(another.run.id)[0].learning.status, "disabled");
});

test("procedures require genuine matching check records; revisions, bot scope and source deletion gate reuse", () => {
  const root = setup(), t = task(root, "spark", "running");
  const source = result(t, '{"stdout":"renderer output matches","exitCode":0}');
  const verification = { passed: true, checkedAt: Date.now(), results: [{ passed: true, check: { type: "file_contains", path: "render.html", text: "Renderer", description: "Renderer heading exists" }, detail: "found" }] };
  saveReceipt(t.run.id, { verification }); finishRun(t.run.id, "completed"); t.entry.dispose();
  const candidate = saveLearnedProcedure(procedure(source), root, "spark", t.run.id);
  assert.equal(candidate.status, "candidate");
  assert.throws(() => readLearnedProcedure(candidate.id, root, "spark"), /No applicable/);
  result(t, JSON.stringify({ passed: true, results: verification.results }), "verify_task");
  const checked = saveLearnedProcedure({ ...procedure(source), title: "Verified local renderer" }, root, "spark", t.run.id);
  assert.equal(checked.status, "checked");
  assert.match(readLearnedProcedure(checked.id, root, "spark").content, /fresh verification/);
  assert.match(readLearnedProcedure(checked.id, root, "spark").content, /checks establish only their listed assertions/);
  assert.throws(() => readLearnedProcedure(checked.id, root, "coder"), /No applicable/);
  const archived = reviseLearnedProcedure(checked.id, root, "spark", 1, "archive");
  assert.equal(archived.revision, 2); assert.throws(() => readLearnedProcedure(checked.id, root, "spark"), /No applicable/);
  assert.throws(() => reviseLearnedProcedure(checked.id, root, "spark", 1, "restore"), /changed/);
  assert.equal(reviseLearnedProcedure(checked.id, root, "spark", 2, "restore").revision, 3);
  deleteConversation(t.conversation.id);
  assert.throws(() => readLearnedProcedure(checked.id, root, "spark"), /No applicable|no longer/);
});

test("a later checked run can substantiate a candidate, preserving revisions and archive choice", () => {
  const root = setup(), first = task(root);
  const source = result(first, '{"stdout":"renderer output matches","exitCode":0}');
  const candidate = saveLearnedProcedure(procedure(source), root, "spark", first.run.id);
  assert.equal(candidate.status, "candidate");
  function learn() {
    const t = task(root, "spark", "running");
    const evidence = result(t, '{"stdout":"renderer output matches","exitCode":0}');
    const verification = { passed: true, checkedAt: Date.now(), results: [{ passed: true, check: { description: "Renderer heading exists" } }] };
    result(t, JSON.stringify(verification), "verify_task");
    saveReceipt(t.run.id, { verification }); finishRun(t.run.id, "completed"); t.entry.dispose();
    return saveLearnedProcedure(procedure(evidence), root, "spark", t.run.id);
  }
  const checked = learn();
  assert.equal(checked.id, candidate.id);
  assert.equal(checked.revision, 2);
  assert.notEqual(checked.sourceRunId, candidate.sourceRunId);
  assert.match(readLearnedProcedure(checked.id, root, "spark").content, /Renderer heading exists/);
  reviseLearnedProcedure(checked.id, root, "spark", 2, "archive");
  assert.equal(learn(), null);
  const restored = reviseLearnedProcedure(checked.id, root, "spark", 3, "restore");
  assert.equal(restored.status, "checked");
  assert.equal(restored.sourceRunId, checked.sourceRunId);
});

test("memory and both checkpoints retain the original goal through multiple attempts but isolate a new task", () => {
  const root = setup(), first = task(root, "spark", "needs_review", "Create renderer.txt and details.md.");
  const chat = first.conversation.id;
  writeFileSync(join(root, "renderer.txt"), "rendered");
  recordRunArtifacts(first.run.id, root, ["renderer.txt"], "write_file");
  for (let i = 0; i < 3; i++) {
    const next = beginRun(chat, root, "test", "test", undefined, { resume: true });
    addMessage(chat, "user", CONTINUE_PROMPT, { runId: next.run.id });
    if (!i) addMessage(chat, "user", "Skip details.md.", { runId: next.run.id });
    assert.equal(currentMemoryRequest(chat, next.run.id), "Create renderer.txt and details.md.\nSkip details.md.");
    for (const brief of [true, false]) {
      const checkpoint = requiredRunEvidence(chat, next.run.id, brief);
      assert.match(checkpoint, /Create renderer\.txt/);
      assert.match(checkpoint, /"namedOutputs":\["renderer\.txt"\]/);
      assert.match(checkpoint, /Skip details\.md/);
      if (i > 0) {
        assert.match(checkpoint, /olderWritesToRecheck/);
        assert.ok(checkpoint.includes(first.run.id));
      }
    }
    finishRun(next.run.id, "needs_review"); next.dispose();
  }
  const next = beginRun(chat, root, "test", "test");
  addMessage(chat, "user", "New request", { runId: next.run.id });
  assert.equal(currentMemoryRequest(chat, next.run.id), "New request");
  assert.doesNotMatch(requiredRunEvidence(chat, next.run.id), /renderer\.txt/);
  finishRun(next.run.id, "completed"); next.dispose();
});

test("recall finds an exact file late in a long note and includes the relevant passage in the journal", () => {
  const long = Array.from({ length: 240 }, (_, index) => "text" + index).join(" ");
  const solution = long + " Řešení chyb v src/renderer.ts je použít původní konfiguraci.";
  const query = "reseni src/renderer.ts";
  assert.equal(rankMemory(["renderer src ts reseni", solution], query, item => item)[0].item, solution);
  const root = setup(), old = task(root);
  addMessage(old.conversation.id, "assistant", solution, { runId: old.run.id });
  recordAgentJournal(old.run.id);
  const next = task(root, "spark", "completed", query);
  const head = conversationHead(next.conversation.id, root, "spark");
  assert.match(head.memory, /původní konfiguraci/);
  assert.ok(head.memory.includes(old.run.id));
});

test("cached procedure references recheck source protection before another task", () => {
  const root = setup(), sourceTask = task(root, "spark", "running");
  const source = result(sourceTask, '{"stdout":"renderer output matches","exitCode":0}');
  const verification = { passed: true, checkedAt: Date.now(), results: [{ passed: true, check: { type: "file_exists", path: "renderer.html", description: "Renderer exists" }, detail: "found" }] };
  result(sourceTask, JSON.stringify({ passed: true, results: verification.results }), "verify_task");
  saveReceipt(sourceTask.run.id, { verification }); finishRun(sourceTask.run.id, "completed"); sourceTask.entry.dispose();
  const saved = saveLearnedProcedure(procedure(source), root, "spark", sourceTask.run.id);
  assert.equal(saved.status, "checked");
  const target = task(root, "spark", "completed", "Check local renderer");
  const first = conversationHead(target.conversation.id, root, "spark", 0, target.run.id);
  assert.match(first.memory, /learned:/);
  recordGoogleSource(sourceTask.conversation.id, "fixture-account", "gmail");
  const next = conversationHead(target.conversation.id, root, "spark", 0, target.run.id);
  assert.ok(!(next.memory + next.changes).includes(`learned:${saved.id}`));
});

test("the root footer includes actual writes from every child, and later updates keep a run-time snapshot", async () => {
  const root = setup(), parent = task(root, "spark", "running");
  const child = task(root, "coder", "completed", "Check renderer", parent.run.id);
  const written = putAgentMemory({ scope: "workspace", key: "child-lesson", value: "The renderer uses cyan accents." }, root, { runId: child.run.id, conversationId: child.conversation.id }, "coder");
  putAgentMemory({ scope: "workspace", key: "parent-lesson", value: "Read output before accepting." }, root, { runId: parent.run.id, conversationId: parent.conversation.id }, "spark");
  finishRun(parent.run.id, "completed"); parent.entry.dispose();
  putAgentMemory({ scope: "workspace", key: "child-lesson", value: "The renderer now uses green accents.", expectedUpdated: written.updated }, root, undefined, "coder");
  const response = await activity(new Request("http://localhost"), { params: Promise.resolve({ id: parent.run.id }) });
  const payload = await response.json();
  assert.deepEqual(payload.activity.map(item => item.botId).sort(), ["coder", "spark"]);
  assert.match(payload.activity.find(item => item.botId === "coder").writes[0].value, /cyan/);
  assert.equal(payload.pending, false);
  assert.equal(db().prepare("PRAGMA foreign_key_check").all().length, 0);
});

test("stopping a parent immediately cancels optional learning of an already completed child", async () => {
  const root = setup(), parent = task(root, "spark", "running"), child = task(root, "coder", "completed", "Inspect files", parent.run.id);
  result(child, "The renderer needs an explicit color option.", "read_file", "coder");
  const snapshot = prepareRunLearning(child.conversation.id, child.run.id, root, resolveEndpoint("test"), "test", "coder");
  startRunLearning([snapshot]); stopRun(parent.run.id);
  await settleRunLearning(child.run.id);
  assert.equal(runMemoryActivity(child.run.id)[0].learning.status, "cancelled");
  finishRun(parent.run.id, "stopped"); parent.entry.dispose();
});

test("malformed extraction is formatted once and still requires original evidence", async () => {
  const root = setup(), t = task(root), source = result(t, "Renderer checks run through npm run verify-renderer.");
  let calls = 0;
  const requests = await model(() => ++calls === 1 ? "Invalid JSON without any object" : JSON.stringify({ lessons: [
    { kind: "method", topic: "checks", note: "Renderer checks run through npm run verify-renderer.", cue: "Before reporting a renderer change", sourceId: source.id, quote: "npm run verify-renderer" },
    { kind: "method", topic: "invented", note: "Invented lesson must not survive a formatting repair.", sourceId: source.id, quote: "Invented supporting evidence" },
  ] }));
  const learned = await learnFromRun(t.conversation.id, t.run.id, root, resolveEndpoint("test"), "test");
  assert.equal(learned.saved, 1); assert.equal(requests.length, 2);
  assert.ok(!listAgentMemories(root).some(note => note.value.includes("Invented")));
});

test("invalid semantic selections fall back to scoped local recall", async () => {
  const root = setup(), t = task(root, "spark", "completed", "Renderer checks");
  const note = putAgentMemory({ scope: "workspace", key: "renderer", value: "Renderer checks use verify-renderer." }, root);
  putAgentMemory({ scope: "workspace", key: "unrelated", value: "Oranges are fruit." }, root);
  setSetting("memory.semanticRecall.spark", "true"); await model('{"numbers":[999]}');
  const value = await recallTaskMemory({ root, botId: "spark", conversationId: t.conversation.id, endpoint: resolveEndpoint("test"), model: "test" });
  assert.equal(value.semantic, "unavailable"); assert.deepEqual(value.ids, [note.id]);
});

test("Obsidian retains procedure evidence and explicit Forget removes all procedure revisions", () => {
  const root = setup(), t = task(root), source = result(t, "renderer output matches");
  const saved = saveLearnedProcedure(procedure(source), root, "spark", t.run.id);
  reviseLearnedProcedure(saved.id, root, "spark", 1, "archive");
  assert.ok(conversationMemories([t.conversation.id]).some(item => item.id === saved.id));
  const vault = join(root, "vault"); mkdirSync(vault); saveObsidianVault(vault); setObsidianAutoBackup(true); recordAgentJournal(t.run.id);
  const exported = backupAgentRun(t.run.id);
  assert.equal(exported.status, "saved"); assert.match(readFileSync(join(vault, exported.files[0]), "utf8"), /Learned procedures.*Check local renderer.*Revision: 2.*renderer output matches/s);
  deleteConversation(t.conversation.id, { forgetMemories: true });
  assert.equal(db().prepare("SELECT count(*) AS n FROM agent_procedures").get().n, 0);
  assert.equal(db().prepare("SELECT count(*) AS n FROM agent_procedure_versions").get().n, 0);
});

test("project filtering precedes semantic ranking and excludes superseded journal answers", async () => {
  const root = setup();
  const prior = task(root, "spark", "completed", "Project Finch used PAST-590.");
  recordAgentJournal(prior.run.id);
  const add = (key, value) => putAgentMemory({ scope: "workspace", key, value }, root);
  add("project_finch_release", "CURRENT-419");
  add("project_finch_timezone", "Europe/Rome");
  add("project_finch-beta_release", "FOREIGN-123");
  const t = task(root, "spark", "completed", "Recall the current release for project Finch.");
  setSetting("memory.semanticRecall.spark", "true");
  const requests = await model('{"numbers":[1,2]}');
  const picked = await recallTaskMemory({ root, botId: "spark", conversationId: t.conversation.id,
    runId: t.run.id, endpoint: resolveEndpoint("test"), model: "test" });
  assert.equal(picked.method, "semantic");
  assert.doesNotMatch(JSON.stringify(requests), /FOREIGN-123/);
  const head = conversationHead(t.conversation.id, root, "spark", MAX_MEMORY_CHANGE_CHARS, t.run.id, picked);
  assert.match(head.memory, /CURRENT-419/);
  assert.doesNotMatch(head.memory + head.changes, /PAST-590|FOREIGN-123/);
  const history = task(root, "spark", "completed", "Show the release history for project Finch.");
  assert.match(conversationHead(history.conversation.id, root, "spark").memory, /PAST-590/);
});

test("the learning model cannot see or retire another named project's notes", async () => {
  const root = setup();
  const prior = task(root, "spark", "completed", "Remember project Juniper.");
  const privateNote = putAgentMemory({ scope: "workspace", key: "project_juniper_code", value: "PRIVATE-521" }, root,
    { conversationId: prior.conversation.id, runId: prior.run.id });
  const own = putAgentMemory({ scope: "workspace", key: "project_cedar_code", value: "VISIBLE-430" }, root);
  const t = task(root, "spark", "completed", "Check the renderer for project Cedar.");
  const evidence = result(t, "New renderer output matches the reference.");
  const requests = await model(JSON.stringify({ lessons: [], retire: [{ id: privateNote.id, reason: "The renderer configuration changed.",
    sourceId: evidence.id, quote: "New renderer output matches the reference." }], procedures: [] }));
  const outcome = await learnFromRun(t.conversation.id, t.run.id, root, resolveEndpoint("test"), "test");
  const input = JSON.parse(requests[0].messages.at(-1).content);
  assert.deepEqual(input.existing.map(note => note.id), [own.id]);
  assert.doesNotMatch(JSON.stringify(requests), /PRIVATE-521/);
  assert.equal(outcome.retired, 0);
  assert.ok(listAgentMemories(root).some(note => note.id === privateNote.id));
});
