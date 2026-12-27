// Run with node --experimental-strip-types --import ./tests/register.mjs tests/live-long-loop.mjs [loopback-url model].
// Without arguments, the scripted provider follows the last visible pointer and tests transport only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fakeProvider, reply, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, getAgentState, listMessages } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeRun } from '../lib/agent/execution.ts';
import { getBot, saveBot } from '../lib/team/bots.ts';

const refusals = process.argv[2] === '--refusals';
const [url, model = 'test-model'] = refusals ? [] : process.argv.slice(2);
if (url) assert.equal(new URL(url).hostname, '127.0.0.1');
const extended = Boolean(url && process.argv.includes('--extended'));
const count = extended ? 300 : url ? 210 : 320;
const output = resolve('out/long-loop');
mkdirSync(output, { recursive: true });
const profile = mkdtempSync(join(output, url ? 'live-' : 'scripted-')), root = join(profile, 'workspace');
mkdirSync(root);
console.log(profile);
const digest = i => createHash('sha256').update((extended ? 'records-v2-' : 'relay-trail-') + i).digest('hex').slice(0, 8);
const paths = Array.from({ length: count }, (_, i) => i ? digest(i) + '.txt' : extended ? 'index.txt' : 'start.txt');
assert.equal(new Set(paths).size, count);
const markers = extended ? new Map([[12, 'AMBER'], [80, 'PINE'], [161, 'CLOUD'], [272, 'SILK']])
  : new Map([[0, 'MINT'], [Math.floor(count / 2), 'RIVER'], [count - 1, 'ONYX']]);
const [label, link, terminal] = extended ? ['STAMP', 'REF', 'FINISHED'] : ['MARK', 'NEXT', 'END'];
for (const [index, path] of paths.entries()) {
  const mark = markers.has(index) ? label + ' ' + markers.get(index) + '\n' : '';
  writeFileSync(join(root, path), mark + (paths[index + 1] ? link + ' ' + paths[index + 1] : terminal));
}

// Optional fault injection after the last real read exercises closure under pressure.
let first = true, revisions = 0, contractSent = false;
const scripted = url ? undefined : await fakeProvider((body, response) => {
  if (!body.tools?.length) return reply(response, { content: 'Verification remains incomplete.' });
  const last = body.messages.findLast(message => message.role === 'tool');
  const text = JSON.stringify(last?.content ?? '');
  const path = first ? 'start.txt' : /NEXT ([0-9a-f]{8}\.txt)/.exec(text)?.[1];
  first = false;
  if (path) return reply(response, { calls: [{ name: 'read_file', args: { path } }] });
  if (refusals && (contractSent || text.includes('END'))) {
    if (!contractSent) {
      contractSent = true;
      return reply(response, { calls: [{ name: 'set_task_contract', args: { objective: 'Verify the final record',
        requirements: [{ kind: 'artifact', requirement: 'The last file contains END', checks: [] }] } }] });
    }
    revisions++;
    return reply(response, { calls: [{ name: 'revise_checks', args: { checks: [
      { description: 'Attempt ' + revisions, kind: 'file_contains', target: paths.at(-1), expected: 'END' },
    ] } }] });
  }
  reply(response, { content: text.includes('END') ? 'END' : 'Lost pointer' });
});
useProvider(url ?? scripted.url, {
  SPARK_CHAT_DB: join(profile, 'relay.db'), SPARK_AGENT_HOME: join(profile, 'home'), AGENT_WORKSPACE: root, SPARK_MCP_HIDDEN: '*',
  LLM_MODEL: model, LLM_MAX_TOKENS: '512', LLM_CONTEXT_TOKENS: '16384', LLM_MAX_ROUNDS: '0',
  SPARK_TASK_MAX_ROUNDS: String(count + 50), AGENT_MAX_RUN_SECONDS: '2700',
});
process.env.SPARK_CHAT_CONFIG_FILE = join(profile, 'config.env');
const { avatarImage, ...bot } = getBot('spark');
const tools = ['read_file', 'update_plan'];
if (refusals) tools.push('set_task_contract', 'revise_checks', 'verify_task');
saveBot({ ...bot, tools, teammates: [], handoffs: false });
const chat = createConversation('Long pointer chain', 'spark'), entry = beginRun(chat.id, root, 'test', model, 2700);
const prompt = extended
  ? 'Open index.txt, then follow each REF path using read_file until FINISHED. Collect every STAMP code. '
    + 'Do not narrate. At the end return only the four STAMP codes in order separated by spaces.'
  : 'Read start.txt, then follow every NEXT filename in order using read_file, one file per call, until END. '
  + 'Keep going without asking or narrating. ' + (url
    ? 'Remember each MARK word. You may use update_plan as a running note. At END return only the three MARK words in order separated by spaces.'
    : refusals ? 'At END verify that the last file contains END.' : 'At END return only END.');
addMessage(chat.id, 'user', prompt, { runId: entry.run.id });
const started = Date.now(), steps = new Map();
function sample() {
  const record = getAgentState(chat.id).compaction;
  if (!record?.atRequest || steps.has(record.atRequest) || !(record.packed || record.omitted)) return;
  const { atRequest, limit, beforeTokens, afterTokens, packed, omitted, memory } = record;
  steps.set(atRequest, { atRequest, limit, beforeTokens, afterTokens, packed, omitted, memory });
  console.log('Compacted', atRequest, beforeTokens, afterTokens);
}
try {
  const { run, answer } = await executeRun(entry, event => { if (event.type === 'stage') sample(); });
  sample();
  const calls = listMessages(chat.id).filter(row => row.role === 'tool');
  const reads = calls.filter(row => row.name === 'read_file' && row.state === 'done').map(row => JSON.parse(row.content).path);
  const ordered = [...new Set(reads)];
  const result = { model, count, prompt, status: run.status, error: run.error, answer, elapsedMs: Date.now() - started,
    calls: calls.length, reads: reads.length, unique: ordered.length, failures: calls.filter(row => row.state !== 'done').length,
    revisions, compactions: [...steps.values()] };
  writeFileSync(join(profile, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  assert.equal(run.status, refusals ? 'needs_review' : 'completed');
  assert.equal(ordered.length, count);
  assert.deepEqual(ordered, paths);
  assert.ok(steps.size >= 2 && steps.size < count / 4, 'Expected repeated compaction with room to append');
  if (refusals) {
    assert.equal(revisions, 4);
    assert.match(run.error, /revise checks/);
  } else assert.equal(answer.trim(), url ? [...markers.values()].join(' ') : 'END');
} finally {
  await scripted?.close();
  closeDb();
}
