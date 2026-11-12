import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempWorkspace, fakeProvider, reply, useProvider, jevAnswers } from './helpers.mjs';
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getConversation, listMessages, listRuns, setSetting } from '../lib/storage/db.ts';
import { getBot } from '../lib/team/bots.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { codingTask } from '../lib/team/codingOrchestrationState.ts';
import { codingRoute } from '../lib/team/codingRouteContext.ts';
import { taskContext, recordTaskContract } from '../lib/team/taskCoordinator.ts';
import { defineContract } from '../lib/harness/contract.ts';
import { automaticTaskRoute } from '../lib/team/taskRouting.ts';
import { isTaskContinuationRequest } from '../lib/agent/taskContinuationRequest.ts';
import { POST as chat } from '../app/api/chat/route.ts';

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn(); closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const req = body => new Request('http://localhost/api/chat', { method: 'POST', headers: { origin: 'http://localhost', 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function setup() {
  const tmp = tempWorkspace(); cleanups.push(() => { closeDb(); tmp.cleanup(); });
  const provider = await fakeProvider((body, response) => {
    if (body.questions) return response.end(JSON.stringify(jevAnswers(body, { task_route: body.state.bots.find(bot => bot.name === 'Mia').code_option })));
    reply(response, { content: 'This fixture leaves implementation unfinished.' });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: tmp.path, SPARK_AGENT_HOME: join(tmp.path, 'agent'), LLM_MAX_ROUNDS: '1' });
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(tmp.path, 'config.env'), TYPESAFE_ENABLED: 'true', TYPESAFE_API_KEY: 'isolated-fixture', TYPESAFE_BASE_URL: provider.url });
  const base = getBot(), roles = [{ id: 'spark', name: 'Spark', description: 'Coordinates and reviews implementation.' }, { id: 'mia', name: 'Mia', description: 'Implements working applications.' }, { id: 'artist', name: 'Picaso', description: 'Creates illustrations.' }];
  setSetting('bot_profiles', JSON.stringify(roles.map(role => ({ ...base, ...role, endpoint: 'test', model: `${role.id}-model`, teammates: roles.filter(other => other.id !== role.id).map(other => other.id) }))));
  return { tmp, provider };
}
test('a coordinator can add a coding team without losing its earlier brief or changing ownership', async () => {
  const { provider } = await setup(), conversation = createConversation('Planning', 'spark');
  addMessage(conversation.id, 'user', 'StavSpis is a project checklist app. Use a local HTML prototype.');
  const request = 'ok, zvol si team a dejte mi prvni prototyp';
  const route = await automaticTaskRoute({ botId: 'spark', conversationId: conversation.id, message: request });
  assert.deepEqual(route.coding, { orchestratorBotId: 'spark', workerBotId: 'mia' });
  assert.equal(codingRoute(conversation.id), undefined, 'Classification does not mutate routing');
  assert.match(provider.requests[0].questions.task_route.instructions, /existing chat and full history/);
  const response = await chat(req({ conversationId: conversation.id, codingTask: true, codingMode: 'automatic', codingWorkerBotId: 'mia', message: { content: request } }));
  assert.equal(response.status, 200, await response.clone().text()); await response.text();
  assert.equal(getConversation(conversation.id).bot_id, 'spark');
  assert.equal(codingRoute(conversation.id).worker_bot_id, 'mia');
  assert.equal(codingTask(listRuns(conversation.id).at(-1).id).workerBotId, 'mia');
  assert.match(JSON.stringify(provider.requests.filter(body => body.stream)), /StavSpis is a project checklist app/);
  assert.equal(listMessages(conversation.id).filter(row => row.role === 'user').length, 2);
});
test('an in-place coding request cannot transfer another owner or use a disallowed teammate', async () => {
  const { provider } = await setup();
  for (const [bot, worker] of [['artist', 'mia'], ['spark', 'missing'], ['spark', 'spark']]) {
    const conversation = createConversation('Private', bot); addMessage(conversation.id, 'user', 'Private context');
    const response = await chat(req({ conversationId: conversation.id, codingTask: true, codingMode: 'automatic', codingWorkerBotId: worker, message: { content: 'Build it' } }));
    assert.equal(response.status, 400); assert.equal(listRuns(conversation.id).length, 0); assert.equal(codingRoute(conversation.id), undefined);
  }
  assert.equal(provider.requests.length, 0);
});
test('a typed standalone continuation keeps the prior task, objective and frozen contract', async () => {
  const { tmp } = await setup(), conversation = createConversation('Existing task', 'spark');
  const entry = beginRun(conversation.id, tmp.path, 'test', 'spark-model');
  addMessage(conversation.id, 'user', 'Implement project opening and checklist persistence.', { runId: entry.run.id });
  const contract = defineContract({ objective: 'Working project checklist', requirements: [{ requirement: 'Project app exists', kind: 'artifact',
    checks: [{ kind: 'file_exists', target: 'index.html', description: 'Project app exists' }] }] }, null, { runId: entry.run.id, policy: { allowCommands: true }, frozen: false }).contract;
  recordTaskContract(entry.run.id, contract);
  const before = taskContext(entry.run.id);
  finishRun(entry.run.id, 'needs_review', 'One check remains'); entry.dispose();
  const response = await chat(req({ conversationId: conversation.id, resume: false, message: { content: 'ok, muzes pokracovat' } }));
  assert.equal(response.status, 200, await response.clone().text()); await response.text();
  const after = taskContext(listRuns(conversation.id).at(-1).id);
  assert.equal(after.taskId, before.taskId); assert.equal(after.previousRunId, entry.run.id); assert.equal(after.attempt, 2);
  assert.equal(after.objective, before.objective); assert.equal(after.contractVersion, before.contractVersion);
  assert.deepEqual(getAgentState(conversation.id).contract, contract);
});
test('only standalone continuation instructions reuse the task', () => {
  for (const value of ['ok, muzes pokracovat', 'Pokračuj.', 'Please continue', 'Can you resume the task?', 'OK, pokračuj dál']) assert.equal(isTaskContinuationRequest(value), true, value);
  for (const value of ['ok', 'yes', 'continue with a different project', 'do not continue', 'explain continue', '"continue"', 'pokračuj a změň zadání', 'Create a continue button']) assert.equal(isTaskContinuationRequest(value), false, value);
});
