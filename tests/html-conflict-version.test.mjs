import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages, setSetting } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { readWorkspaceFile, WorkspaceHashConflict } from '../lib/tools/workspace.ts';
import { createHtmlVersion, htmlVersionConflict } from '../lib/tools/htmlFileVersions.ts';
import { htmlVersionEvidence, htmlVerificationTarget } from '../lib/review/htmlVersionVerification.ts';
import { getFileChange, listFileChanges } from '../lib/tools/fileChanges.ts';
import { acquireWorkspaceWriter, operationsForRun, releaseWorkspaceWriter, runToolOperation } from '../lib/tools/toolOperations.ts';
import { decideApproval, pendingApprovals } from '../lib/tools/toolApprovals.ts';
import { getBot, saveBot } from '../lib/team/bots.ts';
import { dispatchToolCall } from '../lib/agent/runLoopDispatch.ts';
import { RunProgress } from '../lib/agent/runProgress.ts';
import { readConfig } from '../lib/models/provider.ts';
import { PATCH } from '../app/api/workspace/route.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_DB: join(temp.path, 'test.db'), AGENT_WRITER_WAIT_MS: '0' });
  return temp.path;
}
function run(root) {
  const conversation = createConversation('Version conflict fixture'), entry = beginRun(conversation.id, root, 'test', 'unused'), events = [], progress = [];
  cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  return { entry, events, progress, context: { runId: entry.run.id, conversationId: conversation.id, workspace: root, signal: entry.controller.signal, emit: event => events.push(event), progress: detail => progress.push(detail) } };
}
function changed(root, path = 'index.html') {
  writeFileSync(join(root, path), '<html>Previously read</html>');
  const hash = readWorkspaceFile(path, root).sha256;
  writeFileSync(join(root, path), '<html>External change, preserve me</html>');
  return hash;
}
function record(owner, name, outcome) {
  return addMessage(owner.context.conversationId, 'tool', JSON.stringify(outcome.result), { runId: owner.entry.run.id, name, state: outcome.result.error ? 'error' : 'done' });
}

test('complete stale HTML creates a recorded visible sibling and never runs verification against the old path', async () => {
  const root = setup(), owner = run(root), expected_hash = changed(root), content = '<html>Requested new version</html>';
  writeFileSync(join(root, 'index-v2.html'), 'An existing version');
  const outcome = await executeTool('write_file', { path: 'index.html', content, expected_hash,
    verify_command: 'throw "This must not verify the original path"' }, owner.context);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<html>External change, preserve me</html>');
  assert.equal(readFileSync(join(root, 'index-v2.html'), 'utf8'), 'An existing version');
  assert.equal(outcome.result.path, 'index-v3.html');
  assert.equal(readFileSync(join(root, outcome.result.path), 'utf8'), content);
  assert.equal(outcome.result.versionCreated, true); assert.equal(outcome.result.originalPreserved, true);
  assert.equal(outcome.result.originalPath, 'index.html'); assert.match(outcome.result.notice, /Created a new version/);
  assert.match(outcome.result.verificationSkipped, /no follow-up command was run/); assert.equal(outcome.result.verification, undefined);
  assert.ok(owner.progress.some(detail => /Cannot overwrite index.html; creating.*index-v3.html/.test(detail)));
  assert.ok(owner.events.some(event => event.type === 'code_preview' && event.preview.path === 'index-v3.html' && event.preview.phase === 'saved'));
  const change = getFileChange(outcome.result.changeId);
  assert.equal(change.path, 'index-v3.html'); assert.equal(change.kind, 'created'); assert.equal(change.before.exists, false);
  assert.equal(change.after.content, content); assert.equal(change.canUndo, false, 'The active run still prevents Undo.');
  assert.equal(listFileChanges(owner.entry.run.id).changes.filter(row => row.state === 'completed').length, 1);
});

test('stale HTML line edits return actionable recovery without guessing a patch or creating a partial version', async () => {
  const root = setup(), owner = run(root), expected_hash = changed(root);
  const outcome = await executeTool('edit_file', { path: 'index.html', start_line: 1, end_line: 1, new_text: '<html>New</html>', expected_hash }, owner.context);
  assert.equal(outcome.result.code, 'html_version_required'); assert.equal(outcome.result.versionCreated, false);
  assert.equal(outcome.result.suggestedPath, 'index-v2.html'); assert.match(outcome.result.nextAction, /Read the current complete file/);
  assert.equal(outcome.result.path, undefined, 'A refused edit is not a new artifact.');
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<html>External change, preserve me</html>');
  assert.equal(existsSync(join(root, 'index-v2.html')), false);
  const refusal = record(owner, 'edit_file', outcome);
  const current = await executeTool('read_file', { path: 'index.html' }, owner.context);
  assert.match(current.result.content, /External change/);
  const written = await executeTool('write_file', { path: outcome.result.suggestedPath, expected_hash: '', content: '<html>New reviewed version</html>' }, owner.context);
  assert.equal(written.result.path, 'index-v2.html'); assert.equal(readFileSync(join(root, 'index-v2.html'), 'utf8'), '<html>New reviewed version</html>');
  assert.equal(written.result.versionCreated, true); assert.equal(written.result.originalPath, 'index.html');
  assert.equal(written.result.recoveryMessageId, refusal.id); assert.equal(written.result.originalPreserved, true);
  record(owner, 'write_file', written);
  const evidence = htmlVersionEvidence(owner.context.conversationId, root, owner.entry.run.id);
  assert.equal(evidence.issues.length, 0); assert.equal(htmlVerificationTarget('index.html', root, evidence), 'index-v2.html');
});

