import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun, getAgentState, saveVerification } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { releaseWorkspaceWriter, runToolOperation } from "../lib/tools/toolOperations.ts";
import { FileChangeConflict, getFileChange, listFileChanges, undoFileChange } from "../lib/tools/fileChanges.ts";
import { GET, POST } from "../app/api/file-changes/route.ts";
import { PATCH } from "../app/api/workspace/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, entries = [], directories = [];
afterEach(() => {
  for (const entry of entries.splice(0).reverse()) { finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); }
  closeDb();
  for (const directory of directories.splice(0)) directory.cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const hash = value => createHash("sha256").update(value).digest("hex");
function fixture() {
  const temp = tempWorkspace(); directories.push(temp);
  useProvider("http://127.0.0.1:1/v1");
  const root = join(temp.path, "workspace"); mkdirSync(root);
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "profile.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: root });
  const conversation = createConversation("File review");
  const entry = beginRun(conversation.id, root, "test", "test"); entries.push(entry);
  const context = { conversationId: conversation.id, runId: entry.run.id, workspace: root };
  return { root, temp, entry, conversation, context,
    finish() { finishRun(entry.run.id, "completed"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); },
    async write(path, content) { return (await executeTool("write_file", { path, content }, context)).result; } };
}
const request = body => new Request("http://localhost/api/file-changes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("exact originals and saved text survive compaction and restart; receipt links to the recorded change", async () => {
  const f = fixture(), path = "code.ts", original = "\uFEFF// Žluťoučký\r\nconst value = 1;\r\n";
  writeFileSync(join(f.root, path), original);
  const result = (await executeTool("edit_file", { path, old_text: "value = 1", new_text: "value = 2" }, f.context)).result;
  assert.ok(result.changeId); assert.equal("before" in result, false, "tool results never duplicate originals");
  const message = addMessage(f.conversation.id, "tool", JSON.stringify(result), { runId: f.entry.run.id, name: "edit_file", state: "done" });
  assert.equal(buildReceipt(f.entry.run.id).changes[0].changeId, result.changeId);
  db().prepare("UPDATE messages SET content='compacted tool result' WHERE id=?").run(message.id);
  f.finish(); closeDb();
  const change = getFileChange(result.changeId);
  assert.equal(change.before.content, original); assert.equal(change.after.content, original.replace("value = 1", "value = 2"));
  assert.equal(change.before.sha256, hash(Buffer.from(original))); assert.equal(change.canUndo, true);
  const restored = undoFileChange(change.id, change.after.sha256);
  assert.equal(readFileSync(join(f.root, path), "utf8"), original);
  assert.equal(restored.canUndo, false); assert.ok(restored.undoneAt);
  assert.equal(restored.after.content, change.after.content, "Undo never rewrites historical snapshots");
});

test("creation Undo removes only the unchanged file, retains its directory, and cannot run twice", async () => {
  const f = fixture(), result = await f.write("nested/new.txt", "created"); f.finish();
  const change = getFileChange(result.changeId);
  assert.equal(change.kind, "created"); assert.equal(change.before.exists, false); assert.equal(change.before.content, null);
  const body = { action: "undo", id: change.id, expectedAfterHash: change.after.sha256 };
  assert.equal((await POST(request(body))).status, 200);
  assert.equal(existsSync(join(f.root, "nested/new.txt")), false); assert.equal(existsSync(join(f.root, "nested")), true);
  assert.equal((await POST(request(body))).status, 409);
});

test("later user edits and deleted files block Undo without changing either the disk or recorded originals", async () => {
  const f = fixture(); writeFileSync(join(f.root, "a.txt"), "original");
  const result = await f.write("a.txt", "agent"); f.finish();
  writeFileSync(join(f.root, "a.txt"), "user edit");
  const change = getFileChange(result.changeId);
  assert.equal(change.canUndo, false); assert.match(change.undoReason, /later edits/);
  assert.throws(() => undoFileChange(change.id, change.after.sha256), FileChangeConflict);
  assert.equal(readFileSync(join(f.root, "a.txt"), "utf8"), "user edit");
  assert.equal(getFileChange(change.id).before.content, "original");
  renameSync(join(f.root, "a.txt"), join(f.root, "user-moved.txt"));
  assert.throws(() => undoFileChange(change.id, change.after.sha256), /later edits/);
  assert.equal(existsSync(join(f.root, "a.txt")), false);
});

