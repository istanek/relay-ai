import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { addMessage, addObservation, closeDb, createConversation, db, getRun, insertRun } from "../lib/storage/db.ts";
import { buildRunExport, RUN_EXPORT_LIMITS } from "../lib/storage/runExport.ts";
import { GET } from "../app/api/runs/[id]/receipt/route.ts";

const originalKey = process.env.EXPORT_TEST_SECRET;
afterEach(() => { closeDb(); if (originalKey === undefined) delete process.env.EXPORT_TEST_SECRET; else process.env.EXPORT_TEST_SECRET = originalKey; });
function run(id, name = "Spark", conversationId = createConversation(id).id) {
  insertRun({ id, conversation_id: conversationId, status: "completed", workspace: process.cwd(), endpoint: "test", model: "recorded-model", started: 1 });
  const receipt = { status: "completed", objective: "Verify a page", changes: [], failures: [], verification: { passed: true, results: [] } };
  db().prepare("UPDATE runs SET receipt=?,bot_snapshot=? WHERE id=?").run(JSON.stringify(receipt), JSON.stringify({ id: name.toLowerCase(), name, instructions: "PRIVATE INSTRUCTIONS", avatarImage: "PRIVATE AVATAR" }), id);
  return getRun(id);
}
function message(owner, role, content, extra = {}) {
  return addMessage(owner.conversation_id, role, typeof content === "string" ? content : JSON.stringify(content), { runId: owner.id, ...extra });
}

