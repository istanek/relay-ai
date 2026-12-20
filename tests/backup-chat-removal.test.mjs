import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { addAttachment, addMessage, closeDb, createConversation, db, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { putAgentMemory } from "../lib/memory/agentMemory.ts";
import { acquireWorkspaceWriter, settleOperation } from "../lib/tools/toolOperations.ts";
import { backupDatabase, backupDatabaseIfDue, backupFolder, backupRemovalStatus, listBackups, restoreDatabase, resumeBackupRemoval, settleBackupRemoval } from "../lib/storage/dbBackup.ts";
import { startScheduler, stopScheduler } from "../lib/team/scheduledTasks.ts";
import { deleteHeldChats } from "../lib/storage/heldDeletions.ts";
import { checkHttpRequest, SESSION_HEADER } from "../lib/security/httpPerimeter.ts";
import { DELETE } from "../app/api/conversations/[id]/route.ts";
import { POST as HOLD } from "../app/api/conversations/[id]/hold/route.ts";
import { GET as BACKUPS, POST as BACKUPS_ACTION } from "../app/api/backups/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * Audit item 41 (2026-10-21): a chat deleted because it held a pasted key or personal data stayed in the last seven
 * daily backups, and a restore brought it back. "Also remove it from backups" takes it out of them too - only when
 * ticked, because the backups are how a chat deleted by mistake comes back. Real backup files, written by the app.
 */
const original = { ...process.env }, entries = [];
let workspace;
afterEach(async () => {
  await deleteHeldChats(0); // Nothing is due at time zero; this only empties the registry between tests.
  await settleBackupRemoval(); // Its worker writes into this test's folder.
  for (const entry of entries.splice(0)) entry.dispose();
  closeDb(); workspace?.cleanup(); workspace = null;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const MARKER = "Kqxbackupsecret5512", DAY = 86_400_000, FIRST = new Date(2026, 9, 10, 12).getTime();
/** A whole second, so the date a backup keeps compares exactly. */
const STAMP = new Date(2026, 9, 1, 8, 30, 0);

function setup() {
  workspace = tempWorkspace(); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_CHAT_DB: join(workspace.path, "spark-chat.db"), AGENT_WORKSPACE: workspace.path,
    SPARK_AGENT_HOME: join(workspace.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(workspace.path, "config.env") });
  closeDb();
}

/** A kept chat, and a chat holding the marker in its messages, an attachment, a run and a delegated worker chat. */
function chats() {
  const kept = createConversation("Kept chat", "spark");
  addMessage(kept.id, "user", "An ordinary question about the weather.");
  const doomed = createConversation(`Chat with ${MARKER}`, "spark"), worker = createConversation(`Worker for ${MARKER}`, "reviewer");
  const parentRun = beginRun(doomed.id, workspace.path, "test", "test-model"), childRun = beginRun(worker.id, workspace.path, "test", "test-model");
  entries.push(parentRun, childRun);
  db().prepare("INSERT INTO delegated_runs VALUES (?, ?, ?)").run(childRun.run.id, parentRun.run.id, "Inspect");
  for (let index = 0; index < 20; index++) addMessage(doomed.id, "user", `Here is my key ${MARKER} number ${index} ${"padding ".repeat(40)}`, { runId: parentRun.run.id });
  const pasted = addMessage(doomed.id, "user", "The key file is attached.", { runId: parentRun.run.id });
  addAttachment(pasted.id, { name: "key.txt", mime: "text/plain", kind: "text", text: `attachment ${MARKER}`, data: "" });
  addMessage(worker.id, "assistant", `The worker saw ${MARKER}`, { runId: childRun.run.id });
  finishRun(childRun.run.id, "completed"); finishRun(parentRun.run.id, "completed");
  childRun.dispose(); parentRun.dispose();
  return { kept, doomed, worker };
}

/** Copies on three days: one from before the chat existed, two that hold it. Each dated STAMP, as a day-old file would be. */
function backups(before = () => {}) {
  before();
  assert.equal(backupDatabase({ now: FIRST }).status, "saved");
  const made = chats();
  assert.equal(backupDatabase({ now: FIRST + DAY }).status, "saved");
  assert.equal(backupDatabase({ now: FIRST + 2 * DAY }).status, "saved");
  const files = listBackups().map(backup => join(backupFolder(), backup.name)).reverse();
  assert.equal(files.length, 3);
  for (const file of files) utimesSync(file, STAMP, STAMP);
  return { ...made, files, earliest: files[0], holding: files.slice(1) };
}

const remove = (id, query = "") => DELETE(new Request(`http://localhost/api/conversations/${id}${query}`, { method: "DELETE" }), { params: Promise.resolve({ id }) });
/** The DELETE, then the removal from the backups it asked for, which runs after the answer: what the pass covering it found. */
async function removeAndWait(id, query) {
  const response = await remove(id, query), body = await response.json();
  await settleBackupRemoval();
  const pass = body.backups && backupRemovalStatus().passes.find(pass => pass.upTo >= body.backups.job);
  return { response, body, backups: pass && { checked: pass.checked, removed: pass.removed.length, failed: pass.failed.length } };
}
const holds = (file, text) => { const bytes = readFileSync(file); return bytes.includes(text) || bytes.includes(text.toLowerCase()); };
function read(file, query, ...values) {
  const handle = new DatabaseSync(file, { readOnly: true });
  try { return handle.prepare(query).all(...values); } finally { handle.close(); }
}
const count = (file, query, ...values) => Object.values(read(file, query, ...values)[0])[0];

test("ticked, every backup that holds the chat is rewritten without it, and the rest of each backup stays", async () => {
  setup();
  const { kept, doomed, worker, earliest, holding } = backups();
  // A backup taken before 2026-10-21 has the search index's own secure delete off.
  const older = new DatabaseSync(holding[0]);
  older.exec("INSERT INTO session_fts(session_fts, rank) VALUES ('secure-delete', 0)");
  older.close();
  utimesSync(holding[0], STAMP, STAMP);
  const untouched = readFileSync(earliest);
  for (const file of holding) assert.ok(holds(file, MARKER), "the fixture's backups hold the chat");

  const { response, body, backups: found } = await removeAndWait(doomed.id, "?backups=1");
  assert.equal(response.status, 200);
  assert.deepEqual(found, { checked: 3, removed: 2, failed: 0 });
  assert.deepEqual(body.deletedConversationIds.sort(), [doomed.id, worker.id].sort());

  for (const file of holding) {
    assert.equal(holds(file, MARKER), false, `no trace of the chat, its worker, its attachment or its search entries in ${file}`);
    assert.equal(count(file, "PRAGMA integrity_check"), "ok");
    assert.deepEqual(read(file, "SELECT id FROM conversations").map(row => row.id), [kept.id], "the other chat is still there");
    assert.equal(count(file, "SELECT count(*) FROM messages WHERE conversation_id = ?", kept.id), 1);
    assert.equal(count(file, "SELECT count(*) FROM runs"), 0, "its runs went with it");
    assert.equal(count(file, "SELECT count(*) FROM attachments"), 0);
    assert.equal(count(file, "SELECT count(*) FROM delegated_runs"), 0);
    assert.equal(count(file, "SELECT count(*) FROM session_fts WHERE session_fts MATCH ?", MARKER), 0);
    assert.equal(count(file, "SELECT count(*) FROM session_fts WHERE session_fts MATCH 'weather'"), 1, "and the search index still finds the rest");
    assert.equal(count(file, "PRAGMA freelist_count"), 0, "compacted: no free page left to hold the deleted text");
    assert.equal(statSync(file).mtimeMs, STAMP.getTime(), "Settings > Backup & restore still dates it to the day it was taken");
  }
  assert.deepEqual(readFileSync(earliest), untouched, "a backup without the chat is only read");
  assert.equal(statSync(earliest).mtimeMs, STAMP.getTime());
  assert.deepEqual(readdirSync(backupFolder()).sort(), listBackups().map(backup => backup.name).sort(), "no temporary file is left behind");
});

test("a backup taken mid-run loses that run's write lock and unconfirmed action with the chat", async () => {
  // The daily copy is taken on the scheduler's tick, so it can catch a run at work. A lock kept for a run that no longer
  // exists would come back with a restore and hold the workspace for good; the live database had settled the action.
  setup();
  const chat = createConversation(`Busy ${MARKER}`, "spark"), entry = beginRun(chat.id, workspace.path, "test", "test-model");
  entries.push(entry);
  const scope = acquireWorkspaceWriter(entry.run.id, workspace.path);
  db().prepare("INSERT INTO tool_operations (id, run_id, scope, tool, input_hash, state, started) VALUES ('op-1', ?, ?, 'write_file', 'hash', 'executing', ?)").run(entry.run.id, scope, Date.now());
  assert.equal(backupDatabase({ now: FIRST }).status, "saved");
  settleOperation("op-1", false, "done");
  finishRun(entry.run.id, "completed"); entry.dispose();
  const copy = join(backupFolder(), listBackups()[0].name);
  assert.equal(count(copy, "SELECT count(*) FROM workspace_write_owners"), 1);

  assert.deepEqual((await removeAndWait(chat.id, "?backups=1")).backups, { checked: 1, removed: 1, failed: 0 });
  for (const table of ["conversations", "runs", "workspace_write_owners", "tool_operations"]) assert.equal(count(copy, `SELECT count(*) FROM ${table}`), 0, table);
});

test("not ticked, no backup is touched", async () => {
  setup();
  const { doomed, files } = backups();
  const before = files.map(file => readFileSync(file));
  const response = await remove(doomed.id, "?forget=1");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).backups, undefined);
  files.forEach((file, index) => {
    assert.deepEqual(readFileSync(file), before[index], "the backups are how a chat deleted by mistake comes back");
    assert.equal(statSync(file).mtimeMs, STAMP.getTime());
  });
});

