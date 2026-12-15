import test, { afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun, recoverInterruptedRuns, saveVerification } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { executeRun } from '../lib/agent/execution.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { acquireWorkspaceWriter, operationsForRun, releaseWorkspaceWriter, runToolOperation } from '../lib/tools/toolOperations.ts';
import { markTaskAction, reserveTaskRound, taskContext } from '../lib/team/taskCoordinator.ts';
import { withTaskUsageContext } from '../lib/team/taskUsageContext.ts';
import { requestRunCancellation } from '../lib/agent/runLifecycle.ts';
import { processBirth, runOwnerAlive, warmProcessOwner } from '../lib/platform/processOwner.ts';
import { saveHarnessSettings } from '../lib/storage/harnessSettings.ts';
import { approveCodingAction, approveBotHandoff, pendingApprovals, expirePendingApprovals, UNATTENDED_APPROVAL_MS } from '../lib/tools/toolApprovals.ts';
import { getBot } from '../lib/team/bots.ts';
import { botIdentity } from '../lib/team/botTypes.ts';
import { createTask, tickTasks, settleTasks, stopScheduler, scheduledTasks } from '../lib/team/scheduledTasks.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { runNotice } from '../lib/review/reviewPresentation.ts';

const original = { ...process.env }, entries = [], cleanups = [];
// The native probe is asynchronous. Cold SQLite fixture setup on hosted ARM
// can occupy this process for >10s without servicing child I/O. Await the OS
// identity before that synchronous workload, rather than timing out a probe
// the fixture itself prevented from completing. Keep native identity assertions.
before(async () => { await warmProcessOwner(); });
afterEach(async () => {
  stopScheduler(); await settleTasks(); delete globalThis.sparkTaskStopped; delete globalThis.sparkTaskJobs;
  for (const entry of entries.splice(0)) { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); }
  delete globalThis.sparkBrowserRuns; delete globalThis.__sparkChatBrowser;
  for (const fn of cleanups.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { SPARK_CHAT_DB: join(temp.path, 'lifecycle.db'), SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_WORKSPACE: temp.path, AGENT_WRITER_WAIT_MS: '0', SPARK_TASK_MAX_ROUNDS: '4' });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, 'config.env');
  return temp.path;
}
function start(root, options = {}) {
  const conv = createConversation('Isolated lifecycle task'), entry = beginRun(conv.id, root, 'test', 'unused-model', 60, options); entries.push(entry);
  return { entry, conv, ctx: { runId: entry.run.id, conversationId: conv.id, workspace: root, signal: entry.controller.signal } };
}
function finish(entry, status = 'completed') { finishRun(entry.run.id, status); releaseWorkspaceWriter(entry.run.id); entry.dispose(); }
const contract = { objective: 'Write a real file', requirements: [{ requirement: 'Expected result', kind: 'artifact',
  checks: [{ kind: 'file_contains', target: 'result.txt', expected: 'Expected', description: 'File contents' }] }] };
const waitFor = async fn => { const end = Date.now() + 5000; while (!fn()) { if (Date.now() > end) throw new Error('Fixture wait expired'); await new Promise(resolve => setTimeout(resolve, 5)); } return fn(); };

test('workspace rejection preserves mutable criteria and verification; accepted real disk write freezes atomically', async () => {
  const root = setup(), owner = start(root), next = start(root);
  const verification = { passed: true, results: [], checkedAt: Date.now() };
  saveVerification(next.conv.id, verification); acquireWorkspaceWriter(owner.entry.run.id, root);
  await assert.rejects(executeTool('write_file', { path: 'result.txt', content: 'Expected' }, next.ctx), /Workspace busy/);
  assert.equal(taskContext(next.entry.run.id).actionsStarted, false);
  assert.deepEqual(getAgentState(next.conv.id).verification, verification);
  assert.equal(operationsForRun(next.entry.run.id).length, 0); assert.equal(existsSync(join(root, 'result.txt')), false);
  await executeTool('set_task_contract', contract, next.ctx);
  finish(owner.entry);
  await executeTool('write_file', { path: 'result.txt', content: 'Expected' }, next.ctx);
  assert.equal(readFileSync(join(root, 'result.txt'), 'utf8'), 'Expected');
  assert.equal(taskContext(next.entry.run.id).actionsStarted, true);
  assert.equal(operationsForRun(next.entry.run.id)[0].state, 'completed');
  assert.equal(getAgentState(next.conv.id).verification, null);
});

