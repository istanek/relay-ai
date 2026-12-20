import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, createConversation, db, listConversations } from "../lib/storage/db.ts";
import { backupDatabase, backupFolder, listBackups, restoreDatabase } from "../lib/storage/dbBackup.ts";
import { tempWorkspace } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  // A file on disk, not :memory:, because replacing the file is the whole subject.
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "spark-chat.db"), AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  return temp.path;
}

test("a backup goes back: the conversations return and the replaced database is kept", () => {
  // 1.3.0 shipped the saving side and nothing that could use it. Seven good copies could sit beside a
  // database the app refused to open, with nothing in the interface mentioning them.
  const root = setup();
  createConversation("Before the backup");
  assert.equal(backupDatabase({ force: true }).status, "saved");
  const copy = listBackups()[0];
  assert.ok(copy, "a copy was taken");

  createConversation("After the backup");
  assert.equal(listConversations().length, 2);

  const restored = restoreDatabase(copy.name);
  assert.equal(restored.status, "restored");
  assert.ok(existsSync(restored.replaced), "the database it replaced is kept, so the wrong day is undoable");

  // The next open reads the restored file: the chat made after the copy is not in it.
  assert.deepEqual(listConversations().map(chat => chat.title), ["Before the backup"]);
  assert.equal(listBackups().length, 1, "restoring does not consume the copy");
  assert.ok(readdirSync(root).some(name => name.startsWith("spark-chat.db.replaced-")));
});

test("a restore refuses anything that is not one of the listed copies", () => {
  setup();
  createConversation("Only chat");
  for (const name of ["", "../../etc/passwd", "spark-chat.db", "spark-chat-2026-13-99.db", "spark-chat-2026-01-01.db.partial"]) {
    assert.equal(restoreDatabase(name).status, "failed", name);
  }
  // A well-formed name that is simply not there says so rather than emptying the database.
  const missing = restoreDatabase("spark-chat-2020-01-01.db");
  assert.equal(missing.status, "failed");
  assert.match(missing.reason, /no longer there/);
  assert.deepEqual(listConversations().map(chat => chat.title), ["Only chat"]);
});

test("the write-ahead log of the replaced database does not survive the restore", () => {
  // Left behind, SQLite would read it against the restored pages: the newer writes would come back.
  const root = setup();
  createConversation("Before");
  assert.equal(backupDatabase({ force: true }).status, "saved");
  createConversation("After");
  db().exec("PRAGMA wal_checkpoint(PASSIVE)");
  assert.equal(restoreDatabase(listBackups()[0].name).status, "restored");
  const live = join(root, "spark-chat.db");
  for (const suffix of ["-wal", "-shm"]) {
    const stale = existsSync(live + suffix) ? readFileSync(live + suffix).length : 0;
    assert.ok(stale === 0 || listConversations().length === 1, `${suffix} cannot bring the newer writes back`);
  }
  assert.deepEqual(listConversations().map(chat => chat.title), ["Before"]);
});

test("a database that cannot be opened says how many backups are beside it", () => {
  const root = setup();
  createConversation("Real");
  assert.equal(backupDatabase({ force: true }).status, "saved");
  closeDb();
  // Not a database at all: the open has to fail, and the message is the only thing the user will see.
  writeFileSync(join(root, "spark-chat.db"), "this is not a database");
  assert.throws(() => db(), error => {
    assert.match(error.message, /conversation database could not be opened/);
    assert.match(error.message, /1 backup is available, the newest from \d{4}-\d{2}-\d{2}/);
    // The recovery section owns Restore now. Diagnostics only reports status.
    assert.match(error.message, /Settings > Backup & restore/);
    return true;
  });
});

test("with no backup folder the failure says that too, instead of pointing at a restore that is not there", () => {
  const root = setup();
  createConversation("Real");
  closeDb();
  assert.equal(listBackups().length, 0);
  writeFileSync(join(root, "spark-chat.db"), "this is not a database");
  assert.throws(() => db(), error => {
    assert.match(error.message, /No backup was found beside it in/);
    assert.ok(error.message.includes(backupFolder()));
    return true;
  });
});
