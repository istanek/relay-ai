import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempWorkspace } from './helpers.mjs';
import { addMessage, closeDb, createConversation, finishRun, getAgentState, setSetting } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { getBot } from '../lib/team/bots.ts';
import { recordRunArtifacts } from '../lib/review/artifactRegistry.ts';
import { recordTaskContract, reserveTaskRound, taskContext, taskEvents } from '../lib/team/taskCoordinator.ts';
import { codingTask, pinCodingConfig, prepareCodingConfig, recoverStalledCodingContinuation } from '../lib/team/codingOrchestrationState.ts';
import { INSPECTION_STALL_REASON } from '../lib/agent/runProgress.ts';

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup({ error = INSPECTION_STALL_REASON, resume = true, status = 'needs_review', project = true, source = true, botChanges = {}, contract } = {}) {
  const tmp = tempWorkspace(); cleanups.push(() => { closeDb(); tmp.cleanup(); });
  Object.assign(process.env, { SPARK_CHAT_DB: join(tmp.path, 'profile.db'), SPARK_AGENT_HOME: join(tmp.path, 'agent'),
    SPARK_CHAT_CONFIG_FILE: join(tmp.path, 'config.env'), LLM_ENDPOINTS: 'test', LLM_TEST_URL: 'http://127.0.0.1:19991/v1', LLM_TEST_TYPE: 'openai', SPARK_TASK_MAX_ROUNDS: '80' });
  assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, 'Electron tests require the actual Node distribution for project npm checks');
  setSetting('development.node', process.env.SPARK_TEST_NODE || process.execPath);
  const bot = { ...getBot('coder'), ...botChanges, endpoint: 'test', model: 'saved-preference' };
  setSetting('bot_profiles', JSON.stringify([bot]));
  writeFileSync(join(tmp.path, 'index.cjs'), 'module.exports = 1;\n');
  if (project) writeFileSync(join(tmp.path, 'package.json'), JSON.stringify({ scripts: { test: 'node index.cjs' } }));
  const chat = createConversation('Continue implementation', bot.id);
  const old = beginRun(chat.id, tmp.path, 'test', 'selected-model'); cleanups.push(old.dispose);
  addMessage(chat.id, 'user', 'Implement and verify the original project.', { runId: old.run.id });
  if (contract) recordTaskContract(old.run.id, { objective: 'Original scope', scope: ['index.cjs'], acceptance: ['Actual behavior'],
    constraints: [], decisions: [], risks: [], checks: contract, runId: old.run.id });
  if (source) recordRunArtifacts(old.run.id, tmp.path, ['index.cjs'], 'edit_file');
  reserveTaskRound(old.run.id);
  addMessage(chat.id, 'tool', JSON.stringify({ steps: [{ step: 'Implement behavior', status: 'in_progress' }, { step: 'Verify', status: 'pending' }] }),
    { name: 'update_plan', runId: old.run.id, state: 'done' });
  finishRun(old.run.id, status, error);
  old.dispose();
  const current = beginRun(chat.id, tmp.path, 'test', 'selected-model', undefined, { resume }); cleanups.push(current.dispose);
  addMessage(chat.id, 'user', 'Continue the previous task.', { runId: current.run.id });
  return { chat, old, current, bot, root: tmp.path };
}
test('explicit continuation of a stalled implementation uses serial contexts for the same bot and selected model', () => {
  const { current, chat, bot } = setup({ error: INSPECTION_STALL_REASON + ' The plan has unfinished steps.' });
  const before = taskContext(current.run.id), state = getAgentState(chat.id);
  assert.equal(recoverStalledCodingContinuation(current.run.id), true);
  const after = taskContext(current.run.id), pinned = codingTask(current.run.id);
  for (const key of ['taskId', 'attempt', 'ownerBotId', 'roundLimit', 'roundsUsed', 'contractVersion', 'actionsStarted']) assert.equal(after[key], before[key], key);
  assert.equal(pinned.workerBotId, bot.id); assert.equal(pinned.orchestratorBotId, bot.id);
  assert.equal(pinned.model, 'selected-model'); assert.equal(pinned.endpoint, 'test');
  assert.deepEqual(pinned.worker, bot); assert.equal(pinned.repairPolicy, 'budget');
  assert.deepEqual(getAgentState(chat.id), state);
  assert.equal(recoverStalledCodingContinuation(current.run.id), false);
  assert.equal(taskEvents(current.run.id).filter(event => event.type === 'coding_continuation_recovered').length, 1);
});
for (const [name, options] of Object.entries({
  'new task': { resume: false }, 'unrelated failure': { error: 'Provider unavailable' }, 'cancelled task': { status: 'stopped' },
  'no project': { project: false }, 'no recorded implementation': { source: false },
  'read-only bot': { botChanges: { tools: ['read_file', 'set_task_contract', 'verify_task'] } },
  'protected bot': { botChanges: { computerAccess: { commands: 'ask', readFolders: [] } } },
  'existing executable criteria': { contract: [{ kind: 'command', target: 'node index.cjs', description: 'Run the original check' }] },
})) test(`bounded continuation preserves direct execution for ${name}`, () => {
  const { current, chat } = setup(options), before = getAgentState(chat.id);
  assert.equal(recoverStalledCodingContinuation(current.run.id), false);
  assert.equal(codingTask(current.run.id), null); assert.deepEqual(getAgentState(chat.id), before);
});
test('existing frozen structured criteria and existing coding configurations are never replaced', () => {
  const { current, chat, bot } = setup({ contract: [{ kind: 'file_exists', target: 'index.cjs', description: 'Original deliverable' }] });
  const contract = getAgentState(chat.id).contract;
  assert.equal(recoverStalledCodingContinuation(current.run.id), true);
  assert.deepEqual(getAgentState(chat.id).contract, contract);
  finishRun(current.run.id, 'stopped'); current.dispose();
  const next = beginRun(chat.id, current.run.workspace, 'test', 'selected-model'); cleanups.push(next.dispose);
  pinCodingConfig(next.run.id, prepareCodingConfig({ orchestratorBotId: bot.id, workerBotId: bot.id, maxRepairs: 0, autoRouting: false }));
  const pinned = codingTask(next.run.id);
  assert.equal(recoverStalledCodingContinuation(next.run.id), false); assert.deepEqual(codingTask(next.run.id), pinned);
});
