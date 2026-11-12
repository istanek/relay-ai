import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { getSetting } from "../storage/db";
import { layoutKind, localLaunch, modelLayout } from "./localModels";
import { localWindowSetting } from "./localModelConnection";
import { checkpointBytes, contextMemory, CTX_CHECKPOINTS, memoryPlan, runtimeOverhead } from "./modelFit";
import { modelHardware } from "./modelHardware";
import { modelHome } from "./modelLibrary";
import type { ModelMemoryMetadata } from "./modelFitTypes";
import type { LocalWindowFacts } from "./localWindow";

const SHARD = /^(.*)-(\d+)-of-(\d+)\.gguf$/i;
/** Every shard of a split model, which llama-server loads together. */
function weightBytes(file: string): number {
  const shard = basename(file).match(SHARD);
  if (!shard) return statSync(file).size;
  return readdirSync(dirname(file)).filter(name => { const match = name.match(SHARD); return match && match[1] === shard[1] && match[3] === shard[3]; })
    .reduce((sum, name) => sum + statSync(join(dirname(file), name)).size, 0);
}

const layouts = new Map<string, { stamp: string; layout: ModelMemoryMetadata; bytes: number }>();
function modelFacts(file: string) {
  const info = statSync(file), stamp = `${info.size}|${info.mtimeMs}`, cached = layouts.get(file);
  if (cached?.stamp === stamp) return cached;
  const entry = { stamp, layout: modelLayout(file), bytes: weightBytes(file) };
  if (layouts.size >= 16) layouts.delete(layouts.keys().next().value!);
  layouts.set(file, entry);
  return entry;
}

/**
 * The facts behind the local server window (lib/models/localWindow.ts) for Settings and Diagnostics:
 * the saved values, the model running (or last loaded) and what its server reports, and a memory
 * estimate on the same planning budget as the download check. Reads no server; the running
 * server's figures are the ones recorded when this app started it.
 */
export async function localWindowFacts(): Promise<LocalWindowFacts> {
  const launch = localLaunch(), file = launch?.file ?? (getSetting("models.lastLoadedFile") || null);
  const facts: LocalWindowFacts = { ...localWindowSetting(), model: null, trained: null, launched: launch?.ctx ?? null, reported: launch?.reported ?? null,
    slots: launch?.slots ?? null, memory: null, checkpointMinStep: launch?.checkpointMinStep ?? null, ctxCheckpoints: launch?.ctxCheckpoints ?? null,
    checkpointBytes: null, kind: launch?.kind ?? null };
  if (!file) return facts;
  let model: ReturnType<typeof modelFacts>;
  try { model = modelFacts(file); } catch { return facts; }
  const kind = facts.kind ?? layoutKind(model.layout);
  // Before a load, the checkpoints the app will ask for (lib/models/localModels.ts); after it, what the launch recorded.
  const checkpoints = !kind ? null : launch ? launch.ctxCheckpoints : CTX_CHECKPOINTS;
  const layout = contextMemory(model.layout, { slots: launch?.slots ?? undefined, checkpoints: checkpoints ?? undefined });
  // Custom runtime options (cache types, parallel slots) change the cache; the download check calls that unknown too.
  if (layout && !process.env.LLAMA_EXTRA_ARGS?.trim()) {
    const plan = memoryPlan(await modelHardware(modelHome()), process.env.LLAMA_NGL === "0");
    if (plan.capacity) facts.memory = { baseBytes: model.bytes + runtimeOverhead(model.bytes) + layout.fixed, perToken: layout.perToken, budget: plan.capacity };
  }
  return { ...facts, model: basename(file, ".gguf"), trained: model.layout.context ?? null, kind, ctxCheckpoints: checkpoints,
    checkpointBytes: kind ? checkpointBytes(model.layout) : null };
}
