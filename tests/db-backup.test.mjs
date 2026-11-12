import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempWorkspace } from "./helpers.mjs";
import { closeDb, createConversation, dbPath } from "../lib/storage/db.ts";
import { KEEP, backupDatabase, backupDatabaseIfDue, backupFolder, lastBackupAt, listBackups } from "../lib/storage/dbBackup.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function onDisk() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  process.env.SPARK_CHAT_DB = join(temp.path, "spark-chat.db");
  closeDb();
  return temp.path;
}

test("a copy of the conversations is taken, and it opens and holds them", () => {
  // Losing the chats is the one thing in this app that cannot be undone, and the file has been corrupted once.
  onDisk();
  createConversation("Something worth keeping");
  const result = backupDatabase();
  assert.equal(result.status, "saved");
  const copy = join(backupFolder(), result.file);
  assert.ok(existsSync(copy), "the copy is on disk");

  const reopened = new DatabaseSync(copy, { readOnly: true });
  const titles = reopened.prepare("SELECT title FROM conversations").all().map(row => row.title);
  reopened.close();
  assert.deepEqual(titles, ["Something worth keeping"], "a usable database, not a half-written file");
  assert.ok(lastBackupAt() > 0);
});

test("one copy a day, and only the newest week is kept", () => {
  onDisk();
  createConversation("A chat");
  assert.equal(backupDatabase().status, "saved");
  assert.equal(backupDatabase().status, "skipped", "a second copy on the same day is not taken");
  assert.equal(backupDatabase({ force: true }).status, "saved", "unless it is asked for");

  // Older copies, named as the app names them.
  for (const day of ["2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04", "2026-09-05", "2026-09-06", "2026-09-07", "2026-09-08"]) {
    writeFileSync(join(backupFolder(), `spark-chat-${day}.db`), "older");
  }
  const result = backupDatabase({ force: true });
  assert.equal(result.status, "saved");
  assert.equal(listBackups().length, KEEP, "a week back, no more");
  assert.ok(result.removed > 0);
  // Anything else in the folder is somebody else's and is left alone.
  writeFileSync(join(backupFolder(), "notes.txt"), "mine");
  backupDatabase({ force: true });
  assert.ok(readdirSync(backupFolder()).includes("notes.txt"));
});

test("due once a day, and never a reason for the app not to start", () => {
  onDisk();
  createConversation("A chat");
  assert.equal(backupDatabaseIfDue().status, "saved");
  assert.equal(backupDatabaseIfDue().status, "skipped", "not again within the day");
  assert.equal(backupDatabaseIfDue(Date.now() + 86_400_001).status, "saved", "and again a day later");

  // An in-memory database has nothing to copy and must not be treated as a failure.
  process.env.SPARK_CHAT_DB = ":memory:"; closeDb();
  assert.equal(backupDatabase().status, "skipped");
  assert.equal(dbPath(), ":memory:");
});
