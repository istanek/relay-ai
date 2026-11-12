import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { RunProgress } from '../lib/agent/runProgress.ts';
import { attemptToolRounds } from '../lib/agent/runBudget.ts';
import { harnessSettings } from '../lib/storage/harnessSettings.ts';
import { addMessage, closeDb, createConversation, db, finishRun, getRun, listMessages, setSetting } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { runChat } from '../lib/agent/llm.ts';
import { taskContext } from '../lib/team/taskCoordinator.ts';
import { withTaskUsageContext, withTaskUsagePhase } from '../lib/team/taskUsageContext.ts';
import { resolveEndpoint, streamTurn } from '../lib/models/provider.ts';
import { writeGoogleCredential } from '../lib/integrations/googleCredentialStore.ts';
import { GOOGLE_SERVICE_SCOPES } from '../lib/integrations/googleWorkspaceTypes.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const cleanups = [], originalEnv = { ...process.env }, originalFetch = globalThis.fetch;
afterEach(async () => {
  globalThis.fetch = originalFetch;
  await globalThis.__sparkChatStopGoogle?.();
  delete globalThis.__sparkChatGoogleSecureStorage;
  delete globalThis.__sparkChatGoogleRuntimes;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
const message = id => ({ id, threadId: `thread-${id}`, subject: `Subject ${id}`, from: 'sender@example.test', date: '2026-09-22', snippet: `Snippet ${id}`, labels: ['INBOX'] });
const envelope = (messages, extra = {}, account = 'fixture') => ({ sourceAccount: account, service: 'gmail', data: { accountId: account, messages, ...extra } });
const observe = (tracker, messages, extra = {}, name = 'gmail_search') => tracker.observe(name, { query: extra.query, account_id: 'fixture' }, envelope(messages, extra), 'done');

test('Gmail repeated result sets do not gain progress from queries, estimates, cursors or ordering', () => {
  const tracker = new RunProgress(), messages = Array.from({ length: 12 }, (_, n) => message(`m${n}`));
  assert.equal(observe(tracker, messages).fresh, true);
  let warnings = 0, measured;
  for (let n = 0; n < 7; n++) {
    measured = observe(tracker, n % 2 ? [...messages].reverse() : messages.slice(0, 7), { query: `newer_than:12h subject:alternative${n}`, nextPageToken: `cursor-${n}`, resultSizeEstimate: 100 + n });
    warnings += Number(measured.warning);
    tracker.correctionDelivered();
  }
  assert.equal(warnings, 1); assert.equal(measured.stop, true);
  assert.match(tracker.instruction(), /source links and precise coverage/);
});

test('new Gmail pages, bodies, changed source content and separate accounts remain genuine evidence', () => {
  const tracker = new RunProgress();
  for (let n = 0; n < 35; n++) assert.equal(observe(tracker, [message(`m${n}`)], { nextPageToken: `page-${n}` }).fresh, true);
  assert.equal(observe(tracker, [{ ...message('m0'), text: 'Actual full message body', truncated: false }], {}, 'gmail_read_messages').fresh, true);
  assert.equal(observe(tracker, [{ ...message('m0'), text: 'Actual full message body', truncated: false }], {}, 'gmail_read_thread').fresh, false);
  assert.equal(observe(tracker, [{ ...message('m0'), text: 'Changed actual body', truncated: false }], {}, 'gmail_read_thread').fresh, true);
  assert.equal(tracker.observe('gmail_search', {}, envelope([message('m0')], {}, 'another-account'), 'done').fresh, true);
  assert.equal(tracker.instruction(), '');
});

test('Gmail archive recall deduplicates stable source fields across changing handles and shifted UTF8 pages', () => {
  const tracker = new RunProgress();
  const messages = Array.from({ length: 12 }, (_, n) => ({ ...message(`m${n}`), snippet: `Žluťoučký ${n} ` + 'data '.repeat(180) }));
  function pages(handle, records, query) {
    const payload = JSON.stringify(envelope(records, { query, resultSizeEstimate: query.length }));
    tracker.registerArchive(handle, 'gmail_search', payload);
    const bytes = Buffer.from(payload), output = [];
    for (let offset = 0; offset < bytes.length; offset += 4096) {
      let start = offset, end = Math.min(bytes.length, offset + 4096);
      while (start > 0 && (bytes[start] & 0xc0) === 0x80) start--;
      while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
      output.push({ handle, tool: 'gmail_search', page: output.length + 1, text: bytes.subarray(start, end).toString('utf8') });
    }
    return output;
  }
  for (const page of pages('first', messages, 'newer_than:12h')) assert.equal(tracker.observe('obs_recall', {}, page, 'done').fresh, true);
  for (const page of pages('second', messages.slice(2).reverse(), 'new query with different wrapper length')) assert.equal(tracker.observe('obs_recall', {}, page, 'done').fresh, false);
  assert.equal(tracker.observe('obs_recall', {}, pages('new', [{ ...message('m-new'), text: 'Previously unseen source body' }], 'new query')[0], 'done').fresh, true);
});

test('Auto action rounds follow the shared allowance while preserving explicit user and worker caps', () => {
  useProvider('http://127.0.0.1:1/v1'); delete process.env.LLM_MAX_ROUNDS;
  assert.equal(harnessSettings().maxRounds, 0);
  assert.equal(attemptToolRounds(0, 80), 79);
  assert.equal(attemptToolRounds(0, 15), 14);
  assert.equal(attemptToolRounds(0, 1), 0);
  assert.equal(attemptToolRounds(0), 20);
  assert.equal(attemptToolRounds(7, 80), 7);
  assert.equal(attemptToolRounds(100, 4), 3);
  assert.equal(attemptToolRounds(0, 80, 6), 6);
  setSetting('harness.settings', JSON.stringify({ maxRounds: 20 }));
  assert.equal(harnessSettings().maxRounds, 20, 'Do not silently migrate a saved explicit cap');
});

async function fixture(handler, { cap = 80, rounds = 0, google = false } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { SPARK_TASK_MAX_ROUNDS: String(cap), LLM_MAX_ROUNDS: String(rounds) });
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env') });
  if (google) {
    const account = { id: 'fixture', subject: 'fixture-subject', email: 'fixture@example.test', grantedScopes: GOOGLE_SERVICE_SCOPES.gmail,
      enabledServices: ['gmail'], grants: [{ botId: 'spark', services: ['gmail'] }], calendarIds: [], status: 'connected', connectedAt: Date.now(), updatedAt: Date.now() };
    setSetting('google_workspace.v1', JSON.stringify({ clientId: 'fixture.apps.googleusercontent.com', accounts: [account] }));
    const values = new Map();
    globalThis.__sparkChatGoogleSecureStorage = { isAvailable: () => true, encrypt: value => { const key = `fixture-${values.size}`; values.set(key, value); return key; }, decrypt: key => values.get(key) };
    writeGoogleCredential(account.id, { accessToken: 'fixture-token', refreshToken: 'fixture-refresh', expiresAt: Date.now() + 3600000 });
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === '127.0.0.1') return originalFetch(input, init);
      assert.equal(url.hostname, 'gmail.googleapis.com', 'No external endpoint is contacted in this test');
      if (url.pathname.endsWith('/messages')) return Response.json({ messages: [{ id: 'm1', threadId: 't1' }], resultSizeEstimate: 201 });
      assert.ok(url.pathname.endsWith('/messages/m1'));
      return Response.json({ id: 'm1', threadId: 't1', snippet: 'A verified overnight update.', labelIds: ['INBOX'], payload: { headers: [{ name: 'Subject', value: 'Fixture update' }, { name: 'From', value: 'sender@example.test' }] } });
    };
  }
  const conversation = createConversation('Bounded Gmail fixture', 'spark');
  const entry = beginRun(conversation.id, temp.path, 'test', 'test-model');
  cleanups.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  addMessage(conversation.id, 'user', google ? 'Summarize the overnight email. Preserve evidence and state coverage.' : 'Inspect the workspace and summarize verified results.', { runId: entry.run.id });
  return { temp, provider, entry, conversation, run: () => runChat(conversation.id, () => {}, { runId: entry.run.id, workspace: temp.path, endpoint: 'test', model: 'test-model' }) };
}

