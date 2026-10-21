import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, dbPath, deleteConversation } from "../lib/db.ts";
import { KEEP, backupDatabase, backupFolder } from "../lib/dbBackup.ts";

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

test("the delete dialog says the daily backups keep a deleted chat, for how long", () => {
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  const dialog = page.slice(page.indexOf("<h2>Delete this chat?</h2>"), page.indexOf("</footer>", page.indexOf("<h2>Delete this chat?</h2>")));
  assert.ok(dialog.length > 0);
  assert.match(dialog.replace(/\s+/g, " "), new RegExp(`backups[^.]*${KEEP} days`), "the retention in the dialog is the one lib/dbBackup.ts keeps");
  assert.doesNotMatch(dialog.replace(/\s+/g, " "), /The messages and the run records go\./, "not the old claim that they are simply gone");
});
