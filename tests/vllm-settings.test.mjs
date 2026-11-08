import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb } from '../lib/db.ts';
import { vllmSettings, validateVllmSettings, usesVllm } from '../lib/vllmSettings.ts';
import { vllmArgs } from '../lib/vllmRuntime.ts';
import { ensureLocalModelConnection } from '../lib/localModelConnection.ts';
import { readConfig } from '../lib/provider.ts';
import { tempWorkspace } from './helpers.mjs';
import { join } from 'node:path';

const initial = { ...process.env }; let temp;
afterEach(() => {
  closeDb(); temp?.cleanup(); temp = undefined;
  for (const k of Object.keys(process.env)) if (!(k in initial)) delete process.env[k]; Object.assign(process.env, initial);
});
test('vLLM launch validates memory bounds and rejects arbitrary launch fields', () => {
  process.env.SPARK_CHAT_DB = ':memory:';
  const config = vllmSettings();
  assert.equal(usesVllm(), process.platform === 'linux');
  for (const changes of [{ gpuMemoryUtilization: 1 }, { gpuMemoryUtilization: NaN }, { contextTokens: 2048 }, { maxSequences: 0 }, { port: 80 }, { extraArgs: '--trust-remote-code' }, { python: 'python; touch /tmp/file' }]) {
    assert.throws(() => validateVllmSettings({ ...config, ...changes }));
  }
  assert.deepEqual(validateVllmSettings(config), config);
});
test('model options stay argv entries, bind loopback and never enable remote code', () => {
  process.env.SPARK_CHAT_DB = ':memory:';
  const model = { id: 'qwen', name: 'Qwen3.8-27B-NVFP4', source: 'nvidia/Qwen3.8-27B-NVFP4', toolParser: 'qwen3_coder', reasoningParser: 'qwen3', textOnly: true };
  const config = validateVllmSettings({ ...vllmSettings(), models: [model] });
  const args = vllmArgs(config, model);
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1');
  assert.equal(args[args.indexOf('--max-num-seqs') + 1], '1');
  assert.equal(args[args.indexOf('--gpu-memory-utilization') + 1], '0.55');
  assert.ok(args.includes('--enable-auto-tool-choice'));
  assert.ok(!args.includes('--trust-remote-code'));
  for (const changes of [{ toolParser: 'qwen3; rm -rf /' }, { source: '-m malicious' }, { name: '--port' }, { trustRemoteCode: true }]) {
    assert.throws(() => validateVllmSettings({ ...config, models: [{ ...model, ...changes }] }));
  }
  assert.throws(() => validateVllmSettings({ ...config, models: [model, model] }));
});
test('vLLM registration preserves existing endpoints and is idempotent', () => {
  temp = tempWorkspace();
  process.env.SPARK_CHAT_DB = join(temp.path, 'test.db'); process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, 'config.env');
  process.env.LLM_ENDPOINTS = 'cloud'; process.env.LLM_CLOUD_URL = 'https://example.org/v1'; process.env.LLM_CLOUD_TYPE = 'openai';
  const previous = readConfig().endpoints[0];
  const added = ensureLocalModelConnection('http://127.0.0.1:8000/v1', 'vllm');
  assert.equal(added.label, 'Local · vLLM'); assert.equal(added.id, 'local_vllm');
  assert.deepEqual(readConfig().endpoints[0], previous);
  assert.equal(ensureLocalModelConnection(added.baseUrl, 'vllm').id, added.id);
  assert.equal(readConfig().endpoints.length, 2);
});