test('runtime detects Gmail query churn and makes one grounded closing answer with evidence still present', async () => {
  let closing = 0;
  const { provider, conversation, run } = await fixture((body, response, n) => {
    if (!body.tools) {
      closing++;
      const last = body.messages.at(-1).content;
      assert.match(last, /8 tool attempts were recorded/);
      assert.match(last, /precise coverage/);
      assert.ok(body.messages.some(message => message.role === 'tool' && message.content.includes('A verified overnight update.')));
      return reply(response, { content: 'One retrieved email reports an overnight update. Only its subject and snippet were reviewed; full message content was not read. [Source](https://mail.google.com/mail/u/?authuser=fixture%40example.test#all/t1). Repeated searches added no new evidence.' });
    }
    reply(response, { calls: [{ name: 'gmail_search', args: { account_id: 'fixture', query: `newer_than:12h subject:variant${n}`, limit: 12 } }] });
  }, { google: true });
  const outcome = await run();
  assert.equal(outcome.status, 'needs_review'); assert.equal(closing, 1);
  assert.equal(outcome.stats.toolCalls, 8); assert.equal(provider.requests.length, 9);
  const answer = listMessages(conversation.id).filter(message => message.role === 'assistant' && message.content).at(-1);
  assert.match(answer.content, /Only its subject and snippet/); assert.doesNotMatch(answer.content, /no tools were used/i);
});

