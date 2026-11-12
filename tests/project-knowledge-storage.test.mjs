import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { conversationMemories, putAgentMemory, recordAgentJournal } from '../lib/memory/agentMemory.ts';
import { saveProjectKnowledge, shareProjectKnowledge, listProjectKnowledge } from '../lib/memory/projectKnowledge.ts';
import { backupAgentRun, saveObsidianVault, setObsidianAutoBackup } from '../lib/integrations/obsidian.ts';
import { backupDatabase, backupFolder, requestBackupRemoval, settleBackupRemoval, backupRemovalStatus } from '../lib/storage/dbBackup.ts';
import { recordGoogleSource } from '../lib/integrations/googleWorkspacePolicy.ts';

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  await settleBackupRemoval(); closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, 'memory.db'), SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_WORKSPACE: temp.path });
  closeDb();
  const chat = createConversation('Project source', 'spark'), run = beginRun(chat.id, temp.path, 'test', 'test');
  addMessage(chat.id, 'user', 'Remember this project convention.', { runId: run.run.id });
  finishRun(run.run.id, 'completed'); run.dispose();
  return { root: temp.path, chat, run: run.run };
}
function share(t, value = 'Aster Finch uses accessible cyan controls.') {
  const note = putAgentMemory({ scope: 'workspace', key: 'Project convention', value }, t.root, { conversationId: t.chat.id, runId: t.run.id });
  return { note, shared: shareProjectKnowledge(t.root, { botId: 'spark', noteId: note.id, expectedUpdated: note.updated }) };
}

test('Obsidian snapshots include shared knowledge, exclude other projects and protected account sources', () => {
  const t = setup(), vault = join(t.root, 'vault'), other = join(t.root, 'other'); mkdirSync(vault); mkdirSync(other);
  saveObsidianVault(vault); setObsidianAutoBackup(true);
  saveProjectKnowledge(t.root, { title: 'Design', content: 'Aster Finch uses accessible cyan controls.' });
  saveProjectKnowledge(other, { title: 'Other project', content: 'OTHER_PROJECT_UNIQUE_MARKER' });
  recordAgentJournal(t.run.id);
  const exported = backupAgentRun(t.run.id); assert.equal(exported.status, 'saved');
  const text = readFileSync(join(vault, exported.files[0]), 'utf8');
  assert.match(text, /Shared project knowledge at task completion/); assert.match(text, /Aster Finch/);
  assert.ok(!text.includes('OTHER_PROJECT_UNIQUE_MARKER'));
  recordGoogleSource(t.chat.id, 'fixture-google-account', 'gmail'); recordAgentJournal(t.run.id);
  const restricted = backupAgentRun(t.run.id); assert.equal(restricted.status, 'saved');
  assert.ok(!readFileSync(join(vault, restricted.files[0]), 'utf8').includes('Aster Finch'));
});

test('Forget chat removes both the private note and shared copy from live storage and selected actual backup', async () => {
  const t = setup(), { shared } = share(t, 'SHARED_ERASURE_MARKER_9426');
  const independent = saveProjectKnowledge(t.root, { title: 'Manual', content: 'Keep this independent project decision.' });
  assert.ok(conversationMemories([t.chat.id]).some(note => note.id === shared.id));
  const backup = backupDatabase({ force: true }); assert.equal(backup.status, 'saved');
  const copy = join(backupFolder(), backup.file);
  assert.ok(readFileSync(copy).includes('SHARED_ERASURE_MARKER_9426'));
  deleteConversation(t.chat.id, { forgetMemories: true });
  requestBackupRemoval([t.chat.id], { forgetMemories: true }); await settleBackupRemoval();
  assert.deepEqual(listProjectKnowledge(t.root).map(note => note.id), [independent.id]);
  const reopened = new DatabaseSync(copy, { readOnly: true });
  try {
    assert.deepEqual(reopened.prepare('SELECT id FROM project_knowledge').all().map(note => note.id), [independent.id]);
    assert.equal(reopened.prepare('SELECT count(*) AS n FROM agent_memories').get().n, 0);
    assert.equal(reopened.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(reopened.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { reopened.close(); }
  assert.equal(readFileSync(copy).includes('SHARED_ERASURE_MARKER_9426'), false);
  assert.equal(backupRemovalStatus().passes.at(-1).failed.length, 0);
});

test('shared copy keeps original provenance when its private source is subsequently edited in another chat', () => {
  const t = setup(), { note, shared } = share(t);
  const later = createConversation('Later edit', 'spark');
  putAgentMemory({ scope: 'workspace', key: note.key, value: 'Later private convention.', expectedUpdated: note.updated }, t.root, { conversationId: later.id });
  assert.ok(conversationMemories([t.chat.id]).some(item => item.id === shared.id));
  deleteConversation(t.chat.id, { forgetMemories: true });
  assert.equal(listProjectKnowledge(t.root).length, 0);
  assert.equal(db().prepare('SELECT value FROM agent_memories WHERE id=?').get(note.id).value, 'Later private convention.');
});
