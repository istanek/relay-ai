import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempWorkspace } from './helpers.mjs';
import { vllmDiagnosticFiles, vllmLogStream, recordVllmDiagnostic, readVllmDiagnostic, readVllmLog } from '../lib/models/vllmDiagnostics.ts';
import { vllmLog } from '../lib/models/vllmRuntime.ts';
import { vllmStartupProgress } from '../lib/client/vllmStartupProgress.ts';
const original = { ...process.env }; let temp;
afterEach(() => {
  delete globalThis.relayVllm; temp?.cleanup(); temp = undefined;
  for (const name of Object.keys(process.env)) if (!(name in original)) delete process.env[name]; Object.assign(process.env, original);
});
function setup() { temp = tempWorkspace(); process.env.SPARK_LOG_DIR = join(temp.path, 'logs'); delete globalThis.relayVllm; return vllmDiagnosticFiles(); }
test('pipe chunks are redacted as complete lines before disk or UI, including UTF-8 and final unterminated stderr', () => {
  const files = setup(), seen = [];
  process.env.RELAY_TEST_TOKEN = 'private-opaque-credential-123';
  const stream = vllmLogStream(line => seen.push(line));
  stream.write(Buffer.from('Authorization: Bearer hf_123456'));
  assert.equal(readVllmLog(), '', 'partial secret is never persisted');
  stream.write(Buffer.from('789abcdef\nopaque private-opaque-'));
  stream.write(Buffer.from('credential-123\rprogress č'));
  const utf = Buffer.from('eský'); stream.write(utf.subarray(0, 4)); stream.write(utf.subarray(4));
  stream.end();
  const text = readFileSync(files.log, 'utf8');
  assert.ok(text.includes('[redacted]')); assert.ok(text.includes('progress český'));
  assert.ok(!text.includes('hf_123456')); assert.ok(!text.includes(process.env.RELAY_TEST_TOKEN));
  assert.equal(text, seen.join(''));
});
test('rotation bounds all files and oversized single lines are omitted whole', () => {
  const files = setup(), stream = vllmLogStream(() => {});
  for (let i = 0; i < 3000; i++) stream.write(Buffer.from(`${i}: ${'a'.repeat(400)}\n`));
  stream.write(Buffer.from('partial-' + 'b'.repeat(70000))); stream.write(Buffer.from('secret-suffix\nlast progress\n')); stream.end();
  const logs = readdirSync(files.directory).filter(name => name.startsWith('vllm-server.log'));
  assert.equal(logs.length, 3);
  for (const name of logs) assert.ok(statSync(join(files.directory, name)).size <= 256 * 1024);
  assert.ok(readVllmLog().includes('Oversized vLLM log line omitted'));
  assert.ok(!readVllmLog().includes('secret-suffix')); assert.ok(!readVllmLog().includes('partial-'));
  assert.ok(readVllmLog().endsWith('last progress\n')); assert.ok(Buffer.byteLength(readVllmLog()) <= 16000);
});
test('failure evidence survives runtime recreation without adopting a PID or a stale running state', () => {
  setup(); recordVllmDiagnostic('starting', { model: 'test-model' });
  recordVllmDiagnostic('failed', { model: 'test-model', error: 'CUDA rejected the host compiler', exitCode: 1, signal: null });
  assert.equal(readVllmDiagnostic().exitCode, 1);
  delete globalThis.relayVllm;
  assert.match(vllmLog(), /CUDA rejected/); assert.match(globalThis.relayVllm.error, /Previous vLLM failure/);
  assert.equal(globalThis.relayVllm.pid, null); assert.equal(globalThis.relayVllm.loading, null);
  recordVllmDiagnostic('ready', { model: 'test-model' }); delete globalThis.relayVllm; vllmLog();
  assert.equal(globalThis.relayVllm.pid, null); assert.equal(globalThis.relayVllm.error, null);
  assert.match(readVllmLog(), /CUDA rejected/, 'next status keeps old diagnostic evidence');
});
test('credential masking beside escaped quotes preserves bounded valid JSON status', () => {
  const files = setup();
  assert.doesNotThrow(() => recordVllmDiagnostic('failed', { error: 'token=abcdefgh" more\npassword=123456789\\end', model: 'test-model' }));
  const raw = readFileSync(files.status, 'utf8'), status = readVllmDiagnostic();
  assert.ok(status); assert.equal(status.phase, 'failed'); assert.ok(status.error.includes('[redacted]'));
  assert.ok(!raw.includes('abcdefgh')); assert.ok(!raw.includes('123456789'));
  recordVllmDiagnostic('failed', { error: 'x'.repeat(100000), model: 'n'.repeat(10000) });
  assert.ok(statSync(files.status).size < 12000); assert.ok(readVllmDiagnostic());
});
test('disabled logs and filesystem failures do not interrupt stream processing or cancellation evidence', () => {
  temp = tempWorkspace(); const file = join(temp.path, 'not-a-directory'); writeFileSync(file, 'fixture'); process.env.SPARK_LOG_DIR = file;
  const seen = []; const stream = vllmLogStream(line => seen.push(line));
  assert.doesNotThrow(() => { stream.write(Buffer.from('server stopped\n')); stream.end(); recordVllmDiagnostic('stopped'); });
  assert.deepEqual(seen, ['server stopped\n']); assert.equal(readVllmDiagnostic(), null);
  process.env.SPARK_LOG_DIR = ''; assert.equal(vllmDiagnosticFiles(), null);
  assert.doesNotThrow(() => recordVllmDiagnostic('failed', { error: 'diagnostic disabled' }));
});
test('startup progress uses the last actual loading/compile line, including zero shards', () => {
  assert.equal(vllmStartupProgress('unrelated log'), '');
  assert.equal(vllmStartupProgress('Loading safetensors checkpoint shards: 0% 0/52\rLoading safetensors checkpoint shards: 25% 13/52\ninfo'), 'Loading safetensors checkpoint shards: 25% 13/52');
  assert.equal(vllmStartupProgress('Loading weights took 120s\nCompilation completed in 40s\ninfo'), 'Compilation completed in 40s');
});
