import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { recordedFileMutations, recordedCommandBoundaries } from '../scripts/repair-participant-evidence.mjs';

function database(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE messages(id TEXT,run_id TEXT,role TEXT,name TEXT,state TEXT,content TEXT,created INTEGER);
    CREATE TABLE file_changes(id TEXT,run_id TEXT,path TEXT,created INTEGER,metadata TEXT,state TEXT);
    CREATE TABLE run_artifacts(run_id TEXT,path TEXT,producer TEXT,sha256 TEXT,recorded INTEGER);`);
  return { db, query: (sql, ...args) => db.prepare(sql).all(...args) };
}
function edit(db, { state = 'completed', messageState = 'done', before = 'before', after = 'after', result = true } = {}) {
  db.prepare('INSERT INTO file_changes VALUES (?,?,?,?,?,?)').run('change', 'worker', 'relay-test\\index.html', 100,
    JSON.stringify({ operation: 'edit_file', before: { sha256: before }, after: { sha256: after } }), state);
  if (result) db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?,?)').run('saved', 'worker', 'tool', 'edit_file', messageState,
    JSON.stringify({ path: 'relay-test\\index.html', changeId: 'change', verified: true, sha256: after,
      ...(messageState === 'error' ? { error: 'File changed, but its follow-up verification did not pass.' } : {}) }), 120);
}
test('last mutation survives a later declared_output artifact registration', t => {
  const { db, query } = database(t); edit(db);
  db.prepare('INSERT INTO run_artifacts VALUES (?,?,?,?,?)').run('worker', 'relay-test/index.html', 'declared_output', 'after', 900);
  const rows = recordedFileMutations(query, 'worker');
  assert.deepEqual(rows, [{ path: 'relay-test/index.html', sha256: 'after', recorded: 120,
    changeId: 'change', messageId: 'saved', operation: 'edit_file', beforeSha256: 'before' }]);
});
test('failed edits are not mutation evidence', t => {
  const { db, query } = database(t); edit(db, { state: 'failed', messageState: 'error' });
  assert.deepEqual(recordedFileMutations(query, 'worker'), []);
});
test('an unchanged file does not prove implementation work', t => {
  const { db, query } = database(t); edit(db, { before: 'same', after: 'same' });
  assert.deepEqual(recordedFileMutations(query, 'worker'), []);
});
test('a saved edit remains a real mutation when its subsequent verification fails', t => {
  const { db, query } = database(t); edit(db, { messageState: 'error' });
  assert.equal(recordedFileMutations(query, 'worker')[0].recorded, 120);
});
test('missing mutation settlement evidence cannot pass final review freshness', t => {
  const { db, query } = database(t); edit(db, { result: false });
  assert.throws(() => recordedFileMutations(query, 'worker'), /freshness cannot be proven/);
});
test('command output declarations alone do not prove a mutation', t => {
  const { db, query } = database(t);
  db.prepare('INSERT INTO run_artifacts VALUES (?,?,?,?,?)').run('worker', 'relay-test/index.html', 'run_command', 'existing', 500);
  db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?,?)').run('command', 'worker', 'tool', 'run_command', 'done',
    JSON.stringify({ command: 'inspect', exitCode: 0, artifacts: [{ path: 'relay-test/index.html', sha256: 'existing', producer: 'run_command', runId: 'worker' }] }), 500);
  assert.deepEqual(recordedFileMutations(query, 'worker'), []);
  assert.equal(recordedCommandBoundaries(query, 'worker')[0].recorded, 500);
});
test('failed commands with no output declaration still require fresh subsequent review', t => {
  const { db, query } = database(t);
  db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?,?)').run('command', 'worker', 'tool', 'run_command', 'error',
    JSON.stringify({ command: 'write then fail', exitCode: 1 }), 600);
  assert.deepEqual(recordedFileMutations(query, 'worker'), []);
  assert.equal(recordedCommandBoundaries(query, 'worker')[0].recorded, 600);
});
