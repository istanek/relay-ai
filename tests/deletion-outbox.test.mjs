import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun, getConversation, getSetting, listMessages } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { recordAgentJournal } from '../lib/memory/agentMemory.ts';
import { BACKUP_REMOVAL_BUSY, backupDatabase, backupFolder, backupRemovalStatus, restoreDatabase, settleBackupRemoval, startCommittedBackupRemoval } from '../lib/storage/dbBackup.ts';
import { deletionCleanupStatus, resumeDeletionCleanup } from '../lib/storage/deletionOutbox.ts';
import { BACKUP_REMOVAL_PENDING } from '../lib/storage/deletionOutboxSchema.ts';

const original = { ...process.env };
let temp;
afterEach(async () => {
  await settleBackupRemoval();
  for (const state of globalThis.sparkDeletionOutbox?.values() ?? []) { await state.work; clearTimeout(state.timer); }
  globalThis.sparkDeletionOutbox?.clear();
  clearTimeout(globalThis.sparkBackupRemovalRetry?.timer);
  delete globalThis.sparkBackupRemoval; delete globalThis.sparkBackupRemovalRetry;
  closeDb(); temp?.cleanup(); temp = null;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  closeDb(); temp = tempWorkspace(); useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, 'chat.db'), SPARK_AGENT_HOME: join(temp.path, 'agent'),
    AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env') });
  return temp;
}
function completed() {
  const conversation = createConversation('Delete this history', 'spark');
  const entry = beginRun(conversation.id, temp.path, 'test', 'test-model');
  addMessage(conversation.id, 'user', 'This history belongs only to this test.', { runId: entry.run.id });
  finishRun(entry.run.id, 'completed'); entry.dispose(); recordAgentJournal(entry.run.id);
  return { conversation, run: entry.run, journal: join(temp.path, 'agent', 'history', `${entry.run.id}.md`) };
}
const backupHas = (file, id) => {
  const handle = new DatabaseSync(file, { readOnly: true });
  try { return Boolean(handle.prepare('SELECT 1 FROM conversations WHERE id=?').get(id)); } finally { handle.close(); }
};

test('deletion and all cleanup choices roll back together if durable outbox persistence fails', () => {
  setup(); const item = completed();
  db().exec(`CREATE TRIGGER deny_outbox BEFORE INSERT ON deletion_outbox BEGIN SELECT RAISE(ABORT,'disk write refused'); END`);
  assert.throws(() => deleteConversation(item.conversation.id, { removeBackups: true, forgetMemories: true }), /disk write refused/);
  assert.ok(getConversation(item.conversation.id)); assert.equal(listMessages(item.conversation.id).length, 1);
  assert.ok(existsSync(item.journal)); assert.equal(getSetting(BACKUP_REMOVAL_PENDING), null);
  assert.equal(db().prepare('SELECT count(*) AS n FROM deletion_outbox').get().n, 0);
  db().exec('DROP TRIGGER deny_outbox');
});

test('an OS-killed process after delete commit retains journal cleanup and backup deletion until restart', async () => {
  setup();
  const source = `
    import {createConversation,addMessage,finishRun,deleteConversation} from './lib/storage/db.ts';
    import {beginRun} from './lib/agent/runs.ts';
    import {recordAgentJournal} from './lib/memory/agentMemory.ts';
    import {backupDatabase} from './lib/storage/dbBackup.ts';
    const conv=createConversation('Crash deletion','spark');
    const keep=createConversation('Unrelated chat','spark');
    const entry=beginRun(conv.id,process.env.AGENT_WORKSPACE,'test','test-model');
    addMessage(conv.id,'user','Crash proof',{runId:entry.run.id});
    finishRun(entry.run.id,'completed'); entry.dispose(); recordAgentJournal(entry.run.id);
    const backup=backupDatabase();
    const deleted=deleteConversation(conv.id,{removeBackups:true});
    process.stdout.write(JSON.stringify({conv:conv.id,keep:keep.id,run:entry.run.id,backup:backup.file,cleanup:deleted.cleanupId})+'\\n');
    setInterval(()=>{},1000);
  `;
  const child = spawn(process.execPath, ['--experimental-strip-types', '--import', './tests/register.mjs', '--input-type=module', '-e', source],
    { cwd: process.cwd(), env: { ...process.env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = once(child, 'exit');
  let marker;
  try {
    marker = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error(`Child did not commit: ${stderr}`)), 15000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { if (!output.includes('\n')) { clearTimeout(timer); reject(new Error(`Child exited ${code}: ${stderr}`)); } });
      child.stdout.on('data', chunk => { output += chunk; if (output.includes('\n')) { clearTimeout(timer); resolve(JSON.parse(output.split('\n')[0])); } });
    });
  } finally { child.kill(); await exited; }
  assert.equal(getConversation(marker.conv), null); assert.ok(getConversation(marker.keep));
  const journal = join(temp.path, 'agent', 'history', `${marker.run}.md`);
  assert.ok(existsSync(journal));
  assert.ok(JSON.parse(getSetting(BACKUP_REMOVAL_PENDING)).some(item => item.ids.includes(marker.conv)));
  assert.equal(deletionCleanupStatus(marker.cleanup).pending, true);
  const copy = join(backupFolder(), marker.backup);
  assert.equal(backupHas(copy, marker.conv), true);
  await resumeDeletionCleanup(); await settleBackupRemoval();
  assert.equal(existsSync(journal), false); assert.equal(deletionCleanupStatus(marker.cleanup).pending, false);
  assert.equal(backupHas(copy, marker.conv), false); assert.equal(backupHas(copy, marker.keep), true);
  assert.deepEqual(JSON.parse(getSetting(BACKUP_REMOVAL_PENDING)), []);
  assert.deepEqual(db().prepare('PRAGMA foreign_key_check').all(), []);
});