test('admission validation failure rolls back writer, intent and contract freeze together', async () => {
  const root = setup(), task = start(root); let invoked = false;
  await assert.rejects(runToolOperation('mcp_call', {}, task.entry.run.id, root, async () => { invoked = true; return { result: {} }; }, {
    admit: () => { markTaskAction(task.entry.run.id); throw new Error('Permission changed before admission'); },
  }), /Permission changed/);
  assert.equal(invoked, false); assert.equal(taskContext(task.entry.run.id).actionsStarted, false);
  assert.equal(operationsForRun(task.entry.run.id).length, 0);
  assert.equal(db().prepare('SELECT count(*) n FROM workspace_write_owners').get().n, 0);
});

test('durable cancellation fences effects even without a delivered AbortSignal and cannot be overwritten by final success', async () => {
  const root = setup(), parent = start(root), child = start(root, { parentRunId: parent.entry.run.id });
  requestRunCancellation(db(), parent.entry.run.id);
  assert.equal(parent.entry.controller.signal.aborted, false, 'Exercise durable intent independently of in-memory delivery');
  assert.ok(getRun(child.entry.run.id).cancel_requested);
  let called = false;
  await assert.rejects(runToolOperation('run_command', {}, child.entry.run.id, root, async () => { called = true; return { result: {} }; }), /Stopped/);
  assert.equal(called, false); assert.throws(() => reserveTaskRound(parent.entry.run.id), /Stopped/);
  finishRun(child.entry.run.id, 'completed'); finishRun(parent.entry.run.id, 'completed');
  assert.equal(getRun(parent.entry.run.id).status, 'stopped'); assert.equal(getRun(child.entry.run.id).status, 'stopped');
  closeDb(); assert.ok(getRun(parent.entry.run.id).cancel_requested, 'Cancellation survives actual SQLite reopen');
});

test('Stop immediately cancels descendant controllers and prevents a later child admission', () => {
  const root = setup(), parent = start(root), child = start(root, { parentRunId: parent.entry.run.id });
  stopRun(parent.entry.run.id);
  assert.equal(parent.entry.controller.signal.aborted, true); assert.equal(child.entry.controller.signal.aborted, true);
  assert.throws(() => start(root, { parentRunId: parent.entry.run.id }), /Stopped/);
});

test('Stop between committed admission and effect invocation records a definitive refusal, never an uncertain shell or MCP effect', async () => {
  const root = setup(), task = start(root); let invoked = false;
  const action = runToolOperation('mcp_call', { tool: 'fixture' }, task.entry.run.id, root,
    async () => { invoked = true; return { result: {} }; }, { signal: task.entry.controller.signal });
  stopRun(task.entry.run.id);
  await assert.rejects(action, /Stopped/);
  assert.equal(invoked, false); assert.equal(operationsForRun(task.entry.run.id)[0].state, 'failed');
  assert.equal(releaseWorkspaceWriter(task.entry.run.id), true);
});

test('image budget rejection has zero HTTP requests and no unknown local writer, preserving TaskBudgetError', async () => {
  const root = setup(); let requests = 0;
  const provider = await fakeProvider((_body, response) => { requests++; response.writeHead(500); response.end(); }); cleanups.push(() => provider.close());
  process.env.LLM_TEST_URL = provider.url; process.env.IMAGE_GENERATOR_ENDPOINT = 'test';
  const task = start(root);
  for (let n = 0; n < 4; n++) reserveTaskRound(task.entry.run.id);
  await assert.rejects(withTaskUsageContext(task.entry.run.id, () => executeTool('generate_image', { prompt: 'A tiny blue test image' }, task.ctx)), { name: 'TaskBudgetError' });
  const operation = operationsForRun(task.entry.run.id)[0];
  assert.equal(operation.state, 'failed'); assert.equal(operation.dispatch_state, 'not_dispatched'); assert.equal(operation.local_settled, 1);
  assert.equal(requests, 0); assert.equal(existsSync(join(root, 'images')), false);
  finish(task.entry, 'budget_exhausted');
  const next = start(root); await executeTool('write_file', { path: 'after.txt', content: 'Independent work' }, next.ctx);
  assert.equal(readFileSync(join(root, 'after.txt'), 'utf8'), 'Independent work');
});

