import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb } from '../lib/storage/db.ts';
import { vllmSettings, validateVllmSettings, saveVllmSettings, usesVllm } from '../lib/models/vllmSettings.ts';
import { vllmArgs, vllmEnvironment } from '../lib/models/vllmRuntime.ts';
import { ensureLocalModelConnection } from '../lib/models/localModelConnection.ts';
import { readConfig } from '../lib/models/provider.ts';
import { tempWorkspace } from './helpers.mjs';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { vllmEnvironmentProblem, vllmEnvironmentSummary } from '../lib/client/vllmEnvironment.ts';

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
  assert.ok(args.includes('--disable-log-requests'));
  for (const changes of [{ toolParser: 'qwen3; rm -rf /' }, { source: '-m malicious' }, { name: '--port' }, { trustRemoteCode: true }]) {
    assert.throws(() => validateVllmSettings({ ...config, models: [{ ...model, ...changes }] }));
  }
  assert.throws(() => validateVllmSettings({ ...config, models: [model, model] }));
});
test('compiler selection is explicit, persisted, process-local and backward compatible', () => {
  process.env.SPARK_CHAT_DB = ':memory:';
  const { cCompiler: _cc, cxxCompiler: _cxx, ...old } = vllmSettings();
  assert.equal(validateVllmSettings(old).cCompiler, ''); assert.equal(validateVllmSettings(old).cxxCompiler, '');
  for (const overrides of [{ cCompiler: 'gcc-15', cxxCompiler: 'g++-15' }, { cCompiler: process.execPath, cxxCompiler: '' }])
    assert.throws(() => validateVllmSettings({ ...old, ...overrides }));
  const config = saveVllmSettings({ ...old, cCompiler: process.execPath, cxxCompiler: process.execPath });
  assert.equal(vllmSettings().cxxCompiler, process.execPath);
  const parent = { CC: process.env.CC, CXX: process.env.CXX, NVCC_CCBIN: process.env.NVCC_CCBIN };
  const env = vllmEnvironment(config);
  assert.equal(env.CC, process.execPath); assert.equal(env.CXX, process.execPath); assert.equal(env.NVCC_CCBIN, process.execPath);
  assert.equal(env.VLLM_LOGGING_LEVEL, 'INFO'); assert.equal(env.HF_TOKEN, undefined);
  assert.deepEqual({ CC: process.env.CC, CXX: process.env.CXX, NVCC_CCBIN: process.env.NVCC_CCBIN }, parent);
  assert.ok(!Object.values(env).some(value => value?.includes('--allow-unsupported-compiler')));
  assert.throws(() => saveVllmSettings({ ...config, cCompiler: join(process.cwd(), 'missing-compiler'), cxxCompiler: process.execPath }));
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
test('Advanced folds the environment and server details and opens them for what saving and loading reject', () => {
  process.env.SPARK_CHAT_DB = ':memory:'; temp = tempWorkspace();
  const defaults = vllmSettings(), python = process.execPath;
  const set = { ...defaults, python, cudaHome: '/usr/local/cuda-13.2', cCompiler: '/usr/bin/gcc-15', cxxCompiler: '/usr/bin/g++-15' };
  assert.equal(vllmEnvironmentSummary(defaults), 'Python executable not set · port 8000');
  assert.equal(vllmEnvironmentSummary(set), `Python ${python} · CUDA /usr/local/cuda-13.2 · gcc-15 and g++-15 · port 8000`);
  // Nothing to load with: the block is what the user has to open first.
  assert.equal(vllmEnvironmentProblem(defaults), 'Python executable not set');
  assert.equal(vllmEnvironmentProblem(set), '');
  // The messages the settings themselves produce for a wrong path, compiler pair, port or batch size.
  const rejected = [{ python: 'relative/python' }, { python: join(temp.path, 'missing-python') }, { python: temp.path }, { cudaHome: 'cuda' }, { cudaHome: join(temp.path, 'missing-cuda') },
    { cCompiler: '/usr/bin/gcc-15', cxxCompiler: '' }, { cCompiler: join(temp.path, 'gcc'), cxxCompiler: join(temp.path, 'g++') }, { cacheDirectory: '' }, { port: 80 }, { batchTokens: 1 }];
  for (const changes of rejected) {
    let message = '';
    try { saveVllmSettings({ ...defaults, python, ...changes }); } catch (error) { message = error.message; }
    assert.ok(message, `expected ${JSON.stringify(changes)} to be rejected`);
    assert.equal(vllmEnvironmentProblem(set, ['', message]), message.slice(0, 300), message);
  }
  // What a load reports about the environment (lib/models/vllmRuntime.ts).
  for (const message of ['vLLM runtime could not start: vLLM is not installed in this Python environment', 'Port 8000 is already in use. Stop that external server before loading a managed model.',
    'vLLM stopped (exit 1). CUDA rejected the host compiler: unsupported GNU version! gcc versions later than 14 are not supported! Choose a supported C and C++ compiler in Advanced. ']) {
    assert.equal(vllmEnvironmentProblem(set, [null, message]), message);
  }
  // Memory and model problems are not the environment's: the block stays as the user left it.
  for (const message of ['GPU memory fraction must be between 0.10 and 0.95.', 'Context window must be between 8192 and 1000000.', 'Concurrent sequences must be between 1 and 16.',
    'vLLM stopped (exit 1). torch.OutOfMemoryError: CUDA out of memory.', 'Refresh models before loading.', 'Wait for running agents to finish before changing the local model.']) {
    assert.equal(vllmEnvironmentProblem(set, [message]), '', message);
  }
  // The page: memory and startup stay in view, the paths and server details are inside the folded block.
  const page = readFileSync(new URL('../app/VllmLocalModels.tsx', import.meta.url), 'utf8');
  const advanced = page.slice(page.indexOf('id="vllm-advanced"'), page.indexOf('<ModelLibrary managedVllm'));
  const [visible, folded] = [advanced.slice(0, advanced.indexOf('<details')), advanced.slice(advanced.indexOf('<details'), advanced.indexOf('</details>'))];
  const edits = text => [...text.matchAll(/change\(["'](\w+)["']/g)].map(match => match[1]).sort();
  assert.deepEqual(edits(visible), ['autoRestore', 'contextTokens', 'gpuMemoryUtilization', 'maxSequences']);
  assert.deepEqual(edits(folded), ['batchTokens', 'cCompiler', 'cacheDirectory', 'cudaHome', 'cxxCompiler', 'disableAutotune', 'port', 'python']);
});
