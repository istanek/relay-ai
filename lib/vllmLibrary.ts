import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { listOfflineModels } from './offlineModels';
import type { VllmModel } from './vllmTypes';

/** Only complete, published library snapshots can become managed vLLM entries. */
export function vllmLibraryModels() {
  return listOfflineModels().filter(model => model.format === 'safetensors' && model.availability !== 'incomplete')
    .map(model => ({ ...model, availability: 'loadable' as const, server: 'vllm', reason: 'Downloaded checkpoint · loads with vLLM' }));
}
export function vllmLibraryEntry(file: string): VllmModel {
  const found = vllmLibraryModels().find(model => model.file === file);
  if (!found) throw Error('Choose a complete downloaded Safetensors checkpoint.');
  const metadata = JSON.parse(readFileSync(/* turbopackIgnore: true */ join(found.file, 'config.json'), 'utf8'));
  const architecture = metadata.model_type;
  // These families have documented built-in parsers; others remain explicit.
  // No remote Python, custom parser plugin or checkpoint code is executed.
  const qwen3 = ['qwen3', 'qwen3_moe'].includes(architecture);
  const qwenHybrid = ['qwen3_5', 'qwen3_5_moe'].includes(architecture);
  return { id: 'hf-' + createHash('sha256').update(found.file).digest('hex').slice(0, 20),
    name: found.repo || found.name, source: found.file,
    toolParser: qwenHybrid ? 'qwen3_coder' : qwen3 || architecture === 'qwen2' ? 'hermes' : '',
    reasoningParser: qwen3 || qwenHybrid ? 'qwen3' : '', textOnly: true };
}