for (const status of [401, 503]) test(`actual HTTP ${status} image response records remote disposition and permits independent local work`, async () => {
  const root = setup(); let requests = 0;
  const provider = await fakeProvider((_body, response) => { requests++; response.writeHead(status); response.end('Fixture rejection'); }); cleanups.push(() => provider.close());
  process.env.LLM_TEST_URL = provider.url; process.env.IMAGE_GENERATOR_ENDPOINT = 'test';
  const task = start(root); const args = { prompt: 'A tiny fixture' };
  await assert.rejects(executeTool('generate_image', args, task.ctx));
  const operation = operationsForRun(task.entry.run.id)[0];
  assert.equal(operation.state, status === 401 ? 'failed' : 'remote_outcome_unknown');
  assert.equal(operation.dispatch_state, status === 401 ? 'rejected' : 'dispatched_unknown'); assert.equal(operation.local_settled, 1);
  if (status === 503) await assert.rejects(executeTool('generate_image', args, task.ctx), /unknown outcome/);
  assert.equal(requests, 1); finish(task.entry, 'failed');
  const next = start(root); await executeTool('write_file', { path: 'after.txt', content: 'Independent work' }, next.ctx);
  assert.equal(readFileSync(join(root, 'after.txt'), 'utf8'), 'Independent work');
});

test('native process identity fences a reused own PID without mistaking it for another live app', async () => {
  const root = setup(), owner = await warmProcessOwner();
  assert.equal(owner.pid, process.pid); assert.ok(owner.instance);
  if (process.platform === 'win32' || process.platform === 'linux') assert.ok(owner.started, 'Native OS birth identity is available');
  assert.equal(runOwnerAlive({ owner_pid: owner.pid, owner_instance: owner.instance, owner_started: owner.started }), true);
  const task = start(root); task.entry.dispose();
  db().prepare("UPDATE runs SET owner_instance='previous-process-instance' WHERE id=?").run(task.entry.run.id);
  recoverInterruptedRuns();
  assert.equal(getRun(task.entry.run.id).status, 'interrupted');
  assert.equal(taskContext(task.entry.run.id).state, 'interrupted');
});

test('restart recovery retains an accepted Stop when the owning process disappeared before finalization', () => {
  const root = setup(), task = start(root);
  requestRunCancellation(db(), task.entry.run.id); task.entry.dispose();
  db().prepare("UPDATE runs SET owner_instance='exited-app-instance' WHERE id=?").run(task.entry.run.id);
  recoverInterruptedRuns();
  assert.equal(getRun(task.entry.run.id).status, 'stopped'); assert.ok(getRun(task.entry.run.id).cancel_requested);
  assert.equal(taskContext(task.entry.run.id).state, 'stopped');
});

test('foreign native process birth is inspected asynchronously and distinguishes a mismatched stored birth', async () => {
  setup();
  const child = spawn(process.execPath, ['-e', 'process.stdout.write("ready");setInterval(()=>{},1000)'], { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(async () => { if (child.exitCode === null) { const exited = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exited; } });
  await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('error', reject); });
  const started = await processBirth(child.pid); assert.ok(started);
  const previousOwner = { owner_pid: child.pid, owner_instance: 'previous-instance', owner_started: 'mismatched-birth' };
  assert.equal(runOwnerAlive(previousOwner), true, 'Unknown pending inspection is conservatively alive');
  await waitFor(() => !runOwnerAlive(previousOwner));
  assert.equal(runOwnerAlive({ ...previousOwner, owner_started: started }), true, 'The real live child remains owned');
});

