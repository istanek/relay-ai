import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { closeDb } from '../lib/storage/db.ts';
import { saveVllmSettings, vllmSettings } from '../lib/models/vllmSettings.ts';
import { environmentSupport, parseNightlyIndex, vllmChannels, vllmModelSupport, wheelArch } from '../lib/models/vllmChannels.ts';
import { startVllmNightly, startVllmUpdate, switchVllmChannel, torchBackend, vllmEngineStatus } from '../lib/models/vllmEngine.ts';
import { tempWorkspace } from './helpers.mjs';

const initial = { ...process.env }, initialFetch = globalThis.fetch; let temp;
afterEach(() => {
  closeDb(); temp?.cleanup(); temp = undefined; globalThis.relayVllmEngine = undefined; globalThis.fetch = initialFetch;
  for (const k of Object.keys(process.env)) if (!(k in initial)) delete process.env[k]; Object.assign(process.env, initial);
});

// Managed vLLM runs on Linux only (usesVllm); its environments are POSIX virtual environments.
const linuxOnly = { skip: process.platform !== 'linux' && 'managed vLLM is Linux only' };
const COMMIT = '66fd3b409bb3795eb98251b1432d2a1252cf0e87', NIGHTLY = '0.35.0rc1.dev351+g66fd3b409';
// The nightly index page as wheels.vllm.ai served it on 6 December 2026.
const INDEX = `<a href="../../${COMMIT}/vllm-0.35.0rc1.dev351%2Bg66fd3b409-cp38-abi3-manylinux_2_28_aarch64.whl">a</a>
<a href="../../${COMMIT}/vllm-0.35.0rc1.dev351%2Bg66fd3b409-cp38-abi3-manylinux_2_28_x86_64.whl">b</a>`;

/** A virtual environment with a Python whose packages live in state.json, the way vLLM's would. */
function venv(root, name, packages, { registry = [], modelTypes = [] } = {}) {
  const directory = join(root, name), site = join(directory, 'lib', 'python3.12', 'site-packages');
  mkdirSync(join(directory, 'bin'), { recursive: true });
  writeFileSync(join(directory, 'pyvenv.cfg'), 'home = /usr/bin\n');
  writeFileSync(join(directory, 'state.json'), JSON.stringify(packages));
  writeFileSync(join(directory, 'bin', 'python'), readFileSync(join(root, 'tools', 'python'), 'utf8')); chmodSync(join(directory, 'bin', 'python'), 0o755);
  if (packages.vllm) {
    mkdirSync(join(site, 'vllm', 'model_executor', 'models'), { recursive: true }); mkdirSync(join(site, `vllm-${packages.vllm}.dist-info`));
    writeFileSync(join(site, 'vllm', 'model_executor', 'models', 'registry.py'),
      `_TEXT_GENERATION_MODELS = {\n${registry.map(name => `    "${name}": ("vllm.models.x", "${name}"),\n`).join('')}}\n`);
    mkdirSync(join(site, 'transformers', 'models', 'auto'), { recursive: true });
    writeFileSync(join(site, 'transformers', 'models', 'auto', 'auto_mappings.py'),
      `CONFIG_MAPPING_NAMES = OrderedDict(\n    [\n${modelTypes.map(type => `        ("${type}", "${type}Config"),\n`).join('')}    ]\n)\n`);
  }
  return join(directory, 'bin', 'python');
}
/** python and uv that answer like the real ones; uv venv copies the fake python into the new environment. */
function tools(root) {
  const calls = join(root, 'calls.log');
  mkdirSync(join(root, 'tools'), { recursive: true });
  // The scripts have no extension, as python and uv do; inside this repository Node would read them as ES modules.
  writeFileSync(join(root, 'package.json'), '{ "type": "commonjs" }\n');
  const head = `#!${process.execPath}\nconst fs = require('fs'), path = require('path'), args = process.argv.slice(2);\n`
    + `fs.appendFileSync(${JSON.stringify(calls)}, path.basename(process.argv[1]) + ' ' + args.join(' ') + '\\n');\n`;
  writeFileSync(join(root, 'tools', 'python'), head + `const file = path.resolve(path.dirname(process.argv[1]), '..', 'state.json');
const read = () => JSON.parse(fs.readFileSync(file, 'utf8')), code = args[2] || '';
if (code.includes('importlib.metadata')) console.log(JSON.stringify(read()));
else if (code.includes('import vllm')) console.log('vLLM ' + read().vllm);
else if (args[1] === '-m') console.log('installed matching ' + args[3]);\n`);
  writeFileSync(join(root, 'tools', 'uv'), head + `if (args[0] === 'venv') {
  const target = args.at(-1); fs.mkdirSync(path.join(target, 'bin'), { recursive: true });
  fs.copyFileSync(args[args.indexOf('--python') + 1], path.join(target, 'bin', 'python')); fs.chmodSync(path.join(target, 'bin', 'python'), 0o755);
  fs.writeFileSync(path.join(target, 'pyvenv.cfg'), 'home = /usr/bin\\n'); fs.writeFileSync(path.join(target, 'state.json'), '{}'); process.exit(0);
}
const file = path.resolve(path.dirname(args[args.indexOf('--python') + 1]), '..', 'state.json'), current = JSON.parse(fs.readFileSync(file, 'utf8'));
if (args[1] === 'freeze') { for (const [n, v] of Object.entries(current)) console.log(n + '==' + v); process.exit(0); }
const target = (args.find(a => a.startsWith('vllm==')) || '').slice(6);
console.log((current.vllm ? ' - vllm==' + current.vllm + '\\n' : '') + ' + vllm==' + target + '\\n + flashinfer-python==0.7.6.post1');
if (!args.includes('--dry-run')) { Object.assign(current, { vllm: target, torch: '2.14.0+cu132', 'flashinfer-python': '0.7.6.post1' });
  fs.writeFileSync(file, JSON.stringify(current)); }\n`);
  chmodSync(join(root, 'tools', 'python'), 0o755); chmodSync(join(root, 'tools', 'uv'), 0o755);
  return calls;
}