test("with Delete and forget, what the chat taught goes from the backups too; without it, the note stays as it does in the app", async () => {
  setup();
  let first, second;
  const { holding } = backups(() => {
    first = createConversation("Taught one thing", "spark");
    second = createConversation("Taught another", "spark");
  });
  putAgentMemory({ scope: "workspace", key: "learned:forgotten", value: "A lesson from the forgotten chat." }, workspace.path, { conversationId: first.id });
  putAgentMemory({ scope: "workspace", key: "learned:kept", value: "A lesson from the other chat." }, workspace.path, { conversationId: second.id });
  assert.equal(backupDatabase({ now: FIRST + 3 * DAY }).status, "saved");
  const latest = join(backupFolder(), listBackups()[0].name);
  assert.ok(!holding.includes(latest));

  assert.equal((await removeAndWait(first.id, "?forget=1&backups=1")).response.status, 200);
  assert.deepEqual(read(latest, "SELECT key FROM agent_memories ORDER BY key").map(row => row.key), ["learned:kept"]);
  assert.equal(holds(latest, "A lesson from the forgotten chat."), false);

  assert.equal((await removeAndWait(second.id, "?backups=1")).response.status, 200);
  assert.deepEqual(read(latest, "SELECT key, source_conversation_id AS source FROM agent_memories").map(row => ({ ...row })), [{ key: "learned:kept", source: null }],
    "a memory outlives its chat in a backup as in the app, unless forgetting was chosen");
});