test("sequential changes restore in reverse order, including an originally empty file", async () => {
  const f = fixture(); writeFileSync(join(f.root, "a.txt"), "");
  const first = await f.write("a.txt", "first"), second = await f.write("a.txt", "second"); f.finish();
  assert.equal(getFileChange(first.changeId).canUndo, false);
  undoFileChange(second.changeId, second.sha256);
  assert.equal(getFileChange(first.changeId).canUndo, true);
  undoFileChange(first.changeId, first.sha256);
  assert.equal(readFileSync(join(f.root, "a.txt"), "utf8"), "");
});

test("later POSIX permission changes block Undo without reverting the user's access restrictions", { skip: process.platform === "win32" }, async () => {
  const f = fixture(), path = join(f.root, "private.txt");
  writeFileSync(path, "original"); chmodSync(path, 0o644);
  const result = await f.write("private.txt", "agent"); f.finish();
  const before = getFileChange(result.changeId);
  const protectedMode = before.after.mode === 0o600 ? 0o400 : 0o600;
  chmodSync(path, protectedMode);
  const changed = getFileChange(result.changeId);
  assert.equal(changed.canUndo, false); assert.match(changed.undoReason, /permissions/);
  assert.throws(() => undoFileChange(result.changeId, result.sha256), FileChangeConflict);
  assert.equal(readFileSync(path, "utf8"), "agent");
  assert.equal(statSync(path).mode & 0o777, protectedMode);
  assert.equal(getFileChange(result.changeId).undoneAt, null);
});

test("pinned workspace wins over current settings and active overlapping runs refuse restoration", async () => {
  const f = fixture(), result = await f.write("a.txt", "agent");
  assert.equal(getFileChange(result.changeId).canUndo, false); f.finish();
  const nested = join(f.root, "nested"); mkdirSync(nested);
  const other = beginRun(createConversation("Other writer").id, nested, "test", "test"); entries.push(other);
  assert.throws(() => undoFileChange(result.changeId, result.sha256), /still working/);
  finishRun(other.run.id, "completed"); other.dispose();
  process.env.AGENT_WORKSPACE = join(f.temp.path, "new-workspace");
  undoFileChange(result.changeId, result.sha256);
  assert.equal(existsSync(join(f.root, "a.txt")), false);
  assert.equal(existsSync(process.env.AGENT_WORKSPACE), false, "Undo never creates or uses the new default folder");
});

test("an uncertain terminal operation still excludes Undo until explicitly reviewed", async () => {
  const f = fixture(), result = await f.write("a.txt", "agent");
  await assert.rejects(runToolOperation("run_command", { command: "uncertain" }, f.entry.run.id, f.root, async () => { throw new Error("unconfirmed"); }), /unconfirmed/);
  f.finish();
  assert.throws(() => undoFileChange(result.changeId, result.sha256), /unconfirmed outcome/);
  assert.equal(readFileSync(join(f.root, "a.txt"), "utf8"), "agent");
  const save = await PATCH(new Request("http://localhost/api/workspace", { method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ file: "a.txt", root: f.root, runId: f.entry.run.id, expectedHash: result.sha256, content: "manual edit" }) }));
  assert.equal(save.status, 409, "manual Save respects the same uncertain writer reservation");
  assert.equal(readFileSync(join(f.root, "a.txt"), "utf8"), "agent");
});

test("damaged original snapshots are never written back", async () => {
  const f = fixture(); writeFileSync(join(f.root, "a.txt"), "original");
  const result = await f.write("a.txt", "agent"); f.finish();
  db().prepare("UPDATE file_changes SET before_content='corrupted original' WHERE id=?").run(result.changeId);
  assert.throws(() => undoFileChange(result.changeId, result.sha256), /snapshot is damaged/);
  assert.equal(readFileSync(join(f.root, "a.txt"), "utf8"), "agent");
});

test("storage capacity is reserved for unfinished writes and never pretends clipped originals are reversible", async () => {
  const f = fixture(), first = await f.write("a.txt", "first");
  // Simulate in-flight reservations without allocating hundreds of MiB in a test profile.
  const insert = db().prepare(`INSERT INTO file_changes(id,conversation_id,run_id,path,created,metadata,state)
    SELECT ?,conversation_id,run_id,path,created,metadata,'pending' FROM file_changes WHERE id=?`);
  for (let index = 0; index < 128; index++) insert.run(`pending-${index}`, first.changeId);
  const result = await f.write("a.txt", "next"), change = getFileChange(result.changeId);
  assert.equal(change.available, false); assert.match(change.unavailableReason, /storage limit/);
  assert.equal(change.before.content, null); assert.equal(change.after.content, null); assert.equal(change.canUndo, false);
  assert.equal(readFileSync(join(f.root, "a.txt"), "utf8"), "next", "capacity limits Undo, not the authorized file write");
});