test('the nightly environment sits next to the release one, and settings name the one in use', linuxOnly, () => {
  temp = tempWorkspace(); tools(temp.path);
  const release = venv(temp.path, 'vllm-env', { vllm: '0.34.0' });
  assert.deepEqual(vllmChannels(release), { active: 'release', release, nightly: join(temp.path, 'vllm-env-nightly', 'bin', 'python') });
  const nightly = venv(temp.path, 'vllm-env-nightly', { vllm: NIGHTLY });
  assert.deepEqual(vllmChannels(nightly), { active: 'nightly', release, nightly });
  assert.equal(vllmChannels('/usr/bin/python3'), null, 'a system Python has no place for a second environment');
  const lone = venv(temp.path, 'other-nightly', {});
  assert.equal(vllmChannels(lone).active, 'release', 'a -nightly name alone does not make an environment the nightly one');
});

test('the nightly index gives the newest build for this machine; installs use the release torch CUDA build', () => {
  assert.deepEqual(parseNightlyIndex(INDEX, 'aarch64'), { version: NIGHTLY, commit: COMMIT });
  assert.deepEqual(parseNightlyIndex(INDEX, 'x86_64'), { version: NIGHTLY, commit: COMMIT });
  assert.equal(parseNightlyIndex(INDEX, 'ppc64le'), null);
  assert.equal(parseNightlyIndex(INDEX.replace(/dev351/g, 'dev351;rm'), 'aarch64'), null);
  assert.equal(wheelArch('arm64'), 'aarch64');
  assert.equal(torchBackend('2.14.0+cu132'), 'cu132'); assert.equal(torchBackend('2.14.0'), 'auto'); assert.equal(torchBackend(null), 'auto');
});

test('a model the vLLM in use cannot run is flagged, with whether the other vLLM can', linuxOnly, () => {
  temp = tempWorkspace(); tools(temp.path);
  const release = venv(temp.path, 'vllm-env', { vllm: '0.34.0' }, { registry: ['InklingForCausalLM', 'Qwen3ForCausalLM'], modelTypes: ['qwen3'] });
  const checkpoint = (name, config) => { const dir = join(temp.path, name); mkdirSync(dir); writeFileSync(join(dir, 'config.json'), JSON.stringify(config)); return dir; };
  const inkling = checkpoint('inkling', { architectures: ['Inkling2LoopForConditionalGeneration'], model_type: 'inkling2_loop' });
  const qwen = checkpoint('qwen', { architectures: ['Qwen3ForCausalLM'], model_type: 'qwen3' });
  const viaTransformers = checkpoint('tf', { architectures: ['SomethingNew'], model_type: 'qwen3' });
  const remote = checkpoint('remote', { architectures: ['Custom'], model_type: 'custom', auto_map: { AutoConfig: 'x.Config' } });
  const models = [['a', inkling], ['b', qwen], ['c', viaTransformers], ['d', remote], ['e', 'owner/repository']]
    .map(([id, source]) => ({ id, name: id, source, toolParser: '', reasoningParser: '', textOnly: true }));
  assert.deepEqual(vllmModelSupport({ python: release, models }), { a: { architecture: 'Inkling2LoopForConditionalGeneration', channel: 'release',
    active: '0.34.0', release: false, nightly: null, nightlyVllm: null } }, 'no nightly yet: it may support the model');
  venv(temp.path, 'vllm-env-nightly', { vllm: NIGHTLY }, { registry: ['Inkling2LoopForConditionalGeneration'] });
  assert.deepEqual(vllmModelSupport({ python: release, models }).a, { architecture: 'Inkling2LoopForConditionalGeneration', channel: 'release',
    active: '0.34.0', release: false, nightly: true, nightlyVllm: NIGHTLY });
  const nightly = join(temp.path, 'vllm-env-nightly', 'bin', 'python');
  assert.deepEqual(Object.keys(vllmModelSupport({ python: nightly, models })), ['b', 'c'], 'this nightly vLLM lacks Qwen3; the release one has it');
  assert.equal(vllmModelSupport({ python: nightly, models }).b.release, true);
  assert.equal(environmentSupport(release), environmentSupport(release), 'read once until the files change');
});