test('scheduled Ask action expires from durable deadline without outside content, while interactive approval remains available', async () => {
  const root = setup(), scheduled = start(root), interactive = start(root);
  saveHarnessSettings({ approvalMode: 'ask' });
  db().prepare('INSERT INTO scheduled_tasks(id,name,prompt,workspace,endpoint,model,next_run,created) VALUES(?,?,?,?,?,?,?,?)').run('schedule', 'Fixture', 'Write file', root, 'test', 'unused', Date.now(), Date.now());
  db().prepare('INSERT INTO scheduled_task_runs VALUES (?,?)').run('schedule', scheduled.entry.run.id);
  const waiting = approveCodingAction('write_file', { path: 'scheduled.txt', content: 'Never written' }, scheduled.ctx, root);
  const rejected = assert.rejects(waiting, /Nobody answered/);
  const manual = approveCodingAction('write_file', { path: 'manual.txt', content: 'Wait for user' }, interactive.ctx, root);
  const manualStopped = assert.rejects(manual, /Stopped/);
  await waitFor(() => pendingApprovals(scheduled.conv.id).length && pendingApprovals(interactive.conv.id).length);
  expirePendingApprovals(Date.now() + UNATTENDED_APPROVAL_MS + 100);
  await rejected;
  assert.ok(getRun(scheduled.entry.run.id).cancel_requested); assert.equal(interactive.entry.controller.signal.aborted, false);
  assert.equal(existsSync(join(root, 'scheduled.txt')), false);
  stopRun(interactive.entry.run.id); await manualStopped;
});

test('scheduled consent shares the same durable expiry as scheduled tool approval', async () => {
  const root = setup(), task = start(root);
  db().prepare('INSERT INTO scheduled_tasks(id,name,prompt,workspace,endpoint,model,next_run,created) VALUES(?,?,?,?,?,?,?,?)').run('schedule', 'Fixture', 'Transfer', root, 'test', 'unused', Date.now(), Date.now());
  db().prepare('INSERT INTO scheduled_task_runs VALUES (?,?)').run('schedule', task.entry.run.id);
  const action = approveBotHandoff({ from: botIdentity(getBot()), to: botIdentity(getBot('coder')), reason: 'Finish the same task' }, task.ctx, root);
  const rejected = assert.rejects(action, /Nobody answered/);
  await waitFor(() => pendingApprovals(task.conv.id).length);
  expirePendingApprovals(Date.now() + UNATTENDED_APPROVAL_MS + 100);
  await rejected;
  assert.equal(pendingApprovals(task.conv.id).length, 0); assert.ok(getRun(task.entry.run.id).cancel_requested);
});

test('Stop arriving during asynchronous browser cleanup wins terminal CAS and receipt', async () => {
  const root = setup(), task = start(root);
  const provider = await fakeProvider((_body, response) => reply(response, { content: 'A plain fixture answer.' })); cleanups.push(() => provider.close());
  process.env.LLM_TEST_URL = provider.url;
  addMessage(task.conv.id, 'user', 'Answer briefly.', { runId: task.entry.run.id });
  let closing = false, release; const gate = new Promise(resolve => { release = resolve; });
  globalThis.sparkBrowserRuns = new Map([[task.entry.run.id, {}]]);
  globalThis.__sparkChatBrowser = { version: 1, close: async () => { closing = true; await gate; } };
  const pending = executeRun(task.entry);
  await waitFor(() => closing);
  stopRun(task.entry.run.id); release();
  const result = await pending;
  assert.equal(result.run.status, 'stopped'); assert.ok(result.run.cancel_requested);
  assert.equal(JSON.parse(getRun(task.entry.run.id).receipt).status, 'stopped');
  assert.equal(taskContext(task.entry.run.id).state, 'stopped');
});

