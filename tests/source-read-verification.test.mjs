import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, finishRun, getRun, saveContract } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { readWorkspaceFile } from '../lib/tools/workspace.ts';
import { sourceReadEvidence } from '../lib/review/sourceReadEvidence.ts';
import { verifyTask } from '../lib/review/verification.ts';
import { verificationIsCurrent, verificationWithSourcesIsCurrent } from '../lib/review/artifactVerification.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const cleanups = [], original = { ...process.env };
afterEach(() => { for (const fn of cleanups.splice(0).reverse()) fn(); closeDb();
  for (const name of Object.keys(process.env)) if (!(name in original)) delete process.env[name]; Object.assign(process.env, original); });
function fixture() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1');
  process.env.SPARK_CHAT_DB = ':memory:'; process.env.AGENT_WORKSPACE = temp.path;
  const chat = createConversation('Source evidence'), entry = beginRun(chat.id, temp.path, 'test', 'fixture');
  cleanups.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  mkdirSync(join(temp.path, 'inputs')); writeFileSync(join(temp.path, 'inputs/a.txt'), 'one\ntwo\nthree'); writeFileSync(join(temp.path, 'inputs/b.txt'), 'four');
  const check = { kind: 'source_read', target: 'inputs', expected: '2', description: 'Read both complete inputs' };
  const read = (path, start, count, opts = {}) => {
    const result = readWorkspaceFile(path, temp.path, start, count), id = `read-${Math.random()}`;
    addMessage(chat.id, 'assistant', '', { runId: opts.runId ?? entry.run.id, toolCalls: JSON.stringify([{ id, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path }) } }]) });
    addMessage(chat.id, 'tool', JSON.stringify(result), { runId: opts.runId ?? entry.run.id, toolCallId: id, name: 'read_file', state: opts.state ?? 'done' });
    return { id, result };
  };
  return { temp, chat, entry, check, read, inspect: (signal) => sourceReadEvidence(check, temp.path, entry.run.id, signal) };
}
test('source coverage requires actual complete current pages and does not borrow another task', async () => {
  const f = fixture();
  f.read('inputs/a.txt', 1, 1); f.read('inputs/b.txt');
  let result = await f.inspect(); assert.equal(result.passed, false); assert.equal(result.evidence.read, 1);
  f.read('inputs/a.txt', 2, 2, { runId: 'other-task' }); assert.equal((await f.inspect()).passed, false);
  f.read('inputs/a.txt', 2, 2, { state: 'error' }); assert.equal((await f.inspect()).passed, false);
  f.read('inputs/a.txt', 2, 2); assert.equal((await f.inspect()).passed, true);
  writeFileSync(join(f.temp.path, 'inputs/a.txt'), 'changed'); assert.equal((await f.inspect()).passed, false);
  f.read('inputs/a.txt'); assert.equal((await f.inspect()).passed, true);
  writeFileSync(join(f.temp.path, 'inputs/c.txt'), 'new'); assert.equal((await f.inspect()).passed, false);
});
test('real verifier records source evidence and async completion rejects changed inputs', async () => {
  const f = fixture(); f.read('inputs/a.txt'); f.read('inputs/b.txt');
  saveContract(f.chat.id, { objective: 'Inspect inputs', scope: [], constraints: [], acceptance: ['All files read individually with read_file'],
    checks: [f.check], decisions: [], risks: [], proposedBy: 'agent', runId: f.entry.run.id, coverageVersion: 1,
    // Reading is a source obligation. It can no longer certify program behavior.
    coverage: [{ acceptanceIndex: 0, kind: 'source', checkIndexes: [0] }] });
  const result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false, 'A synchronous caller cannot certify fresh source bytes');
  assert.equal(await verificationWithSourcesIsCurrent(f.chat.id, f.temp.path), true);
  writeFileSync(join(f.temp.path, 'inputs/b.txt'), 'changed'); f.read('inputs/b.txt');
  assert.equal(await verificationWithSourcesIsCurrent(f.chat.id, f.temp.path), false, 'New reads do not validate outputs checked against an older source version');
});
test('source checking yields to cancellation instead of blocking Stop', async () => {
  const f = fixture(), controller = new AbortController();
  const pending = f.inspect(controller.signal); setTimeout(() => controller.abort(), 0);
  await assert.rejects(pending, error => error.name === 'AbortError');
});

test('duplicate result IDs cannot combine fabricated pages into complete source exposure', async () => {
  const f = fixture(); f.read('inputs/b.txt');
  const { id } = f.read('inputs/a.txt', 1, 1);
  addMessage(f.chat.id, 'tool', JSON.stringify(readWorkspaceFile('inputs/a.txt', f.temp.path, 2, 2)),
    { runId: f.entry.run.id, toolCallId: id, name: 'read_file', state: 'done' });
  const result = await f.inspect(); assert.equal(result.passed, false); assert.equal(result.evidence.read, 1);
  f.read('inputs/a.txt'); assert.equal((await f.inspect()).passed, true);
});

test('Continue reuses the same task reads; a new task in that chat cannot borrow them', async () => {
  const f = fixture(); f.read('inputs/a.txt'); f.read('inputs/b.txt');
  finishRun(f.entry.run.id, 'needs_review'); f.entry.dispose();
  const continued = beginRun(f.chat.id, f.temp.path, 'test', 'fixture', undefined, { resume: true });
  cleanups.push(() => { if (getRun(continued.run.id)?.status === 'running') finishRun(continued.run.id, 'stopped'); continued.dispose(); });
  assert.equal((await sourceReadEvidence(f.check, f.temp.path, continued.run.id)).passed, true);
  finishRun(continued.run.id, 'completed'); continued.dispose();
  const next = beginRun(f.chat.id, f.temp.path, 'test', 'fixture');
  cleanups.push(() => { if (getRun(next.run.id)?.status === 'running') finishRun(next.run.id, 'stopped'); next.dispose(); });
  assert.equal((await sourceReadEvidence(f.check, f.temp.path, next.run.id)).passed, false);
});
test('source collection refuses traversal, empty expected counts and directory junctions', async () => {
  const f = fixture();
  assert.equal((await sourceReadEvidence({ ...f.check, target: '../' }, f.temp.path, f.entry.run.id)).passed, false);
  assert.equal((await sourceReadEvidence({ ...f.check, expected: '0' }, f.temp.path, f.entry.run.id)).passed, false);
  mkdirSync(join(f.temp.path, 'other'));
  symlinkSync(join(f.temp.path, 'other'), join(f.temp.path, 'inputs/alias'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.match((await f.inspect()).detail, /symlinks or junctions/);
});