test("a backup that cannot be rewritten is reported and left exactly as it was, and the others are still cleaned", async () => {
  setup();
  const { doomed, holding } = backups();
  // A directory where the rewritten copy would go: the VACUUM INTO fails after the copy was made and edited.
  const blocked = holding[0], intact = readFileSync(blocked);
  mkdirSync(`${blocked}.removing.partial`);
  // And a file named as a backup that is not a database.
  const junk = join(backupFolder(), "spark-chat-2026-09-01.db");
  writeFileSync(junk, "older");

  const { response, backups: found } = await removeAndWait(doomed.id, "?backups=1");
  assert.equal(response.status, 200, "the chat itself is deleted either way");
  assert.deepEqual(found, { checked: 4, removed: 1, failed: 2 });
  assert.deepEqual(readFileSync(blocked), intact, "an interrupted rewrite never touches the backup");
  assert.equal(existsSync(`${blocked}.removing`), false, "the edited copy, which held the chat's pages, is gone");
  assert.equal(readFileSync(junk, "utf8"), "older");
  assert.equal(holds(holding[1], MARKER), false);
});

test("a removal the app was killed in the middle of leaves files that the next one, or the next daily copy, clears", async () => {
  setup();
  const { doomed, holding } = backups();
  const leftovers = [`${holding[0]}.removing`, `${holding[0]}.removing.partial`, `${holding[1]}.removing-journal`];
  const plant = () => { for (const file of leftovers) writeFileSync(file, `pages of ${MARKER}`); };
  plant();
  writeFileSync(join(backupFolder(), "notes.txt"), "mine");
  assert.equal(backupDatabase({ force: true, now: FIRST + 3 * DAY }).status, "saved");
  for (const file of leftovers) assert.equal(existsSync(file), false, `${file} is cleared with the daily copy`);
  assert.ok(existsSync(join(backupFolder(), "notes.txt")), "anything else in the folder is left alone");
  plant();
  assert.equal((await removeAndWait(doomed.id, "?backups=1")).response.status, 200);
  for (const file of leftovers) assert.equal(existsSync(file), false, `${file} is cleared by the next removal`);
});