test('failed disk projection stays pending and retries without repeating or resurrecting history deletion', async () => {
  setup(); const item = completed();
  const keep = join(temp.path, 'untouched.html'); writeFileSync(keep, '<h1>Keep this website</h1>');
  // A real directory at a file projection path causes unlink to fail on every platform.
  unlinkSync(item.journal); mkdirSync(item.journal);
  const result = deleteConversation(item.conversation.id);
  await resumeDeletionCleanup();
  assert.equal(getConversation(item.conversation.id), null);
  assert.equal(deletionCleanupStatus(result.cleanupId).pending, true);
  assert.match(deletionCleanupStatus(result.cleanupId).error, /retry automatically/);
  assert.equal(db().prepare('SELECT attempts FROM deletion_outbox WHERE id=?').get(result.cleanupId).attempts, 1);
  rmdirSync(item.journal);
  closeDb(); await resumeDeletionCleanup();
  assert.equal(deletionCleanupStatus(result.cleanupId).pending, false);
  assert.equal(readFileSync(keep, 'utf8'), '<h1>Keep this website</h1>');
  assert.equal(deleteConversation(item.conversation.id).cleanupId, result.cleanupId, 'DELETE retry reuses its committed cleanup');
});

test('a failed backup rewrite preserves intent and succeeds when the real file obstruction is removed', async () => {
  setup(); const item = completed(), backup = backupDatabase();
  const copy = join(backupFolder(), backup.file), obstruction = `${copy}.removing.partial`;
  mkdirSync(obstruction);
  deleteConversation(item.conversation.id, { removeBackups: true });
  const job = startCommittedBackupRemoval(); await settleBackupRemoval();
  assert.ok(JSON.parse(getSetting(BACKUP_REMOVAL_PENDING)).length);
  assert.equal(backupHas(copy, item.conversation.id), true);
  assert.ok(backupRemovalStatus().done < job);
  assert.ok(backupRemovalStatus().passes.at(-1).failed.length);
  assert.equal(backupRemovalStatus().running, null, 'The first pass has ended; its retry delay is not active work');
  assert.deepEqual(restoreDatabase(backup.file), { status: 'failed', reason: BACKUP_REMOVAL_BUSY });
  assert.equal(getConversation(item.conversation.id), null, 'A retry delay cannot resurrect deleted history or erase the pending request');
  assert.deepEqual(backupDatabase({ force: true }), { status: 'skipped', reason: BACKUP_REMOVAL_BUSY });
  rmdirSync(obstruction);
  await resumeDeletionCleanup(); await settleBackupRemoval();
  assert.equal(backupHas(copy, item.conversation.id), false);
  assert.deepEqual(JSON.parse(getSetting(BACKUP_REMOVAL_PENDING)), []);
});

test('a real backup-directory enumeration failure cannot acknowledge pending deletion as an empty backup set', async () => {
  setup(); const item = completed(), backup = backupDatabase();
  const folder = backupFolder(), preserved = join(temp.path, 'preserved-backups');
  // Both paths belong to this test's temporary profile; preserve its real copy
  // while a regular file at the directory path forces native ENOTDIR.
  renameSync(folder, preserved); writeFileSync(folder, 'Temporary test obstruction');
  deleteConversation(item.conversation.id, { removeBackups: true });
  const job = startCommittedBackupRemoval(); await settleBackupRemoval();
  assert.ok(JSON.parse(getSetting(BACKUP_REMOVAL_PENDING)).length, 'An unreadable directory is not proof there are no backups');
  assert.ok(backupRemovalStatus().done < job);
  assert.equal(backupHas(join(preserved, backup.file), item.conversation.id), true);
  unlinkSync(folder); renameSync(preserved, folder);
  await resumeDeletionCleanup(); await settleBackupRemoval();
  assert.equal(backupHas(join(folder, backup.file), item.conversation.id), false);
  assert.deepEqual(JSON.parse(getSetting(BACKUP_REMOVAL_PENDING)), []);
});