test('edit recovery refuses a changed-again original and an occupied sibling without replacing either', async () => {
  const root = setup(), owner = run(root), expected_hash = changed(root);
  const outcome = await executeTool('edit_file', { path: 'index.html', old_text: 'Previously read', new_text: 'New', expected_hash }, owner.context);
  record(owner, 'edit_file', outcome);
  const before = readFileSync(join(root, 'index.html'), 'utf8');
  writeFileSync(join(root, 'index.html'), '<html>Another later edit</html>');
  await assert.rejects(executeTool('write_file', { path: 'index-v2.html', expected_hash: '', content: '<html>New</html>' }, owner.context), /changed again/);
  assert.equal(existsSync(join(root, 'index-v2.html')), false);
  writeFileSync(join(root, 'index.html'), before);
  writeFileSync(join(root, 'index-v2.html'), 'Another writer owns this sibling');
  await assert.rejects(executeTool('write_file', { path: 'index-v2.html', expected_hash: '', content: '<html>New</html>' }, owner.context), { code: 'EEXIST' });
  assert.equal(readFileSync(join(root, 'index-v2.html'), 'utf8'), 'Another writer owns this sibling');
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), before);
});

test('actual dispatcher records refused edit as error and successful recovery as done with verifiable alias', async () => {
  const root = setup(), owner = run(root), expected_hash = changed(root);
  const deps = { ctx: { conversationId: owner.context.conversationId, runId: owner.context.runId, root, signal: owner.context.signal,
    emit: owner.context.emit, settings: readConfig(), roster: [getBot('spark')], maxRounds: 8, summaryReserveMs: 1000,
    summaryTimeReached: () => false, progress: new RunProgress() }, speaker: { bot: getBot('spark'), endpoint: { id: 'test' }, model: 'unused', handoffs: 0 },
    verdict: { finalReason: '', closingStatus: 'budget_exhausted', status: 'completed', stagnating: false }, ledger: { toolCount: 0 }, requestIndex: 1,
    looping: false, handoff: async () => { throw new Error('No handoff expected'); } };
  const dispatch = async (name, args) => dispatchToolCall({ id: `${name}-${deps.requestIndex++}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }, deps);
  await dispatch('edit_file', { path: 'index.html', old_text: 'Previously read', new_text: 'New', expected_hash });
  const refused = listMessages(owner.context.conversationId).at(-1);
  assert.equal(refused.state, 'error'); assert.equal(JSON.parse(refused.content).code, 'html_version_required');
  await dispatch('read_file', { path: 'index.html' });
  await dispatch('write_file', { path: 'index-v2.html', expected_hash: '', content: '<html>Recovered full version</html>' });
  const written = listMessages(owner.context.conversationId).at(-1);
  assert.equal(written.state, 'done'); assert.equal(JSON.parse(written.content).versionCreated, true);
  const evidence = htmlVersionEvidence(owner.context.conversationId, root, owner.context.runId);
  assert.equal(evidence.issues.length, 0); assert.equal(htmlVerificationTarget('index.html', root, evidence), 'index-v2.html');
});

test('ordinary creations do not acquire version aliases from prose or another attempt\'s refusal', async () => {
  const root = setup(), owner = run(root), expected_hash = changed(root);
  const outcome = await executeTool('edit_file', { path: 'index.html', old_text: 'Previously read', new_text: 'New', expected_hash }, owner.context);
  record(owner, 'edit_file', outcome);
  finishRun(owner.entry.run.id, 'completed'); releaseWorkspaceWriter(owner.entry.run.id); owner.entry.dispose();
  const next = run(root);
  addMessage(next.context.conversationId, 'assistant', JSON.stringify(outcome.result), { runId: next.entry.run.id });
  const written = await executeTool('write_file', { path: 'index-v2.html', expected_hash: '', content: '<html>Unrelated new page</html>' }, next.context);
  assert.equal(written.result.versionCreated, undefined); assert.equal(written.result.originalPath, undefined);
  record(next, 'write_file', written);
  assert.equal(htmlVersionEvidence(next.context.conversationId, root, next.entry.run.id).bindings.length, 0);
});

test('text-replacement stale hashes are identified before attempting the obsolete match; ordinary edits keep their target', async () => {
  const root = setup(), owner = run(root), expected_hash = changed(root, 'index.HTM');
  const refused = await executeTool('edit_file', { path: 'index.HTM', old_text: 'Previously read', new_text: 'New', expected_hash }, owner.context);
  assert.equal(refused.result.code, 'html_version_required'); assert.equal(refused.result.suggestedPath, 'index-v2.HTM');
  const current = readWorkspaceFile('index.HTM', root);
  const edited = await executeTool('edit_file', { path: 'index.HTM', old_text: 'External change', new_text: 'Authorized current edit', expected_hash: current.sha256 }, owner.context);
  assert.equal(edited.result.path, 'index.HTM'); assert.equal(edited.result.versionCreated, undefined);
  assert.equal(existsSync(join(root, 'index-v2.HTM')), false);
  assert.match(readFileSync(join(root, 'index.HTM'), 'utf8'), /Authorized current edit/);
});

test('non-HTML conflicts and uncertain post-write errors never trigger version fallback', async () => {
  const root = setup(), owner = run(root), expected_hash = changed(root, 'index.js');
  await assert.rejects(executeTool('write_file', { path: 'index.js', content: 'new code', expected_hash }, owner.context), WorkspaceHashConflict);
  assert.equal(existsSync(join(root, 'index-v2.js')), false);
  assert.equal(htmlVersionConflict(new Error('The file changed immediately after writing. Read it again.'), root), null);
  assert.equal(htmlVersionConflict(Object.assign(new Error('Access denied'), { code: 'EACCES' }), root), null);
  writeFileSync(join(root, 'index-v2.html'), 'A racing writer owns this version');
  assert.throws(() => createHtmlVersion('index-v2.html', 'must not replace', root), { code: 'EEXIST' });
  assert.equal(readFileSync(join(root, 'index-v2.html'), 'utf8'), 'A racing writer owns this version');
});

test('a sibling created by another writer during selection is preserved and the next exclusive version is used', async () => {
  const root = setup(), owner = run(root), expected_hash = changed(root);
  let competing = false;
  owner.context.progress = () => {
    if (!competing) { competing = true; writeFileSync(join(root, 'index-v2.html'), 'Another writer created this version'); }
  };
  const outcome = await executeTool('write_file', { path: 'index.html', content: '<html>Our complete version</html>', expected_hash }, owner.context);
  assert.equal(outcome.result.path, 'index-v3.html');
  assert.equal(readFileSync(join(root, 'index-v2.html'), 'utf8'), 'Another writer created this version');
  assert.equal(readFileSync(join(root, 'index-v3.html'), 'utf8'), '<html>Our complete version</html>');
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<html>External change, preserve me</html>');
});

test('permission revocation before sibling creation leaves the original and prospective version untouched', async () => {
  const root = setup(), owner = run(root), expected_hash = changed(root);
  owner.context.progress = () => saveBot({ ...getBot('spark'), computerAccess: { commands: 'disabled', readFolders: [] } });
  await assert.rejects(executeTool('write_file', { path: 'index.html', content: '<html>Must not be written</html>', expected_hash }, owner.context), /not allowed|Computer access changed/);
  assert.equal(existsSync(join(root, 'index-v2.html')), false);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<html>External change, preserve me</html>');
});

for (const uncertain of [false, true]) test(`HTML version fallback cannot bypass ${uncertain ? 'an uncertain' : 'an active'} other workspace owner`, async () => {
  const root = setup(), holder = run(root), expected_hash = changed(root);
  if (uncertain) {
    await assert.rejects(runToolOperation('mcp_call', {}, holder.entry.run.id, root, async () => { throw new Error('Connection lost after dispatch'); }));
    finishRun(holder.entry.run.id, 'failed'); holder.entry.dispose();
  } else acquireWorkspaceWriter(holder.entry.run.id, root);
  const next = run(root);
  await assert.rejects(executeTool('write_file', { path: 'index.html', content: '<html>New</html>', expected_hash }, next.context), /Workspace busy/);
  assert.equal(existsSync(join(root, 'index-v2.html')), false);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<html>External change, preserve me</html>');
  assert.equal(operationsForRun(next.entry.run.id).length, 0);
});

test('Ask approves the actual new-version path before creating it', async () => {
  const root = setup(), owner = run(root), expected_hash = changed(root);
  setSetting('harness.settings', JSON.stringify({ approvalMode: 'ask' }));
  const work = executeTool('write_file', { path: 'index.html', content: '<html>Approved version</html>', expected_hash }, owner.context);
  for (const path of ['index.html', 'index-v2.html']) {
    const deadline = Date.now() + 3000;
    while (!pendingApprovals(owner.context.conversationId).length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    const approval = pendingApprovals(owner.context.conversationId)[0];
    assert.ok(approval, `Approval must exist for ${path}`); assert.equal(approval.args.path, path);
    assert.equal(existsSync(join(root, 'index-v2.html')), false);
    decideApproval(approval.id, owner.entry.run.id, true);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const outcome = await work; assert.equal(outcome.result.path, 'index-v2.html');
});

test('manual editor API keeps its 409 conflict and does not silently redirect an explicit user save', async () => {
  const root = setup(), expectedHash = changed(root);
  const response = await PATCH(new Request('http://localhost/api/workspace', { method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root, file: 'index.html', expectedHash, content: '<html>User editor draft</html>' }) }));
  assert.equal(response.status, 409); assert.match((await response.json()).error, /file changed on disk/);
  assert.equal(existsSync(join(root, 'index-v2.html')), false);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<html>External change, preserve me</html>');
});