test('after unattended Ask expires, the actual scheduler admits the next due task without executing the refused write', async () => {
  const root = setup(); let calls = 0;
  // Local HTTP fixture responses exercise scheduling deterministically; this is
  // not a live-model quality test and contacts no external provider.
  const provider = await fakeProvider((_body, response) => reply(response, ++calls === 1
    ? { calls: [{ name: 'write_file', args: { path: 'unapproved.txt', content: 'Must not be written' } }] }
    : { content: 'Second independent digest complete.' })); cleanups.push(() => provider.close());
  process.env.LLM_TEST_URL = provider.url; saveHarnessSettings({ approvalMode: 'ask' });
  const now = Date.now();
  const first = createTask({ name: 'Needs approval', prompt: 'Write a short note.', endpoint: 'test', model: 'fixture', next_run: now - 10, interval_minutes: 0, bot_id: 'coder' });
  const second = createTask({ name: 'Independent digest', prompt: 'Answer briefly.', endpoint: 'test', model: 'fixture', next_run: now, interval_minutes: 0, bot_id: 'researcher' });
  tickTasks(now);
  await waitFor(() => { const active = scheduledTasks().find(item => item.id === first.id)?.active_run; return active && pendingApprovals(getRun(active).conversation_id).length; });
  assert.equal(calls, 1);
  expirePendingApprovals(Date.now() + UNATTENDED_APPROVAL_MS + 100); await settleTasks();
  tickTasks(now + 1); await settleTasks();
  const firstRun = scheduledTasks().find(item => item.id === first.id).last_run;
  const secondRun = scheduledTasks().find(item => item.id === second.id).last_run;
  assert.equal(getRun(firstRun).status, 'stopped'); assert.equal(getRun(secondRun).status, 'completed');
  assert.equal(calls, 2); assert.equal(existsSync(join(root, 'unapproved.txt')), false);
});

// What the chat says of a run nobody answered (N8 of the owner's plan for persistent agents, 2026-12-15). Until then it
// said "Stopped", as for a run the user stopped, and what had happened was in the Tasks panel and a notification only.
// Both reasons here are the real ones: the scheduler's run after 15 minutes, a run a person started after a day.
test('a run that stopped because nobody answered its approval says so in its chat, and a run the user stopped reads as before', async () => {
  const root = setup();
  const provider = await fakeProvider((_body, response) => reply(response, { calls: [{ name: 'write_file', args: { path: 'unapproved.txt', content: 'Must not be written' } }] }));
  cleanups.push(() => provider.close());
  process.env.LLM_TEST_URL = provider.url; saveHarnessSettings({ approvalMode: 'ask' });
  const next = 'Continue starts it again from the saved progress as a run you started: the action then follows your approval mode, so it asks again in Ask and goes ahead in Auto unless it is one that always asks.';
  // A scheduled run: the scheduler starts it, and its card waits 15 minutes.
  const now = Date.now();
  const task = createTask({ name: 'Needs approval', prompt: 'Write a short note.', endpoint: 'test', model: 'fixture', next_run: now - 10, interval_minutes: 0, bot_id: 'coder' });
  tickTasks(now);
  await waitFor(() => { const active = scheduledTasks().find(item => item.id === task.id)?.active_run; return active && pendingApprovals(getRun(active).conversation_id).length; });
  expirePendingApprovals(Date.now() + UNATTENDED_APPROVAL_MS + 100); await settleTasks();
  const scheduled = getRun(scheduledTasks().find(item => item.id === task.id).last_run);
  assert.equal(scheduled.status, 'stopped');
  assert.deepEqual(runNotice(scheduled), { tone: 'warning', title: 'Nobody answered its approval',
    message: `This scheduled run asked for your approval and stopped after 15 minutes without that action, so that other scheduled tasks could run. ${next}` });
  // A run a person started: its card waits a day.
  const own = start(root);
  addMessage(own.conv.id, 'user', 'Write a short note.', { runId: own.entry.run.id });
  const running = executeRun(own.entry);
  await waitFor(() => pendingApprovals(own.conv.id).length);
  expirePendingApprovals(Date.now() + 24 * 3_600_000 + 100);
  const ended = getRun((await running).run.id);
  assert.equal(ended.status, 'stopped');
  assert.deepEqual(runNotice(ended), { tone: 'warning', title: 'Nobody answered its approval',
    message: `This run asked for your approval and stopped after 24 hours without that action. ${next}` });
  // A run the user stopped is not that, whatever its reason says.
  const stopped = start(root);
  finishRun(stopped.entry.run.id, 'stopped', 'Stopped by the user.');
  assert.deepEqual(runNotice(getRun(stopped.entry.run.id)), { tone: 'neutral', title: 'Stopped', message: 'You can continue from the saved progress.' });
  assert.equal(existsSync(join(root, 'unapproved.txt')), false);
});
