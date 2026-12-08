import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { closeDb } from '../lib/storage/db.ts';
import { saveVllmSettings, vllmSettings } from '../lib/models/vllmSettings.ts';
import { loadVllm, updateVllmSettings } from '../lib/models/vllmRuntime.ts';
import { assertVersion, compareVersions, parseUvChanges, pinnedConstraints, pinnedPackage, planVllmUpdate, startVllmUpdate,
  summarizePackages, uvCandidates, vllmEngineStatus } from '../lib/models/vllmEngine.ts';
import { tempWorkspace } from './helpers.mjs';

const initial = { ...process.env }; let temp;
afterEach(() => {
  closeDb(); temp?.cleanup(); temp = undefined; globalThis.relayVllmEngine = undefined;
  for (const k of Object.keys(process.env)) if (!(k in initial)) delete process.env[k]; Object.assign(process.env, initial);
});

// uv's dry run of vLLM 0.34.0 against the 0.33.0 environment of a DGX Spark, 6 December 2026.
const DRY_RUN = `Using Python 3.12.16 environment at: /home/user/vllm-env
Resolved 199 packages in 732ms
Would download 3 packages
Would uninstall 3 packages
Would install 3 packages
 - flashinfer-python==0.7.2.post1
 + flashinfer-python==0.7.3
 - nvidia-cusparselt-cu13==0.8.1
 + nvidia-cusparselt-cu13==0.8.1
 - vllm==0.33.0
 + vllm==0.34.0`;

test('an install plan lists real changes; a reinstall of the same version is not one', () => {
  assert.deepEqual(parseUvChanges(DRY_RUN), [
    { name: 'flashinfer-python', from: '0.7.2.post1', to: '0.7.3' }, { name: 'vllm', from: '0.33.0', to: '0.34.0' }]);
  assert.deepEqual(parseUvChanges(' + torchcodec==0.17.0+cu132\n - Old_Package==1.0'), [
    { name: 'torchcodec', from: null, to: '0.17.0+cu132' }, { name: 'old-package', from: '1.0', to: null }]);
});

test('the CUDA stack is pinned to what is installed; vLLM and FlashInfer are free to change', () => {
  const installed = { vllm: '0.33.0', torch: '2.14.0+cu132', torchvision: '0.29.0+cu132', triton: '3.8.0', 'nvidia-cublas': '13.4.0.1',
    'flashinfer-python': '0.7.2.post1', 'flashinfer-jit-cache-sm121a': '0.7.2.post1+cu130', transformers: '5.20.2' };
  assert.equal(pinnedConstraints(installed), 'nvidia-cublas==13.4.0.1\ntorch==2.14.0+cu132\ntorchvision==0.29.0+cu132\ntriton==3.8.0\n');
  for (const name of ['vllm', 'flashinfer-python', 'transformers', 'torch-c-dlpack-ext']) assert.equal(pinnedPackage(name), false, name);
  assert.deepEqual(summarizePackages(installed), { vllm: '0.33.0', torch: '2.14.0+cu132', flashinfer: '0.7.2.post1', cubin: null, jitCache: true });
});

test('only released version numbers reach the installer', () => {
  for (const version of ['0.34.0', '0.34.0.post1', '1.2']) assert.equal(assertVersion(version), version);
  for (const version of ['latest', '0.34.0; touch x', '--index-url=http://x', '0.35.0rc1', '', 34]) assert.throws(() => assertVersion(version));
  assert.equal(compareVersions('0.33.0', '0.34.0'), -1);
  assert.equal(compareVersions('0.34.0.post1', '0.34.0'), 1);
  assert.equal(compareVersions('0.34', '0.34.0'), 0);
});

// Managed vLLM runs on Linux only (usesVllm); its paths and PATH are POSIX ones.
const linuxOnly = { skip: process.platform !== 'linux' && 'managed vLLM is Linux only' };

test('uv is looked for next to the environment first, then on PATH and in the per-user places', linuxOnly, () => {
  const candidates = uvCandidates({ python: '/opt/env/bin/python' }, '/usr/bin:/opt/tools');
  assert.equal(candidates[0], '/opt/env/bin/uv');
  assert.ok(candidates.includes('/opt/tools/uv'));
  assert.ok(candidates.at(-1).endsWith(join('.local', 'share', 'mise', 'shims', 'uv')));
});

