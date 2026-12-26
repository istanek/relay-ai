import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { db, closeDb, createConversation, addMessage, finishRun, deleteConversation, saveRunContextBlock, runContextBlocks } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { putAgentMemory, forgetAgentMemory, recordAgentJournal, listAgentMemories } from "../lib/memory/agentMemory.ts";
import { listProjectKnowledge, saveProjectKnowledge, shareProjectKnowledge, deleteProjectKnowledge, projectKnowledgeWorkspace, projectKnowledgeReference } from "../lib/memory/projectKnowledge.ts";
import { conversationHead, MAX_MEMORY_CHANGE_CHARS } from "../lib/prompt/promptHead.ts";
import { localMemorySelection, runMemoryActivity } from "../lib/memory/memoryRecall.ts";
import { runContextBlock } from "../lib/prompt/runContext.ts";
import { recordGoogleSource } from "../lib/integrations/googleWorkspacePolicy.ts";
import { GET, POST } from "../app/api/project-knowledge/route.ts";
import { checkHttpRequest, SESSION_HEADER } from "../lib/security/httpPerimeter.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { getBot } from "../lib/team/bots.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  const root = join(temp.path, "workspace"); mkdirSync(root);
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: root });
  return root;
}
function task(root, botId = "spark", prompt = "Which project decisions apply?") {
  const conversation = createConversation("Project knowledge", botId), entry = beginRun(conversation.id, root, "test", "test", undefined, { botId });
  addMessage(conversation.id, "user", prompt, { runId: entry.run.id }); finishRun(entry.run.id, "completed"); entry.dispose();
  return { conversation, run: entry.run };
}
const save = (root, title = "Website accent", content = "Use violet river accents for this project.") => saveProjectKnowledge(root, { title, content });
const request = (body, headers = {}) => new Request("http://localhost/api/project-knowledge", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const memory = head => head.memory + head.changes;

test("explicit project knowledge reaches two bots without exposing either bot's private notes or another workspace", () => {
  const root = setup(), other = join(root, "other"); mkdirSync(other);
  putAgentMemory({ scope: "workspace", key: "Spark private", value: "Orangeprivate secretless preference." }, root, undefined, "spark");
  putAgentMemory({ scope: "workspace", key: "Mia private", value: "Blueprivate secretless preference." }, root, undefined, "coder");
  const note = save(root); save(other, "Other workspace", "Anotherproject exclusive note.");
  assert.ok(localMemorySelection(root, "spark", "Jaké jméno a přesnou barvu má náš projekt?").ids.includes(projectKnowledgeReference(note.id, 1)));
  for (const botId of ["spark", "coder"]) {
    const t = task(root, botId), head = conversationHead(t.conversation.id, root, botId, MAX_MEMORY_CHANGE_CHARS, t.run.id);
    assert.match(memory(head), /violet river/);
    assert.ok(!memory(head).includes(botId === "spark" ? "Blueprivate" : "Orangeprivate"));
    assert.ok(!memory(head).includes("Anotherproject"));
    assert.deepEqual(runMemoryActivity(t.run.id)[0].recall.supplied.filter(item => item.kind === "project"),
      [{ id: projectKnowledgeReference(note.id, 1), title: note.title, kind: "project" }]);
  }
  const foreign = task(other, "coder");
  assert.ok(!memory(conversationHead(foreign.conversation.id, other, "coder")).includes("violet river"));
});

test("canonical workspace aliases share exactly one project and edits survive restart", () => {
  const root = setup(), alias = join(root, "..", "alias");
  symlinkSync(root, alias, process.platform === "win32" ? "junction" : "dir");
  const note = save(root);
  assert.equal(projectKnowledgeWorkspace(alias), projectKnowledgeWorkspace(root));
  assert.equal(listProjectKnowledge(alias)[0].id, note.id);
  const updated = saveProjectKnowledge(alias, { id: note.id, expectedRevision: 1, title: note.title, content: "Use amber accents instead." });
  assert.equal(updated.revision, 2); closeDb();
  assert.equal(listProjectKnowledge(root)[0].content, updated.content);
  assert.throws(() => saveProjectKnowledge(root, { id: note.id, expectedRevision: 1, title: note.title, content: "Stale update" }), /changed/);
  assert.throws(() => deleteProjectKnowledge(root, note.id, 1), /changed/);
  assert.equal(db().prepare("PRAGMA foreign_key_check").all().length, 0);
});

test("revision and removal invalidate frozen shared context and recorded run blocks", () => {
  const root = setup(), t = task(root), note = save(root);
  const frozen = conversationHead(t.conversation.id, root, "spark", 0, t.run.id);
  assert.match(frozen.memory, /violet river/);
  const changed = saveProjectKnowledge(root, { id: note.id, expectedRevision: 1, title: note.title, content: "Use amber lakes instead." });
  const refreshed = conversationHead(t.conversation.id, root, "spark", MAX_MEMORY_CHANGE_CHARS, t.run.id);
  assert.ok(!memory(refreshed).includes("violet river")); assert.match(memory(refreshed), /amber lakes/);
  saveRunContextBlock(t.run.id, runContextBlock({ runStart: new Date(), taskState: "Keep this state", memoryChanges: refreshed.changes,
    contract: null, plan: [], scheduled: "", recovery: "", handoffReference: "", outputRecovery: "", firstRoundNote: "", startJudgment: "" }));
  assert.match(runContextBlocks(t.conversation.id).get(t.run.id), /amber lakes/);
  deleteProjectKnowledge(root, changed.id, changed.revision);
  const forgotten = conversationHead(t.conversation.id, root, "spark");
  assert.ok(!memory(forgotten).includes("amber lakes"));
  assert.ok(!runContextBlocks(t.conversation.id).get(t.run.id).includes("amber lakes"));
  assert.match(runContextBlocks(t.conversation.id).get(t.run.id), /Keep this state/);
});

test("shared selections obey small context budgets and preserve complete JSON records", () => {
  const root = setup(), t = task(root);
  for (let i = 0; i < 8; i++) save(root, "Project decision " + i, "Project details " + "x".repeat(750));
  const selection = localMemorySelection(root, "spark", "Project decision");
  const head = conversationHead(t.conversation.id, root, "spark", 1100, t.run.id, selection);
  assert.ok(head.changes.length <= 1100); const parsed = JSON.parse(head.changes);
  assert.equal(parsed.project.length, 1); assert.equal(parsed.project[0].content.length, 766);
  assert.equal(runMemoryActivity(t.run.id)[0].recall.supplied.filter(item => item.kind === "project").length, 1);
});

test("explicit shared lookup retrieves notes omitted from context without mixing bot-private or foreign project notes", async () => {
  const root = setup(), other = join(root, "other"); mkdirSync(other);
  const t = task(root), context = { workspace: root, conversationId: t.conversation.id, bot: getBot("spark") };
  putAgentMemory({ scope: "workspace", key: "Spark private", value: "Private Spark preference." }, root, undefined, "spark");
  putAgentMemory({ scope: "workspace", key: "Mia private", value: "Private Mia preference." }, root, undefined, "coder");
  const shared = Array.from({ length: 6 }, (_, i) => save(root, "Project decision " + i, "Project details " + "x".repeat(750)));
  const foreign = save(other, "Other project", "Foreign project fact.");
  const selection = localMemorySelection(root, "spark", "Project decision");
  const head = conversationHead(t.conversation.id, root, "spark", 1100, t.run.id, selection);
  const omitted = shared.find(note => !memory(head).includes(note.id)); assert.ok(omitted);

  const privateList = (await executeTool("memory", { action: "list" }, context)).result;
  assert.deepEqual(privateList.notes.map(note => note.key), ["Spark private"]);
  assert.deepEqual(privateList.sharedProjectKnowledge, { total: 6, readWith: { action: "list", scope: "project" } });
  const found = (await executeTool("memory", { action: "list", scope: "project", query: omitted.title.toUpperCase() }, context)).result;
  assert.deepEqual(found.projectNotes, [omitted]); assert.equal(found.total, 6); assert.equal(found.matched, 1); assert.equal(found.readOnly, true);
  assert.equal(found.notes, undefined);
  const fromMia = (await executeTool("memory", { action: "list", scope: "project" }, { ...context, bot: getBot("coder") })).result;
  assert.deepEqual(new Set(fromMia.projectNotes.map(note => note.id)), new Set(shared.map(note => note.id)));
  assert.equal(fromMia.total, 6); assert.equal(fromMia.matched, 6);
  assert.ok(!JSON.stringify(fromMia).includes("Private")); assert.ok(!JSON.stringify(fromMia).includes(foreign.id));
  const elsewhere = (await executeTool("memory", { action: "list", scope: "project" }, { ...context, workspace: other })).result;
  assert.deepEqual(elsewhere.projectNotes, [foreign]); assert.equal(elsewhere.total, 1);
});

test("shared lookup distinguishes an empty workspace from a query with no matches", async () => {
  const root = setup(), t = task(root), context = { workspace: root, conversationId: t.conversation.id };
  const emptyPrivate = (await executeTool("memory", { action: "list" }, context)).result;
  assert.deepEqual(emptyPrivate.notes, []); assert.equal(emptyPrivate.sharedProjectKnowledge.total, 0);
  const emptyShared = (await executeTool("memory", { action: "list", scope: "project" }, context)).result;
  assert.deepEqual(emptyShared.projectNotes, []); assert.equal(emptyShared.total, 0); assert.equal(emptyShared.matched, 0);
  const note = save(root, "Brand", "Project name: Night Owl. Accent color: #48D6BC.");
  const noMatch = (await executeTool("memory", { action: "list", scope: "project", query: "unrelated" }, context)).result;
  assert.deepEqual(noMatch.projectNotes, []); assert.equal(noMatch.total, 1); assert.equal(noMatch.matched, 0);
  const found = (await executeTool("memory", { action: "list", scope: "project", query: "night owl" }, context)).result;
  assert.deepEqual(found.projectNotes, [note]);
});

test("project scope rejects all memory mutations and excludes protected shared sources", async () => {
  const root = setup(), t = task(root), context = { workspace: root, conversationId: t.conversation.id };
  const source = putAgentMemory({ scope: "workspace", key: "Private source", value: "Original private fact." }, root, { conversationId: t.conversation.id });
  const shared = shareProjectKnowledge(root, { botId: "spark", noteId: source.id, expectedUpdated: source.updated });
  await assert.rejects(executeTool("memory", { action: "remember", scope: "project", key: source.key, value: "Unwanted replacement", expected_updated: source.updated }, context), /read-only/);
  await assert.rejects(executeTool("memory", { action: "forget", scope: "project", id: source.id, expected_updated: source.updated }, context), /read-only/);
  assert.deepEqual(listProjectKnowledge(root), [shared]);
  assert.equal(db().prepare("SELECT value FROM agent_memories WHERE id=?").get(source.id).value, source.value);
  recordGoogleSource(t.conversation.id, "account-test", "gmail");
  const reader = task(root);
  const protectedList = (await executeTool("memory", { action: "list", scope: "project" }, { ...context, conversationId: reader.conversation.id })).result;
  assert.deepEqual(protectedList.projectNotes, []); assert.equal(protectedList.total, 0);
});

test("sharing requires the exact source bot, workspace and revision and never silently overwrites an existing copy", () => {
  const root = setup(), t = task(root, "coder"), source = putAgentMemory({ scope: "workspace", key: "Website palette", value: "Use teal accents." }, root,
    { conversationId: t.conversation.id, runId: t.run.id }, "coder");
  const input = { botId: "coder", noteId: source.id, expectedUpdated: source.updated };
  assert.throws(() => shareProjectKnowledge(root, { ...input, botId: "spark" }), /changed/);
  assert.throws(() => shareProjectKnowledge(root, { ...input, expectedUpdated: source.updated - 1 }), /changed/);
  assert.throws(() => shareProjectKnowledge(join(root, "elsewhere"), input), /Only workspace/);
  const copy = shareProjectKnowledge(root, input);
  assert.equal(copy.sourceBotId, "coder"); assert.equal(copy.sourceConversationId, t.conversation.id);
  assert.throws(() => shareProjectKnowledge(root, input), /already exists/);
  assert.throws(() => save(root, "  WEBSITE PALETTE  ", "Different value"), /already exists/);
  const next = putAgentMemory({ scope: "workspace", key: source.key, value: "Use gold accents.", expectedUpdated: source.updated }, root, undefined, "coder");
  assert.throws(() => shareProjectKnowledge(root, { ...input, expectedUpdated: next.updated }), /already exists/);
  assert.equal(listProjectKnowledge(root)[0].content, "Use teal accents.");
  forgetAgentMemory(next.id, root, next.updated, "coder");
  assert.deepEqual(listProjectKnowledge(root), []);
});

test("global notes and Google-protected sources cannot become shared project knowledge", () => {
  const root = setup(), t = task(root, "coder");
  const global = putAgentMemory({ scope: "global", key: "Personal preference", value: "Prefer concise answers." }, root, undefined, "coder");
  assert.throws(() => shareProjectKnowledge(root, { botId: "coder", noteId: global.id, expectedUpdated: global.updated }), /Only workspace/);
  const note = putAgentMemory({ scope: "workspace", key: "Source note", value: "Protected account content placeholder." }, root, { conversationId: t.conversation.id }, "coder");
  recordGoogleSource(t.conversation.id, "account-test", "gmail");
  assert.throws(() => shareProjectKnowledge(root, { botId: "coder", noteId: note.id, expectedUpdated: note.updated }), /Only workspace/);
  assert.deepEqual(listProjectKnowledge(root), []);
});

test("a source protected after sharing disappears from future context and cannot reappear after ordinary chat deletion", () => {
  const root = setup(), source = task(root, "coder"), target = task(root);
  const note = putAgentMemory({ scope: "workspace", key: "Public at share time", value: "Futureprotected unique text." }, root, { conversationId: source.conversation.id }, "coder");
  shareProjectKnowledge(root, { botId: "coder", noteId: note.id, expectedUpdated: note.updated });
  assert.match(conversationHead(target.conversation.id, root, "spark", 0).memory, /Futureprotected/);
  recordGoogleSource(source.conversation.id, "account-test", "gmail");
  assert.deepEqual(listProjectKnowledge(root), []);
  assert.ok(!memory(conversationHead(target.conversation.id, root, "spark")).includes("Futureprotected"));
  deleteConversation(source.conversation.id);
  assert.deepEqual(listProjectKnowledge(root), []);
  assert.equal(db().prepare("SELECT count(*) AS n FROM project_knowledge").get().n, 0);
});

test("normal chat deletion preserves public shares but explicit Forget follows original source provenance after personal-note edits", () => {
  const root = setup(), original = task(root, "coder"), later = task(root, "coder");
  const source = putAgentMemory({ scope: "workspace", key: "Saved method", value: "Originalproject text." }, root, { conversationId: original.conversation.id }, "coder");
  const shared = shareProjectKnowledge(root, { botId: "coder", noteId: source.id, expectedUpdated: source.updated });
  saveProjectKnowledge(root, { id: shared.id, expectedRevision: 1, title: shared.title, content: "Editedoriginalproject text." });
  putAgentMemory({ scope: "workspace", key: source.key, value: "Later personal method.", expectedUpdated: source.updated }, root, { conversationId: later.conversation.id }, "coder");
  deleteConversation(original.conversation.id, { forgetMemories: true });
  assert.deepEqual(listProjectKnowledge(root), []);
  const kept = shareProjectKnowledge(root, { botId: "coder", noteId: source.id, expectedUpdated: db().prepare("SELECT updated FROM agent_memories WHERE id=?").get(source.id).updated });
  deleteConversation(later.conversation.id);
  assert.equal(listProjectKnowledge(root)[0].id, kept.id); assert.equal(listProjectKnowledge(root)[0].sourceConversationId, null);
});

test("project note validation rejects secrets, bidi text, invalid revisions and a full scope", () => {
  const root = setup(); process.env.PROJECT_KNOWLEDGE_TEST_API_KEY = "known-only-test-key-123456";
  for (const content of ["known-only-test-key-123456", "password=not-a-real-password", "access_token=not-real-token", "hidden\u202etext", "x".repeat(801), " "]) {
    assert.throws(() => save(root, "Rejected", content), /plain text|credentials/);
  }
  assert.throws(() => saveProjectKnowledge(root, { title: "No identity", content: "Cannot update without ID", expectedRevision: 1 }), /new project note/);
  assert.throws(() => saveProjectKnowledge(root, { id: "not-real", title: "No revision", content: "No stale overwrite" }), /current note/);
  for (let i = 0; i < 100; i++) save(root, "Note " + i, "Ordinary project fact.");
  assert.throws(() => save(root, "Note overflow", "Ordinary project fact."), /full/);
  assert.equal(listProjectKnowledge(root).length, 100);
});

test("project API returns revision conflicts and protects mutation origin and every authenticated read", async () => {
  const root = setup();
  const blocked = await POST(request({ action: "save", workspace: root, title: "Title", content: "Value" }, { origin: "https://unrelated.example" }));
  assert.equal(blocked.status, 403); assert.deepEqual(listProjectKnowledge(root), []);
  const created = await POST(request({ action: "save", workspace: root, title: "Shared API note", content: "Persisted via HTTP handler." }));
  assert.equal(created.status, 200); const { note } = await created.json();
  const updated = await POST(request({ action: "save", workspace: root, id: note.id, expectedRevision: 1, title: note.title, content: "New content" }));
  assert.equal(updated.status, 200);
  const stale = await POST(request({ action: "delete", workspace: root, id: note.id, expectedRevision: 1 }));
  assert.equal(stale.status, 409); assert.equal((await stale.json()).code, "conflict");
  const listed = await GET(new Request("http://localhost/api/project-knowledge?workspace=" + encodeURIComponent(root)));
  assert.equal(listed.headers.get("cache-control"), "no-store"); assert.equal((await listed.json()).notes[0].revision, 2);
  const session = { origin: "http://127.0.0.1:3219", token: "a".repeat(64) };
  const guarded = (method, extra = {}) => new Request(session.origin + "/api/project-knowledge", { method, headers: { host: "127.0.0.1:3219", [SESSION_HEADER]: session.token,
    ...(method === "POST" ? { "content-type": "application/json" } : {}), ...extra } });
  for (const method of ["GET", "POST"]) {
    assert.equal(checkHttpRequest(guarded(method), { session, development: false }), null);
    assert.equal(checkHttpRequest(guarded(method, { [SESSION_HEADER]: "" }), { session, development: false }).status, 401);
    assert.equal(checkHttpRequest(guarded(method, { origin: "https://unrelated.example" }), { session, development: false }).status, 403);
  }
  assert.equal(checkHttpRequest(guarded("DELETE"), { session, development: false }).status, 405);
  process.env.SPARK_PORTABLE_FIXER = "1";
  assert.equal(checkHttpRequest(guarded("GET"), { session, development: false }).status, 404);
});

test("named projects isolate snapshots, journals, changed notes and tool lookups within one workspace", async () => {
  const root = setup();
  const old = task(root, "spark", "Save project Aspen release code OAK-741.");
  const source = { conversationId: old.conversation.id, runId: old.run.id };
  const secret = putAgentMemory({ scope: "workspace", key: "release code", value: "OAK-741" }, root, source);
  recordAgentJournal(old.run.id);
  const own = putAgentMemory({ scope: "workspace", key: "project_aspen2_code", value: "ELM-123" }, root);
  putAgentMemory({ scope: "global", key: "style", value: "Use short sentences" }, root);
  save(root, "Project Aspen", "Approved violet");
  save(root, "Project Aspen2", "Approved yellow");
  const conversation = createConversation("Project change", "spark");
  const entry = beginRun(conversation.id, root, "test", "test", undefined, { botId: "spark" });
  const t = { conversation, run: entry.run };
  addMessage(conversation.id, "user", "Recall the release code for project Aspen2.", { runId: t.run.id });
  const context = { workspace: root, conversationId: t.conversation.id, runId: t.run.id, bot: getBot("spark") };
  const head = () => conversationHead(t.conversation.id, root, "spark", MAX_MEMORY_CHANGE_CHARS, t.run.id);
  const snapshot = head();
  assert.match(snapshot.memory, /ELM-123/);
  assert.match(snapshot.memory, /Use short sentences/);
  assert.match(memory(snapshot), /Approved yellow/);
  assert.doesNotMatch(memory(snapshot), /OAK-741|Approved violet/);
  const later = putAgentMemory({ scope: "workspace", key: "learned:project_aspen_color", value: "violet" }, root);
  const after = head();
  assert.equal(after.memory, snapshot.memory);
  assert.doesNotMatch(after.changes, /violet/);
  const listed = (await executeTool("memory", { action: "list" }, context)).result;
  assert.ok(listed.notes.some(note => note.id === own.id));
  assert.ok(!listed.notes.some(note => note.id === secret.id || note.id === later.id));
  const shared = (await executeTool("memory", { action: "list", scope: "project" }, context)).result;
  assert.deepEqual(shared.projectNotes.map(note => note.content), ["Approved yellow"]);
  for (const args of [{ query: "OAK", scope: "all" }, { message_id: secret.source_message_id, offset: 25 }]) {
    const found = (await executeTool("session_search", args, context)).result;
    assert.deepEqual(found.matches, []);
  }
  await assert.rejects(executeTool("memory", {
    action: "remember", scope: "workspace", key: secret.key, value: "Replacement", expected_updated: secret.updated,
  }, context), /requested project/);
  await assert.rejects(executeTool("memory", {
    action: "forget", id: secret.id, expected_updated: secret.updated,
  }, context), /requested project/);
  assert.equal(listAgentMemories(root).length, 4);
  assert.equal(listAgentMemories(root).find(note => note.id === secret.id)?.value, "OAK-741");
  finishRun(t.run.id, "completed"); entry.dispose();
  const next = beginRun(t.conversation.id, root, "test", "test", undefined, { botId: "spark" });
  addMessage(t.conversation.id, "user", "What is the code for project Birch?", { runId: next.run.id });
  finishRun(next.run.id, "completed"); next.dispose();
  const changed = conversationHead(t.conversation.id, root, "spark", MAX_MEMORY_CHANGE_CHARS, next.run.id);
  assert.doesNotMatch(memory(changed), /OAK-741|ELM-123|violet|yellow/);
  assert.match(changed.memory, /Use short sentences/);
});

test("project comparisons admit only named subjects and never split mixed records", () => {
  const root = setup();
  const add = (key, value) => putAgentMemory({ scope: "workspace", key, value }, root);
  add("project_atlas_id", "AAA-111");
  add("project_vega_id", "BBB-222");
  add("project_pine_id", "CCC-333");
  add("learned:format", "For project fields like codes use the usual format. EEE-555");
  add("combined", "Project Atlas and project Pine use DDD-444");
  const source = task(root, "spark", "Remember the unit for project Atlas.");
  putAgentMemory({ scope: "workspace", key: "preferred unit", value: "Litres" }, root,
    { conversationId: source.conversation.id, runId: source.run.id });
  const combined = task(root, "spark", "Recall the fields for the Atlas and Vega projects.");
  const result = memory(conversationHead(combined.conversation.id, root, "spark"));
  const { notes } = JSON.parse(result.split("\n").find(line => line.startsWith('{"notes":')));
  assert.deepEqual(notes.find(note => note.key === "preferred unit").projects, ["atlas"]);
  assert.deepEqual(notes.find(note => note.key === "project_vega_id").projects, ["vega"]);
  assert.match(result, /AAA-111/);
  assert.match(result, /BBB-222/);
  assert.doesNotMatch(result, /CCC-333|DDD-444|EEE-555/);
});

test("quoted project names and single-letter projects have separate recall", () => {
  const root = setup();
  for (const [key, value] of [["Project A", "Almond"], ["Project B", "Basil"], ['Project "Red Hill"', "Hilltop"], ['Project "Red Lake"', "Lakeside"]]) {
    putAgentMemory({ scope: "workspace", key, value }, root);
  }
  const t = task(root, "spark", 'Show a preference for project "Red Lake" and project B.');
  const result = memory(conversationHead(t.conversation.id, root, "spark"));
  assert.match(result, /Basil/);
  assert.match(result, /Lakeside/);
  assert.doesNotMatch(result, /Almond|Hilltop/);
});