test("a chat held for Undo keeps the choice when the app quits first, and the latest choice wins", async () => {
  setup();
  const { doomed, holding } = backups();
  const other = createConversation(`Second ${MARKER}`, "spark");
  assert.equal(backupDatabase({ force: true, now: FIRST + 2 * DAY }).status, "saved");
  const hold = (id, query) => HOLD(new Request(`http://localhost/api/conversations/${id}/hold${query}`, { method: "POST" }), { params: Promise.resolve({ id }) });
  assert.equal((await hold(doomed.id, "?backups=1")).status, 200);
  // Ticked, then unticked again in the Undo toast: the page sends the hold again.
  assert.equal((await hold(other.id, "?backups=1")).status, 200);
  assert.equal((await hold(other.id, "")).status, 200);
  await deleteHeldChats();
  // The app's shutdown then waits for the removal those asked for (lib/agent/runs.ts), as here.
  await settleBackupRemoval();
  assert.equal(count(holding[0], "SELECT count(*) FROM conversations WHERE id = ?", doomed.id), 0);
  assert.equal(count(holding[1], "SELECT count(*) FROM conversations WHERE id = ?", doomed.id), 0);
  assert.equal(count(holding[1], "SELECT count(*) FROM conversations WHERE id = ?", other.id), 1, "unticked, its copy stays");
});

test("the DELETE answers at once, and the backups are rewritten on a worker thread, never on the server's own", async () => {
  // The server runs inside the desktop app's main process (electron/main.js). Up to seven copies, VACUUM INTO and
  // a rewrite of the whole file each, inside the request froze every window and every other request (review 2026-10-21).
  setup();
  const { doomed, holding } = backups();
  const onServerThread = [], exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql) {
    if (/VACUUM INTO .*\.removing\.partial/.test(sql)) onServerThread.push(sql);
    return exec.call(this, sql);
  };
  try {
    const response = await remove(doomed.id, "?backups=1");
    assert.equal(response.status, 200);
    const working = backupRemovalStatus();
    assert.ok(working.running, "still at work when the answer goes");
    for (const file of holding) assert.ok(holds(file, MARKER), "nothing was rewritten inside the request");
    const { backups: { job } } = await response.json();
    assert.ok(job > working.done);
    await settleBackupRemoval();
    for (const file of holding) assert.equal(holds(file, MARKER), false, "and all of it is done after");
  } finally { DatabaseSync.prototype.exec = exec; }
  assert.deepEqual(onServerThread, [], "the copy was edited and written out by the worker");
});

