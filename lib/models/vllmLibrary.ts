import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { listSafetensorsModels } from './offlineModelInventory';
import type { VllmModel, VllmSettings } from './vllmTypes';

/** Only complete, published library snapshots can become managed vLLM entries. */
export function vllmLibraryModels() {
  return listSafetensorsModels().filter(model => model.availability !== 'incomplete')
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
  // NVIDIA's model card documents these parsers for this exact checkpoint.
  // Other Nemotron generations share model_type, but not necessarily the template.
  const nemotronLightning = architecture === 'nemotron_h' && found.repo === 'nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4';
  // vLLM's Inkling 2 recipe uses its inkling parsers for both (vLLM 0.35 and later register the architecture).
  const inkling2 = ['inkling2', 'inkling2_loop'].includes(architecture);
  return { id: 'hf-' + createHash('sha256').update(found.file).digest('hex').slice(0, 20),
    name: found.repo || found.name, source: found.file,
    toolParser: inkling2 ? 'inkling' : qwenHybrid || nemotronLightning ? 'qwen3_coder' : qwen3 || architecture === 'qwen2' ? 'hermes' : '',
    reasoningParser: inkling2 ? 'inkling' : nemotronLightning ? 'nemotron_v3' : qwen3 || qwenHybrid ? 'qwen3' : '', textOnly: true };
}

/**
 * Load fills a saved entry's empty parsers with its checkpoint's recommended ones and keeps them: served without its
 * tool parser, a model answers every agent request with HTTP 400, and without its reasoning parser its thinking is
 * shown as the answer. A parser already saved is never replaced. Returns the settings to save, or null for no change.
 */
export function withRecommendedParsers(config: VllmSettings, id: string): VllmSettings | null {
  const recommended = vllmParserSuggestions(config.models.filter(model => model.id === id))[id];
  return recommended ? { ...config, models: config.models.map(model => model.id === id ? { ...model, ...recommended } : model) } : null;
}

/** Suggestions require a complete known library snapshot; never change saved overrides. */
export function vllmParserSuggestions(models: VllmModel[]) {
  const suggestions: Record<string, Pick<VllmModel, 'toolParser' | 'reasoningParser'>> = {};
  for (const model of models) {
    if (model.toolParser && model.reasoningParser) continue;
    try {
      const defaults = vllmLibraryEntry(model.source);
      const toolParser = model.toolParser || defaults.toolParser, reasoningParser = model.reasoningParser || defaults.reasoningParser;
      if (toolParser !== model.toolParser || reasoningParser !== model.reasoningParser) suggestions[model.id] = { toolParser, reasoningParser };
    } catch { /* Manual or incomplete checkpoints keep explicitly configured parsers. */ }
  }
  return suggestions;
}