test('shared last request closes after one successful tool and Continue cannot reset it', async () => {
  const { provider, entry, run } = await fixture((body, response) => body.tools
    ? reply(response, { calls: [{ name: 'list_files', args: { path: '.' } }] })
    : reply(response, { content: 'The workspace listing was retrieved. The shared allowance is now used; no further work was performed.' }), { cap: 2 });
  const outcome = await run();
  assert.equal(outcome.status, 'budget_exhausted'); assert.equal(provider.requests.length, 2);
  assert.equal(outcome.stats.toolCalls, 1); assert.equal(taskContext(entry.run.id).roundsRemaining, 0);
  assert.deepEqual(db().prepare('SELECT purpose FROM task_usage ORDER BY rowid').all().map(row => row.purpose), ['chat', 'closing_summary']);
  finishRun(entry.run.id, outcome.status, outcome.reason); entry.dispose();
  const next = beginRun(entry.run.conversation_id, entry.run.workspace, 'test', 'test-model', undefined, { resume: true });
  try {
    await assert.rejects(runChat(entry.run.conversation_id, () => {}, { runId: next.run.id, workspace: entry.run.workspace, endpoint: 'test', model: 'test-model', resume: true }), /shared limit of 2/);
    assert.equal(provider.requests.length, 2);
  } finally { finishRun(next.run.id, 'budget_exhausted'); next.dispose(); }
});

test('transport retry preserves the last shared request for closing rather than spending it on another failed action', async () => {
  const { provider, entry, run } = await fixture((body, response) => {
    if (body.tools) { response.writeHead(503, { 'retry-after': '0.1' }); response.end('Temporary provider failure'); }
    else reply(response, { content: 'The provider failed before any tool ran. No workspace evidence was retrieved.' });
  }, { cap: 2 });
  const outcome = await run();
  assert.equal(outcome.status, 'budget_exhausted'); assert.equal(outcome.stats.toolCalls, 0);
  assert.equal(provider.requests.length, 2); assert.equal(taskContext(entry.run.id).roundsUsed, 2);
  assert.deepEqual(db().prepare('SELECT purpose,error FROM task_usage ORDER BY rowid').all().map(row => ({ ...row })), [
    { purpose: 'chat', error: 'HTTP 503' }, { purpose: 'closing_summary', error: '' },
  ]);
});