test("how far it is, and what it found, is there for the page and Diagnostics; copying and restoring wait for it", async () => {
  setup();
  const { doomed } = backups();
  const read = async () => (await (await BACKUPS()).json()).removal;
  const action = body => BACKUPS_ACTION(new Request("http://localhost/api/backups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  const { backups: { job } } = await (await remove(doomed.id, "?backups=1")).json();
  let removal = await read();
  assert.ok(removal.requested >= job && removal.done < job, "not done yet");
  assert.equal(removal.running.total, 3);
  // A forced copy would be renamed over by the rewrite of today's backup, and a restore could bring the chat back.
  assert.equal(backupDatabase({ force: true }).status, "skipped");
  assert.equal(restoreDatabase(listBackups()[0].name).status, "failed");
  assert.equal((await action({ action: "backup" })).status, 409);
  assert.equal((await action({ action: "restore", name: listBackups()[0].name })).status, 409);

  await settleBackupRemoval();
  removal = await read();
  assert.equal(removal.running, null);
  assert.ok(removal.done >= job);
  const pass = removal.passes.find(pass => pass.upTo >= job);
  assert.deepEqual({ checked: pass.checked, removed: pass.removed.length, failed: pass.failed }, { checked: 3, removed: 2, failed: [] });
  assert.equal((await action({ action: "backup" })).status, 200, "and go ahead once it is done");
});

test("a removal the app quit in the middle of is finished at the next start, and the copy it was editing goes first", async () => {
  // The likeliest time: a held deletion at quit (lib/agent/runs.ts). Its .removing files - the chat, readable - stayed until
  // the next daily copy, and some backups still held the chat without a word (review 2026-10-21).
  setup();
  const { doomed, holding } = backups();
  closeDb();
  const child = spawn(process.execPath, ["--experimental-strip-types", "--import", "./tests/register.mjs", resolve("tests/fixtures/backup-removal-quit.mjs"), doomed.id],
    { cwd: resolve("."), env: { ...process.env }, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = ""; child.stderr.on("data", chunk => { stderr += chunk; });
  const [code] = await once(child, "exit");
  assert.equal(code, 0, stderr);
  for (const file of holding) assert.ok(holds(file, MARKER), "the app went before any backup was rewritten");
  // What a worker stopped in its middle leaves beside the backups.
  const leftovers = [`${holding[0]}.removing`, `${holding[1]}.removing.partial`];
  for (const file of leftovers) writeFileSync(file, `pages of ${MARKER}`);
  assert.equal(backupDatabaseIfDue(FIRST + 2 * DAY + 60_000).status, "skipped", "no daily copy is due to clear them");

  startScheduler();
  try {
    for (const file of leftovers) assert.equal(existsSync(file), false, `${file} goes at start`);
    assert.ok(backupRemovalStatus().running, "and the removal is done again");
    await settleBackupRemoval();
  } finally { stopScheduler(); }
  for (const file of holding) assert.equal(holds(file, MARKER), false);
  assert.deepEqual(readdirSync(backupFolder()).sort(), listBackups().map(backup => backup.name).sort());
  resumeBackupRemoval();
  assert.equal(backupRemovalStatus().running, null, "finished: nothing is left to resume");
});

test("leftovers go at start even with nothing to resume and no daily copy due", () => {
  setup();
  const { holding } = backups();
  const leftover = `${holding[0]}.removing`;
  writeFileSync(leftover, `pages of ${MARKER}`);
  assert.equal(backupDatabaseIfDue(FIRST + 2 * DAY + 60_000).status, "skipped");
  resumeBackupRemoval();
  assert.equal(existsSync(leftover), false);
  assert.equal(backupRemovalStatus().running, null);
});

test("the app's shutdown gives a removal from the backups time to finish, after the held deletions that ask for one", () => {
  const runs = readFileSync(new URL("../lib/agent/runs.ts", import.meta.url), "utf8");
  assert.match(runs, /await deleteHeldChats\(quitting\);[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*try \{\s*const \{ settleBackupRemoval \} = await import\("\.\.\/storage\/dbBackup"\);\s*await Promise\.race\(\[settleBackupRemoval\(\), /);
});

test("the portable Fixer takes no daily backups, which is why its Undo toast offers no such choice", () => {
  // If it ever does, its toast needs "Also remove it from backups" as Relay's has (app/portable/page.tsx).
  const session = { origin: "http://127.0.0.1:3219", token: "a".repeat(64) }, previous = process.env.SPARK_PORTABLE_FIXER;
  try {
    process.env.SPARK_PORTABLE_FIXER = "1";
    const request = new Request(`${session.origin}/api/backups`, { headers: { host: "127.0.0.1:3219", [SESSION_HEADER]: session.token } });
    assert.equal(checkHttpRequest(request, { session, development: false }), null, "Fixer can observe deletion cleanup");
    const createOrRestore = new Request(`${session.origin}/api/backups`, { method: "POST", headers: { host: "127.0.0.1:3219", [SESSION_HEADER]: session.token, "content-type": "application/json" }, body: JSON.stringify({ action: "backup" }) });
    assert.equal(checkHttpRequest(createOrRestore, { session, development: false })?.status, 405, "Fixer cannot create or restore backups");
  } finally { if (previous === undefined) delete process.env.SPARK_PORTABLE_FIXER; else process.env.SPARK_PORTABLE_FIXER = previous; }
  const startup = readFileSync(new URL("../instrumentation.ts", import.meta.url), "utf8");
  const portable = startup.indexOf('process.env.SPARK_PORTABLE_FIXER === "1"');
  assert.ok(portable > 0 && startup.indexOf("return;", portable) < startup.indexOf("startScheduler()"), "the scheduler, which takes the copies, never starts in Fixer");
});

test("a removal whose saved state cannot be written waits and retries instead of spinning the app", async () => {
  // Review 2026-10-21: quitting closes the database while a removal runs (electron/main.js before-quit), and a locked
  // or full profile fails the same write. The removal restarted itself at once, without a single await, so the event
  // loop - every window - froze until the process was killed.
  setup();
  const { doomed } = backups();
  const response = await remove(doomed.id, "?backups=1");
  assert.equal(response.status, 200);
  // What the quit path does: close the handle while the pass is still rewriting the copies, and leave it cached.
  const handle = globalThis.sparkChatDb; handle.close();
  const started = Date.now();
  await settleBackupRemoval();
  // A spinning loop would never let this timer run.
  const tick = await new Promise(resolve => setTimeout(() => resolve(Date.now() - started), 50));
  assert.ok(tick < 5_000, `the event loop answered after ${tick} ms`);
  assert.ok(backupRemovalStatus().done < backupRemovalStatus().requested, "the request is not reported as done");
  const failures = readFileSync(join(workspace.path, "logs", "spark-chat.log"), "utf8").split("\n").filter(line => line.includes("db.backup_chat_remove_failed")).length;
  assert.ok(failures >= 1 && failures <= 2, `tried ${failures} time(s) so far, then waits (2 s, 4 s, ...) instead of looping`);
  globalThis.sparkChatDb = undefined; // the afterEach closeDb() must not close it twice
});
