import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { closeDb } from '../lib/db.ts';
import { modelHome, selectModelFiles } from '../lib/modelLibrary.ts';
import { vllmLibraryModels, vllmLibraryEntry } from '../lib/vllmLibrary.ts';
import { tempWorkspace } from './helpers.mjs';
let temporary; const original = { ...process.env };
afterEach(() => { closeDb(); temporary?.cleanup(); for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); });
test('only complete published snapshots become vLLM models; no partial or external path is accepted', () => {
  temporary = tempWorkspace(); process.env.SPARK_CHAT_DB = ':memory:'; process.env.SPARK_AGENT_HOME = temporary.path;
  const folder = join(modelHome(), 'Qwen', 'small', 'revision', 'safetensors'); mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'model.safetensors'), 'weight fixture');
  writeFileSync(join(folder, 'config.json'), JSON.stringify({ model_type: 'qwen3' }));
  writeFileSync(join(folder, 'spark-model.json'), JSON.stringify({ repo: 'Qwen/small', revision: 'a'.repeat(40), format: 'safetensors', files: ['config.json', 'model.safetensors'] }));
  assert.equal(vllmLibraryModels().length, 1);
  const entry = vllmLibraryEntry(folder);
  assert.equal(entry.source, folder); assert.equal(entry.toolParser, 'hermes'); assert.equal(entry.reasoningParser, 'qwen3');
  assert.equal(vllmLibraryEntry(folder).id, entry.id);
  assert.throws(() => vllmLibraryEntry(temporary.path), /complete downloaded/);
  unlinkSync(join(folder, 'model.safetensors')); assert.equal(vllmLibraryModels().length, 0);
  assert.throws(() => vllmLibraryEntry(folder), /complete downloaded/);
});
test('a Safetensors download must include checkpoint configuration', () => {
  assert.throws(() => selectModelFiles({ repo: 'test/model', revision: 'a'.repeat(40), files: [{ path: 'model.safetensors', bytes: 100 }] }, 'safetensors'), /config.json/);
});