test('explicit attempt cap stops while accurately leaving a larger shared task allowance', async () => {
  const { provider, entry, run } = await fixture((body, response) => body.tools
    ? reply(response, { calls: [{ name: 'list_files', args: { path: '.' } }] })
    : reply(response, { content: 'The listing was retrieved. This attempt reached its configured one-round limit.' }), { cap: 80, rounds: 1 });
  const outcome = await run();
  assert.equal(outcome.status, 'budget_exhausted'); assert.match(outcome.reason, /attempt's limit of 1 tool rounds/);
  assert.equal(provider.requests.length, 2); assert.equal(taskContext(entry.run.id).roundsRemaining, 78);
});

test('the final allowed batch preserves every call and one closing answer while the explicit round limit takes precedence', async () => {
  const { provider, conversation, run } = await fixture((body, response) => body.tools
    ? reply(response, { calls: Array.from({ length: 10 }, (_, n) => ({ name: 'gmail_search', args: { account_id: 'fixture', query: `newer_than:12h variant${n}`, limit: 12 } })) })
    : reply(response, { content: 'One source snippet was retrieved. Repeated searches added no evidence; full bodies have not been reviewed.' }), { rounds: 2, google: true });
  const outcome = await run();
  assert.equal(outcome.status, 'budget_exhausted'); assert.match(outcome.reason, /attempt's limit of 2 tool rounds/);
  assert.equal(provider.requests.length, 3);
  assert.equal(outcome.stats.toolCalls, 20, 'The original and corrected finite batches execute before committing stagnation');
  const messages = listMessages(conversation.id), calls = messages.filter(row => row.tool_calls).flatMap(row => JSON.parse(row.tool_calls));
  const results = messages.filter(row => row.role === 'tool');
  assert.equal(calls.length, 20); assert.equal(results.length, 20);
  for (const call of calls) assert.equal(results.filter(row => row.tool_call_id === call.id).length, 1);
  assert.equal(results.filter(row => row.state === 'error').length, 0);
  assert.equal(messages.filter(row => row.role === 'assistant' && row.content).length, 1);
});

test('Stop before closing prevents another provider request and leaves the reserved slot untouched', async () => {
  const { provider, entry, conversation, temp } = await fixture((_body, response) => reply(response, { calls: [{ name: 'list_files', args: { path: '.' } }] }), { cap: 2 });
  await assert.rejects(runChat(conversation.id, event => {
    if (event.type === 'stage' && event.state === 'done') entry.controller.abort(new DOMException('Stopped by fixture', 'AbortError'));
  }, { runId: entry.run.id, workspace: temp.path, endpoint: 'test', model: 'test-model', signal: entry.controller.signal }), /Stopped by fixture/);
  assert.equal(provider.requests.length, 1); assert.equal(taskContext(entry.run.id).roundsRemaining, 1);
});

test('a consultation cannot spend the parent closing reservation even in its own closing phase', async () => {
  const { provider, entry, temp } = await fixture((_body, response) => reply(response, { content: 'Actual bounded response' }), { cap: 2 });
  const childConversation = createConversation('Read-only consultation', 'spark');
  const child = beginRun(childConversation.id, temp.path, 'test', 'test-model', undefined, { parentRunId: entry.run.id });
  const cfg = { endpoint: resolveEndpoint('test'), model: 'test-model', maxTokens: 512, temperature: 0, enableThinking: false };
  const turn = () => streamTurn([{ role: 'user', content: 'Summarize available evidence.' }], cfg, { onDelta() {}, onThinking() {}, useTools: false });
  try {
    await withTaskUsageContext(child.run.id, turn, true);
    await assert.rejects(withTaskUsageContext(child.run.id, () => withTaskUsagePhase('closing_summary', turn), true), error => error.name === 'TaskBudgetError' && error.closingReserved === true);
    assert.equal(provider.requests.length, 1); assert.equal(taskContext(entry.run.id).roundsRemaining, 1);
    await withTaskUsageContext(entry.run.id, () => withTaskUsagePhase('closing_summary', turn), true);
    assert.equal(provider.requests.length, 2); assert.equal(taskContext(entry.run.id).roundsRemaining, 0);
  } finally { finishRun(child.run.id, 'budget_exhausted'); child.dispose(); }
});