test('a nightly install creates its own environment, leaves the release one alone, and switching changes only the Python path',
  linuxOnly, async () => {
    temp = tempWorkspace(); process.env.SPARK_CHAT_DB = join(temp.path, 'chat.db');
    const calls = tools(temp.path);
    const release = venv(temp.path, 'vllm-env', { vllm: '0.34.0', torch: '2.14.0+cu132', 'flashinfer-python': '0.7.3', 'flashinfer-cubin': '0.7.3',
      'flashinfer-jit-cache': '0.7.3+cu130' });
    writeFileSync(join(temp.path, 'vllm-env', 'bin', 'uv'), readFileSync(join(temp.path, 'tools', 'uv'), 'utf8')); chmodSync(join(temp.path, 'vllm-env', 'bin', 'uv'), 0o755);
    saveVllmSettings({ ...vllmSettings(), python: release, cacheDirectory: temp.path });
    globalThis.fetch = async url => ({ ok: true, status: 200, text: async () => (assert.match(String(url), /wheels\.vllm\.ai\/nightly/), INDEX) });

    let status = await vllmEngineStatus({ checkLatest: false });
    assert.equal(status.channel, 'release'); assert.equal(status.nightly.installed, null);
    await assert.rejects(startVllmNightly('0.35.0rc1.dev350+gabcdef1'), /newest vLLM nightly is now 0\.35\.0rc1\.dev351/);
    await assert.rejects(startVllmNightly('latest'), /Choose a vLLM nightly build/);
    assert.throws(() => switchVllmChannel('nightly'), /Install the nightly vLLM first/);

    const job = await startVllmNightly(NIGHTLY);
    assert.equal(job.channel, 'nightly'); assert.equal(job.from, null);
    await assert.rejects(startVllmUpdate('0.34.1'), /already in progress/);
    for (let i = 0; i < 100 && !['done', 'failed'].includes((status = await vllmEngineStatus()).job.phase); i++) await delay(50);
    assert.equal(status.job.phase, 'done', status.job.error);
    assert.equal(status.nightly.installed.vllm, NIGHTLY); assert.equal(status.installed.vllm, '0.34.0', 'the release environment is unchanged');
    const log = readFileSync(calls, 'utf8');
    assert.match(log, new RegExp(`uv venv --python ${release} ${join(temp.path, 'vllm-env-nightly')}`));
    assert.match(log, new RegExp(`uv pip install --python \\S+vllm-env-nightly/bin/python --torch-backend=cu132 --prerelease=allow `
      + `--extra-index-url https://wheels\\.vllm\\.ai/${COMMIT} vllm==0\\.35\\.0rc1\\.dev351\\+g66fd3b409`));
    assert.match(log, /python -I -m flashinfer install-cubin-wheel/); assert.match(log, /python -I -m flashinfer install-jit-cache-wheel/);
    assert.equal(existsSync(join(temp.path, 'logs', 'vllm-engine.json')), false, 'a nightly install is not a release to return to');

    const settings = switchVllmChannel('nightly');
    assert.equal(settings.python, join(temp.path, 'vllm-env-nightly', 'bin', 'python'));
    assert.equal(vllmSettings().cacheDirectory, temp.path, 'the other settings stay');
    assert.equal((await vllmEngineStatus()).channel, 'nightly');
    assert.equal(switchVllmChannel('release').python, release);
  });