/** A vLLM environment that answers like the real one: packages in a JSON file, installs through a fake uv. */
function fakeEnvironment(root) {
  const state = join(root, 'state.json'), calls = join(root, 'calls.log');
  // The scripts have no extension, as python and uv do; inside this repository Node would read them as ES modules.
  writeFileSync(join(root, 'package.json'), '{ "type": "commonjs" }\n');
  writeFileSync(state, JSON.stringify({ vllm: '0.33.0', torch: '2.14.0+cu132', 'flashinfer-python': '0.7.2.post1',
    'flashinfer-cubin': '0.7.2.post1', 'flashinfer-jit-cache': '0.7.2.post1+cu130' }));
  const head = `#!${process.execPath}\nconst fs = require('fs'), args = process.argv.slice(2);\n`
    + `const read = () => JSON.parse(fs.readFileSync(${JSON.stringify(state)}, 'utf8'));\n`
    + `fs.appendFileSync(${JSON.stringify(calls)}, require('path').basename(process.argv[1]) + ' ' + args.join(' ') + '\\n');\n`;
  const python = join(root, 'python'), uv = join(root, 'uv');
  writeFileSync(python, head + `const code = args[2] || '';
if (code.includes('importlib.metadata')) console.log(JSON.stringify(read()));
else if (code.includes('import vllm')) console.log('vLLM ' + read().vllm);
else if (args[1] === '-m') console.log('installed matching ' + args[3]);\n`);
  writeFileSync(uv, head + `const target = (args.find(a => a.startsWith('vllm==')) || '').slice(6), current = read();
if (args[1] === 'freeze') { for (const [n, v] of Object.entries(current)) console.log(n + '==' + v); process.exit(0); }
if (target === '9.9.9') { console.log(' - torch==2.14.0+cu132\\n + torch==2.15.0'); process.exit(0); }
if (target === '8.8.8') { console.error('error: No solution found when resolving dependencies'); process.exit(1); }
console.log(' - vllm==' + current.vllm + '\\n + vllm==' + target + '\\n - flashinfer-python==0.7.2.post1\\n + flashinfer-python==0.7.3');
if (!args.includes('--dry-run')) { current.vllm = target; current['flashinfer-python'] = '0.7.3'; fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(current));
  setTimeout(() => {}, 400); }\n`);
  chmodSync(python, 0o755); chmodSync(uv, 0o755);
  return { python, calls };
}
function setup() {
  temp = tempWorkspace(); process.env.SPARK_CHAT_DB = join(temp.path, 'chat.db');
  const fake = fakeEnvironment(temp.path);
  saveVllmSettings({ ...vllmSettings(), python: fake.python, cacheDirectory: temp.path });
  return fake;
}

test('a plan is a dry run, and a version that needs another torch or cannot resolve is refused', linuxOnly, async () => {
  const fake = setup();
  const plan = await planVllmUpdate('0.34.0');
  assert.deepEqual(plan, { from: '0.33.0', target: '0.34.0', changes: [
    { name: 'vllm', from: '0.33.0', to: '0.34.0' }, { name: 'flashinfer-python', from: '0.7.2.post1', to: '0.7.3' }] });
  const install = readFileSync(fake.calls, 'utf8').split('\n').find(line => line.startsWith('uv pip install'));
  assert.match(install, /--dry-run/); assert.match(install, /--constraints \S+vllm-update-constraints\.txt vllm==0\.34\.0$/);
  assert.equal(readFileSync(join(temp.path, 'logs', 'vllm-update-constraints.txt'), 'utf8'), 'torch==2.14.0+cu132\n');
  await assert.rejects(planVllmUpdate('9.9.9'), /would change the CUDA stack[\s\S]*keeps torch/);
  await assert.rejects(planVllmUpdate('8.8.8'), /cannot be installed[\s\S]*No solution found/);
  assert.equal(JSON.parse(readFileSync(join(temp.path, 'state.json'), 'utf8')).vllm, '0.33.0');
});

test('an update installs, matches the FlashInfer kernels, verifies the import and blocks Load meanwhile', linuxOnly, async () => {
  const fake = setup();
  const job = await startVllmUpdate('0.34.0');
  assert.equal(job.from, '0.33.0');
  await assert.rejects(startVllmUpdate('0.34.0'), /already in progress/);
  assert.throws(() => loadVllm('anything'), /being updated/);
  assert.throws(() => updateVllmSettings(vllmSettings()), /being updated/);
  let status;
  for (let i = 0; i < 100 && !['done', 'failed'].includes((status = await vllmEngineStatus()).job.phase); i++) await delay(50);
  assert.equal(status.job.phase, 'done', status.job.error);
  assert.equal(status.installed.vllm, '0.34.0'); assert.equal(status.previous, '0.33.0');
  assert.ok(existsSync(status.job.snapshot)); assert.match(readFileSync(status.job.snapshot, 'utf8'), /vllm==0\.33\.0/);
  const calls = readFileSync(fake.calls, 'utf8');
  assert.match(calls, /python -I -m flashinfer install-cubin-wheel/); assert.match(calls, /python -I -m flashinfer install-jit-cache-wheel/);
  assert.match(calls, /python -I -c import vllm/);
  assert.doesNotThrow(() => updateVllmSettings(vllmSettings()), 'the lock is released after the update');
});