test("binary, invalid UTF-8, and oversized originals are explicitly unavailable for text Undo", async () => {
  const f = fixture();
  for (const [path, bytes] of [["binary.txt", Buffer.from([0, 1, 2])], ["invalid.txt", Buffer.from([0xff, 0xfe])], ["large.txt", Buffer.alloc(2 * 1024 * 1024 + 1, 65)]]) {
    writeFileSync(join(f.root, path), bytes);
    const result = await f.write(path, "new text"), change = getFileChange(result.changeId);
    assert.equal(change.available, false); assert.equal(change.before.content, null); assert.ok(change.unavailableReason);
    assert.equal(change.canUndo, false); assert.throws(() => undoFileChange(change.id, result.sha256), FileChangeConflict);
  }
});

test("a failed edit is not presented as an applied reversible change", async () => {
  const f = fixture(); writeFileSync(join(f.root, "a.txt"), "unchanged");
  await assert.rejects(executeTool("edit_file", { path: "a.txt", old_text: "absent", new_text: "replacement" }, f.context), /not found/);
  const [change] = listFileChanges(f.entry.run.id).changes;
  assert.equal(change.state, "failed"); assert.equal(change.available, false); assert.equal(getFileChange(change.id).canUndo, false);
  assert.equal(readFileSync(join(f.root, "a.txt"), "utf8"), "unchanged");
});

test("path traversal and a replaced junction cannot redirect Undo outside its pinned workspace", async () => {
  const f = fixture(), outside = join(f.temp.path, "outside"); mkdirSync(outside);
  writeFileSync(join(outside, "a.txt"), "agent");
  const result = await f.write("inside/a.txt", "agent"); f.finish();
  renameSync(join(f.root, "inside"), join(f.root, "original-inside"));
  symlinkSync(outside, join(f.root, "inside"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => undoFileChange(result.changeId, result.sha256), /outside|Linked paths/);
  assert.equal(readFileSync(join(outside, "a.txt"), "utf8"), "agent");
  const row = db().prepare("SELECT metadata FROM file_changes WHERE id=?").get(result.changeId), record = JSON.parse(row.metadata);
  record.path = "../outside/a.txt";
  db().prepare("UPDATE file_changes SET metadata=? WHERE id=?").run(JSON.stringify(record), result.changeId);
  assert.throws(() => undoFileChange(result.changeId, result.sha256), /outside/);
  assert.equal(readFileSync(join(outside, "a.txt"), "utf8"), "agent");
});

test("listing is bounded, omits full text, filters paths; API refuses foreign origin and mismatched after hash", async () => {
  const f = fixture(), first = await f.write("a.txt", "one"); await f.write("b.txt", "two"); f.finish();
  const listing = await (await GET(new Request(`http://localhost/api/file-changes?runId=${f.entry.run.id}&path=a.txt`))).json();
  assert.equal(listing.changes.length, 1); assert.equal(listing.changes[0].id, first.changeId);
  assert.equal("content" in listing.changes[0].before, false); assert.equal("content" in listing.changes[0].after, false);
  assert.match(listing.coverage, /shell/); assert.equal(listFileChanges(f.entry.run.id, undefined, 1).limited, true);
  const body = { action: "undo", id: first.changeId, expectedAfterHash: first.sha256 };
  assert.equal((await POST(new Request(request(body), { headers: { "content-type": "application/json", origin: "https://foreign.example" } }))).status, 403);
  assert.equal((await POST(request({ ...body, expectedAfterHash: hash("wrong") }))).status, 409);
  assert.equal((await GET(new Request("http://localhost/api/file-changes?id=missing"))).status, 404);
  assert.equal(readFileSync(join(f.root, "a.txt"), "utf8"), "one");
});

test("Undo invalidates previous verification, while deleting the chat deletes its retained source snapshots", async () => {
  const f = fixture(), result = await f.write("a.txt", "agent"); f.finish();
  saveVerification(f.conversation.id, { passed: true, checkedAt: Date.now(), results: [] });
  undoFileChange(result.changeId, result.sha256);
  assert.equal(getAgentState(f.conversation.id).verification, null);
  deleteConversation(f.conversation.id);
  assert.equal(getFileChange(result.changeId), null);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM file_changes").get().n, 0);
});
