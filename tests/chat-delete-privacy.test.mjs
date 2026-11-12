import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, dbPath, deleteConversation } from "../lib/storage/db.ts";
import { KEEP, backupDatabase, backupFolder } from "../lib/storage/dbBackup.ts";

/**
 * A chat deleted because it held a pasted key or personal data (2026-10-21): it used to stay readable in the
 * database file's free pages and the search index, and the dialog said it was gone while the daily backups kept it.
 */
const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

test("a deleted chat's words are gone from the database file, and only the dated backups still hold them", () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  process.env.SPARK_CHAT_DB = join(temp.path, "spark-chat.db");
  closeDb();
  const marker = "Qzvxpastedkeyfixture7731";
  const kept = createConversation("Kept chat");
  addMessage(kept.id, "user", "An ordinary question about the weather.");
  const doomed = createConversation(`Chat with ${marker}`);
  for (let index = 0; index < 20; index++) addMessage(doomed.id, "user", `Here is my key ${marker} number ${index} ${"padding ".repeat(40)}`);
  const backup = backupDatabase();
  assert.equal(backup.status, "saved");
  closeDb();

  deleteConversation(doomed.id);
  closeDb(); // Checkpoints the WAL into the file and empties it.
  const bytes = readFileSync(dbPath());
  for (const form of [marker, marker.toLowerCase()]) assert.equal(bytes.includes(form), false, `no trace of ${form} in the live file`);
  assert.ok(!existsSync(`${dbPath()}-wal`) || !readFileSync(`${dbPath()}-wal`).includes(marker.toLowerCase()));
  assert.ok(bytes.includes("ordinary question"), "the other chat is untouched");
  assert.ok(readFileSync(join(backupFolder(), backup.file)).includes(marker), "the backup taken before still holds it, as the dialog says");
});

// Review of 2026-10-21: the test above closed the database before reading, which the app does only on quit.
test("while the app keeps the database open, neither the file nor its -wal still holds a deleted chat", () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  process.env.SPARK_CHAT_DB = join(temp.path, "spark-chat.db");
  closeDb();
  const marker = "Wvplivewalfixture4402";
  createConversation("Kept chat");
  const doomed = createConversation(`Chat with ${marker}`);
  for (let index = 0; index < 20; index++) addMessage(doomed.id, "user", `Here is my key ${marker} number ${index} ${"padding ".repeat(40)}`);
  deleteConversation(doomed.id);
  for (const file of [dbPath(), `${dbPath()}-wal`]) {
    if (!existsSync(file)) continue;
    const bytes = readFileSync(file);
    for (const form of [marker, marker.toLowerCase()]) assert.equal(bytes.includes(form), false, `no trace of ${form} in ${file}`);
  }
});

// Review of 2026-10-21: the dialog said "up to 7 days", but KEEP counts copies, taken only on days the app starts, and a
// restore sets the replaced database aside for good.
test("the delete dialog says which backups keep a deleted chat", () => {
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  const dialog = page.slice(page.indexOf("<h2>Delete this chat?</h2>"), page.indexOf("</footer>", page.indexOf("<h2>Delete this chat?</h2>")));
  assert.ok(dialog.length > 0);
  const text = dialog.replace(/\s+/g, " ");
  assert.match(text, new RegExp(`last ${KEEP} daily backups`), "the count lib/storage/dbBackup.ts keeps");
  assert.match(text, /each day the app starts/, "and when they are taken, so their age is not promised");
  assert.match(text, /earlier restore set aside/, "and the database a restore moved aside");
  assert.doesNotMatch(text, /up to \d+ days/, "not a time bound nothing enforces");
  assert.doesNotMatch(text, /The messages and the run records go\./, "not the old claim that they are simply gone");
});