test("diagnostic download preserves saved receipt and includes actual timeline, final answer, direct workers and memory", async () => {
  const parent = run("parent"), worker = run("worker", "Mia"), earlier = run("older", "Mia");
  const other = run("other-attempt", "Spark", parent.conversation_id);
  db().exec("CREATE TABLE coding_workers(run_id TEXT,parent_run_id TEXT,ordinal INTEGER)");
  db().prepare("INSERT INTO coding_workers VALUES (?,?,?)").run(worker.id, parent.id, 2);
  db().prepare("INSERT INTO coding_workers VALUES (?,?,?)").run(earlier.id, other.id, 1);
  message(parent, "user", "Build and verify the page.");
  const call = message(parent, "assistant", "", { toolCalls: JSON.stringify([{ id: "browser-click", function: { name: "browser", arguments: '{"action":"click","ref":"e2"}' } }]) });
  const clicked = message(parent, "tool", { summary: "Clicked", changed: "2", browserSession: { id: "parent-session" } }, { name: "browser", toolCallId: "browser-click" });
  const answer = message(parent, "assistant", "[Preview](relay-test.html). I checked the counter after reload.", { reasoning: "PRIVATE REASONING" });
  message(parent, "assistant", "", { toolCalls: '[{"id":"learn","function":{"name":"learn_run","arguments":"{}"}}]' });
  message(worker, "assistant", "Mia built the page.");
  message(earlier, "assistant", "UNRELATED OLD WORKER");
  message(other, "assistant", "UNRELATED OTHER ATTEMPT");
  db().prepare("INSERT INTO agent_memory_activity(run_id,bot_id,recall,learning,writes) VALUES(?,?,?,?,?)")
    .run(worker.id, "mia", '{"supplied":[{"id":"project:1:2","kind":"project"}]}', '{"status":"saved","saved":1}', '[{"id":"note-1","value":"Test changed values across reload","operation":"saved"}]');
  db().prepare("INSERT INTO agent_memory_activity(run_id,bot_id,learning) VALUES(?,?,?)").run(parent.id, "spark", '{"status":"pending"}');
  const before = db().prepare("SELECT count(*) AS n FROM messages").get().n;
  const response = await GET(new Request("http://localhost/api/runs/parent/receipt"), { params: Promise.resolve({ id: parent.id }) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.equal(result.export.version, 2);
  assert.equal(result.export.truncated, false);
  assert.equal(result.receipt.objective, "Verify a page");
  assert.equal(result.run.bot.name, "Spark");
  assert.equal(result.diagnostics.finalAnswer.id, answer.id);
  assert.match(result.diagnostics.finalAnswer.content, /Preview/);
  const timeline = result.diagnostics.timeline.messages;
  assert.deepEqual(timeline.find(row => row.id === call.id).toolCalls[0].arguments, { action: "click", ref: "e2" });
  assert.equal(timeline.find(row => row.id === clicked.id).result.changed, "2");
  assert.equal(result.diagnostics.workers.length, 1);
  assert.equal(result.diagnostics.workers[0].run.bot.name, "Mia");
  assert.equal(result.diagnostics.workers[0].memory[0].writes[0].value, "Test changed values across reload");
  assert.equal(result.diagnostics.memory[0].learning.status, "pending", "Export never runs or invents learning");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE REASONING|PRIVATE AVATAR|PRIVATE INSTRUCTIONS|UNRELATED/);
  assert.equal(db().prepare("SELECT count(*) AS n FROM messages").get().n, before);
});

test("observation originals retain browser evidence but never resolve a handle belonging to another chat", () => {
  const parent = run("observations"), other = run("private-other");
  const observation = { summary: "Reloaded", browserSession: { id: "same-session" }, page: "cart 2, light mode", errors: [] };
  addObservation({ handle: "obs_browser", conversation_id: parent.conversation_id, tool: "browser", content: JSON.stringify(observation), bytes: 100, first_request: 1 });
  addObservation({ handle: "obs_foreign", conversation_id: other.conversation_id, tool: "browser", content: "DO NOT EXPORT FOREIGN BODY", bytes: 30, first_request: 1 });
  message(parent, "tool", "@@obs:obs_browser@@\nold excerpt", { name: "browser" });
  message(parent, "tool", "@@obs:obs_foreign@@\nstored own text", { name: "browser" });
  const result = buildRunExport(parent), [resolved, foreign] = result.diagnostics.timeline.messages;
  assert.equal(resolved.observation.resolved, true);
  assert.equal(resolved.result.page, observation.page);
  assert.equal(foreign.observation.resolved, false);
  assert.equal(foreign.result, "stored own text");
  assert.equal(result.export.truncated, true);
  assert.doesNotMatch(JSON.stringify(result), /DO NOT EXPORT FOREIGN BODY/);
});

test("export masks credentials before truncation and omits nested media and reasoning", () => {
  const parent = run("redaction");
  const secret = process.env.EXPORT_TEST_SECRET = "test-private-export-token-123456789";
  message(parent, "assistant", "Here is evidence " + secret);
  message(parent, "tool", { authorization: "Bearer UNKNOWN_CREDENTIAL", imageData: "PIXELS_PRIVATE", page: "x".repeat(RUN_EXPORT_LIMITS.fieldCharacters - 8) + secret,
    content: [{ type: "image", data: "NESTED_PIXELS_PRIVATE" }], reasoning: "NESTED_REASONING_PRIVATE", screenshot: "data:image/png;base64,QUJDREVGR0g=" }, { name: "browser" });
  message(parent, "tool", { path: "settings/config.env", content: "UNREGISTERED_CONFIG_CREDENTIAL=private" }, { name: "read_file" });
  const result = buildRunExport(parent), text = JSON.stringify(result);
  assert.doesNotMatch(text, /UNKNOWN_CREDENTIAL|PIXELS_PRIVATE|NESTED_REASONING_PRIVATE|QUJDREVGR0g=|test-private|UNREGISTERED_CONFIG_CREDENTIAL/);
  assert.match(text, /redacted/);
  assert.equal(result.export.truncated, true);
  assert.ok(result.export.omissions.some(row => row.reason === "text excerpt"));
});

test("long runs retain final answer and explicitly bound fields, messages and total download", () => {
  const parent = run("long");
  message(parent, "tool", "x".repeat(RUN_EXPORT_LIMITS.rawFieldBytes + 1), { name: "read_file" });
  for (let i = 0; i < RUN_EXPORT_LIMITS.messagesPerRun + 1; i++) message(parent, "tool", { page: `${i} ` + "y".repeat(40000) }, { name: "browser" });
  const answer = message(parent, "assistant", "Final result after the bounded timeline.");
  const result = buildRunExport(parent);
  assert.equal(result.diagnostics.finalAnswer.id, answer.id);
  assert.ok(result.diagnostics.timeline.included < result.diagnostics.timeline.total);
  assert.equal(result.export.truncated, true);
  assert.ok(result.export.omissions.some(row => row.reason === "stored field too large"));
  assert.ok(result.export.omissions.some(row => row.reason === "message limit"));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < RUN_EXPORT_LIMITS.payloadBytes);
});

test("each export snapshots current keys and masks their literal and JSON-escaped forms", () => {
  const parent = run("rotated-export-key");
  process.env.EXPORT_TEST_SECRET = 'original-test-secret-12345';
  message(parent, "assistant", process.env.EXPORT_TEST_SECRET);
  assert.doesNotMatch(JSON.stringify(buildRunExport(parent)), /original-test-secret-12345/);
  const changed = process.env.EXPORT_TEST_SECRET = 'new-test-"quoted"-key\\12345';
  const row = message(parent, "assistant", `Literal: ${changed}; encoded: ${JSON.stringify(changed).slice(1, -1)}`);
  const exported = buildRunExport(parent);
  const content = exported.diagnostics.timeline.messages.find(item => item.id === row.id).content;
  assert.equal(content, 'Literal: [redacted]; encoded: [redacted]');
});
