import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { tempWorkspace, useProvider, fakeProvider } from "./helpers.mjs";
import { closeDb, createConversation, addMessage, finishRun, db, getSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { saveObsidianVault, exportObsidian, OBSIDIAN_FOLDERS } from "../lib/integrations/obsidian.ts";
import { POST } from "../app/api/obsidian/route.ts";
import { learnFromRun, setLearningEnabled } from "../lib/memory/learning.ts";
import { agentSnapshot, listAgentMemories, putAgentMemory, forgetAgentMemory } from "../lib/memory/agentMemory.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
const initial = { ...process.env }, cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb(); for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial); });
function setup() { const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1"); Object.assign(process.env, { AGENT_WORKSPACE: join(temp.path, "workspace"), SPARK_AGENT_HOME: join(temp.path, "agent") }); mkdirSync(process.env.AGENT_WORKSPACE); const vault = join(temp.path, "vault"); mkdirSync(vault); saveObsidianVault(vault); return { base: temp.path, vault, root: process.env.AGENT_WORKSPACE }; }
function completed(root) { const conv = createConversation("Project / notes"), entry = beginRun(conv.id, root, "test", "test"); addMessage(conv.id, "user", "Build project", { runId: entry.run.id }); addMessage(conv.id, "assistant", "The project is ready.", { runId: entry.run.id, reasoning: "PRIVATE REASONING" }); addMessage(conv.id, "tool", "RAW TOOL SECRET", { runId: entry.run.id }); finishRun(entry.run.id, "completed"); entry.dispose(); return { conv, run: entry.run }; }

test("Obsidian exports stable folder structure, readable source-chat links and preserved originals", () => {
  const { vault, root } = setup(), { conv, run } = completed(root); writeFileSync(join(root, "notes.md"), "# Notes\n\nUseful facts");
  // Everything goes under the bot that produced it, by display name, and leads with the date so a folder sorts itself.
  const result = exportObsidian({ kind: "file", file: "notes.md", root, runId: run.id }); assert.equal(result.files.length, 2);
  assert.match(result.path, /^Agents\/Spark\/Markdowns\/\d{4}-\d{2}-\d{2} notes\.md$/);
  const note = readFileSync(join(vault, result.path), "utf8"); assert.match(note, /Source chat/); assert.match(note, /\.\.\/Chats\//); assert.match(note, /# Notes/);
  const chat = readFileSync(join(vault, result.files.find(file => file.startsWith("Agents/Spark/Chats/"))), "utf8"); assert.match(chat, /Build project/); assert.ok(!chat.includes("PRIVATE REASONING")); assert.ok(!chat.includes("RAW TOOL SECRET"));
  // A second export of the same file on the same day is a second note, not a correction of the first.
  const second = exportObsidian({ kind: "file", file: "notes.md", root, runId: run.id }); assert.match(second.path, /notes \(2\)\.md$/); assert.equal(readFileSync(join(vault, result.path), "utf8"), note);
  // Only the folders an export actually used are created; the vault is not seeded with six empty ones.
  assert.ok(existsSync(join(vault, "Agents", "Spark", "Markdowns"))); assert.ok(!existsSync(join(vault, "Markdowns")));
  assert.ok(OBSIDIAN_FOLDERS.includes("Agents"));
  assert.ok(exportObsidian({ kind: "report", runId: run.id }).path.startsWith("Agents/Spark/Reports/")); assert.ok(exportObsidian({ kind: "chat", conversationId: conv.id }).path.startsWith("Agents/Spark/Chats/"));
});

test("Code review snapshots escape code fences; images are copied to linked Assets", () => {
  const { vault, root } = setup(); writeFileSync(join(root, "demo.js"), 'const text = "```";');
  // No chat and no run: there is no bot to file these under, so they land in the folder for exactly that.
  const result = exportObsidian({ kind: "file", file: "demo.js", root }); assert.ok(result.path.startsWith("Agents/Unassigned/Code reviews/")); assert.match(readFileSync(join(vault, result.path), "utf8"), /````js/);
  const png = Buffer.from("89504e470d0a1a0a", "hex"); writeFileSync(join(root, "image.png"), png); const image = exportObsidian({ kind: "file", file: "image.png", root });
  assert.deepEqual(readFileSync(join(vault, image.files.find(file => file.startsWith("Agents/Unassigned/Assets/")))), png); assert.match(readFileSync(join(vault, image.path), "utf8"), /!\[Exported image\]/);
});

test("Obsidian report preserves missing requirement evidence even when every executed check passed", () => {
  const { vault, root } = setup(), { run } = completed(root);
  const receipt = { objective: "Coffee checkout", changes: [], sources: [], verification: {
    passed: false, checksPassed: true, results: [{ check: { description: "Page exists" }, passed: true, detail: "File found" }],
    acceptanceCoverage: { version: 1, complete: false, requirements: [
      { acceptanceIndex: 0, requirement: "Checkout confirms an order", status: "unverified", checkIndexes: [], detail: "No coverage declared." },
    ], errors: ["Acceptance 0 has no check coverage."] },
  } };
  db().prepare("UPDATE runs SET receipt=? WHERE id=?").run(JSON.stringify(receipt), run.id);
  const note = readFileSync(join(vault, exportObsidian({ kind: "report", runId: run.id }).path), "utf8");
  assert.match(note, /Passed: Page exists/);
  assert.match(note, /0\/1 requirements have passing checks\. Requirement coverage is incomplete/);
  assert.match(note, /Unverified: Checkout confirms an order — No coverage declared\./, 'A receipt written before version 2 is read through the adapter');
  // A current receipt: requirements by id and state.
  receipt.verification.acceptanceCoverage = { complete: false, revisions: [], requirements: [
    { id: "r1", text: "Checkout confirms an order", kind: "behavior", state: "unverified", detail: "needs a check that runs it (browser, command or project test); add one with revise_checks" }] };
  db().prepare("UPDATE runs SET receipt=? WHERE id=?").run(JSON.stringify(receipt), run.id);
  const current = readFileSync(join(vault, exportObsidian({ kind: "report", runId: run.id }).path), "utf8");
  assert.match(current, /0\/1 requirements have passing checks\. Requirement coverage is incomplete/);
  assert.match(current, /Unverified: Checkout confirms an order — needs a check that runs it/);
});

test("Obsidian rejects traversal, changed roots, secret files, escaped destination junctions and CSRF", async () => {
  const { vault, root, base } = setup(); writeFileSync(join(root, "doc.md"), "# Test"); writeFileSync(join(root, ".env"), "private");
  assert.throws(() => exportObsidian({ kind: "file", file: "../outside.txt", root })); assert.throws(() => exportObsidian({ kind: "file", file: ".env", root })); assert.throws(() => exportObsidian({ kind: "file", file: "doc.md", root: base }));
  const outside = join(base, "outside"); mkdirSync(outside); mkdirSync(join(vault, "Agents", "Unassigned"), { recursive: true });
  symlinkSync(outside, join(vault, "Agents", "Unassigned", "Markdowns"), "junction"); assert.throws(() => exportObsidian({ kind: "file", file: "doc.md", root }), /outside/);
  const request = new Request("http://localhost/api/obsidian", { method: "POST", headers: { "content-type": "application/json", origin: "https://foreign.example" }, body: JSON.stringify({ action: "save", vault }) }); assert.equal((await POST(request)).status, 403);
});

test("Automatic learning keeps supported source-linked lessons, deduplicates and respects off switch", async () => {
  const { root } = setup(), { conv, run } = completed(root);
  const source = addMessage(conv.id, "tool", '{"stdout":"npm run verify passed","exitCode":0}', { name: "run_command", state: "done", runId: run.id });
  addMessage(conv.id, "tool", '{"path":"test.js","sha256":"abc"}', { name: "write_file", state: "done", runId: run.id });
  const mock = await fakeProvider(async (_body, response) => response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ lessons: [
    { topic: "verification", note: "The workspace verification script npm run verify passed in this run; use it as a candidate check for related changes.", sourceId: source.id, quote: "npm run verify passed" },
    { topic: "guess", note: "This unsupported invented lesson must not enter memory.", sourceId: "missing", quote: "not in evidence" }
  ] }) } }] }))); cleanups.push(() => mock.close()); process.env.LLM_TEST_URL = mock.url;
  setLearningEnabled(true); const endpoint = resolveEndpoint("test"); assert.equal((await learnFromRun(conv.id, run.id, root, endpoint, "test")).saved, 1);
  const notes = listAgentMemories(root); assert.equal(notes.length, 1); assert.equal(notes[0].source_conversation_id, conv.id); assert.match(notes[0].value, /Evidence message:/);
  assert.equal((await learnFromRun(conv.id, run.id, root, endpoint, "test")).saved, 0);
  setLearningEnabled(false); const calls = mock.requests.length; assert.equal((await learnFromRun(conv.id, run.id, root, endpoint, "test")).status, "disabled"); assert.equal(mock.requests.length, calls);
  forgetAgentMemory(notes[0].id, root, notes[0].updated); assert.equal(listAgentMemories(root).length, 0);
});

test("Task recall prefers relevant older notes; invalid learning output changes no memory", async () => {
  const { root } = setup(), { conv, run } = completed(root);
  putAgentMemory({ scope: "workspace", key: "audio", value: "Visualizer uses the Web Audio analyser." }, root);
  for (let i = 0; i < 24; i++) putAgentMemory({ scope: "workspace", key: `recent-${i}`, value: "Unrelated recent note." }, root);
  assert.match(agentSnapshot(root, "Build an audio visualizer").memory, /Web Audio analyser/);
  addMessage(conv.id, "tool", "first observed step", { name: "read_file", state: "done", runId: run.id }); addMessage(conv.id, "tool", "second observed step", { name: "write_file", state: "done", runId: run.id });
  const mock = await fakeProvider(async (_body, response) => response.end(JSON.stringify({ choices: [{ message: { content: "not JSON" } }] }))); cleanups.push(() => mock.close()); process.env.LLM_TEST_URL = mock.url; setLearningEnabled(true);
  const result = await learnFromRun(conv.id, run.id, root, resolveEndpoint("test"), "test"); assert.equal(result.status, "unavailable"); assert.equal(listAgentMemories(root).length, 25);
});
