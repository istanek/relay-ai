import type { HardwareSnapshot, ModelFit, ModelMemoryMetadata } from "./modelFitTypes";
const GiB = 1024 ** 3;
const size = (n: number) => `${(n / GiB).toFixed(1)} GiB`;
// Only conventional full-attention decoder caches. MLA, recurrent/hybrid and sliding
// window models intentionally remain unknown rather than receiving a false green badge.
const fullAttention = new Set(["llama", "qwen2", "qwen3", "gptneox", "gpt2", "falcon", "mistral"]);
export function estimateKv(metadata: ModelMemoryMetadata, context: number): number | null {
  const { layers, embedding, heads, kvHeads, keyLength, valueLength } = metadata;
  if (!fullAttention.has(metadata.architecture || "") || !layers || !embedding || !heads || !kvHeads) return null;
  if (![layers, embedding, heads, kvHeads, context].every(n => Number.isSafeInteger(n) && n > 0) || layers > 1000 || embedding > 131072 || heads > 1024 || kvHeads > heads || context > 1000000) return null;
  const key = keyLength || embedding / heads, value = valueLength || embedding / heads;
  if (![key, value].every(n => Number.isSafeInteger(n) && n > 0 && n <= 4096)) return null;
  // F16 key + value cache, one context. Runtime overrides/batching are not assumed.
  return layers * kvHeads * (key + value) * 2 * context;
}
export function assessModelFit(input: { hardware: HardwareSnapshot; weightBytes: number; downloadBytes: number; metadata?: ModelMemoryMetadata; contextTokens: number; customRuntime?: boolean; cpuOnly?: boolean }): ModelFit {
  const { hardware: h, weightBytes: weights, downloadBytes } = input, metadata = input.metadata || {};
  const contextTokens = Math.max(1, Math.min(input.contextTokens, metadata.context || input.contextTokens));
  const kvBytes = input.customRuntime ? null : estimateKv(metadata, contextTokens), overheadBytes = Math.max(GiB, weights * .2);
  const minimum = weights + overheadBytes, estimatedBytes = kvBytes === null ? null : minimum + kvBytes;
  const result: ModelFit = { status: "unknown", title: "Memory fit is not fully verified", reasons: [], suggestions: [], hardware: h, downloadBytes, weightBytes: weights,
    contextTokens, kvBytes, overheadBytes, estimatedBytes, memoryBudget: null, memoryLabel: "GPU memory", diskEnough: h.diskFree === null ? null : h.diskFree >= downloadBytes + 256 * 1024 ** 2, alternatives: [] };
  const reason = (text: string) => result.reasons.push(text), suggest = (text: string) => result.suggestions.push(text);
  const unified = h.gpus.some(g => g.unified), discrete = h.gpus.filter(g => g.total !== null && !g.unified).sort((a, b) => b.total! - a.total!);
  const gpu = discrete[0], ramBudget = Math.max(0, h.ramTotal - Math.max(4 * GiB, h.ramTotal * .2));
  let capacity: number | null = null, available: number | null = null;
  if (unified && !input.cpuOnly) {
    capacity = h.ramTotal * .7; available = Math.min(capacity, Math.max(0, h.ramAvailable - GiB)); result.memoryLabel = "Shared memory planning budget";
    reason("The estimate reserves 30% of unified memory for the system. This is a planning allowance, not a measured GPU allocation limit.");
  } else if (gpu && !input.cpuOnly) {
    capacity = Math.max(0, gpu.total! - Math.max(512 * 1024 ** 2, gpu.total! * .1)); available = gpu.free === null ? null : Math.max(0, gpu.free - Math.max(512 * 1024 ** 2, gpu.total! * .1));
    result.memoryLabel = `${gpu.name} usable VRAM estimate`;
  } else if (input.cpuOnly) {
    capacity = ramBudget; available = Math.max(0, h.ramAvailable - 2 * GiB); result.memoryLabel = "CPU RAM planning budget";
    reason("The app is configured for CPU inference. A memory fit does not imply acceptable response speed.");
  }
  result.memoryBudget = capacity;
  if (!Number.isSafeInteger(weights) || weights <= 0) reason("Weight size is unavailable or invalid.");
  else if (capacity !== null && (estimatedBytes ?? minimum) > capacity) {
    result.status = "not-recommended"; result.title = "Not recommended for this computer";
    reason(`${estimatedBytes === null ? "Weights plus runtime reserve alone need" : "Estimated model, runtime and context memory need"} ${size(estimatedBytes ?? minimum)}, above the ${size(capacity)} planning budget.`);
    if (weights < capacity && kvBytes !== null) suggest("Use a shorter context in Settings > Agent or choose a smaller model/quantization.");
    else suggest("Choose a smaller model or a smaller quantized variant. A remote server with more memory is another option.");
    if (gpu && ramBudget > minimum) reason("Some weights might run in system RAM with CPU offload, but that requires server tuning and may be much slower; it is not a full-GPU recommendation.");
  } else if (capacity !== null) {
    if (estimatedBytes !== null && available !== null && available >= estimatedBytes && !input.cpuOnly) { result.status = "fits"; result.title = "Likely to fit in memory"; reason("The selected weights, estimated context cache and runtime reserve fit the planning budget with current memory headroom."); }
    else { result.status = "caution"; result.title = "May fit, with limitations"; }
    if (available !== null && available < (estimatedBytes ?? minimum)) { reason(`Only ${size(available)} is currently available after the reserve. Other applications or loaded models may be using memory.`); suggest("Close unused GPU applications or unload another model, then refresh the check."); }
    if (available === null) reason("Currently free GPU memory could not be measured.");
  } else {
    reason("GPU capacity is unknown, so this app cannot recommend full-GPU inference from the detected configuration.");
    suggest("Check the GPU driver and free GPU memory, or use a smaller GGUF with a separately configured CPU server.");
  }
  if (kvBytes === null) { reason("Context-cache memory could not be estimated reliably for this model/runtime. The displayed minimum excludes that cache; actual use can be higher."); suggest("Check the model card and runtime requirements. A shorter context generally needs less cache memory."); }
  if (!unified && !input.cpuOnly && (h.ramAvailable < 2 * GiB || h.ramTotal < weights + GiB)) {
    if (result.status === "fits") { result.status = "caution"; result.title = "May fit, with limitations"; }
    reason("System RAM has little headroom for loading these weights. Even with enough VRAM, host buffers, memory mapping and CPU offload can cause memory pressure or slow disk paging.");
    suggest("Close unused applications and check host-RAM requirements; consider a smaller variant.");
  }
  if (result.diskEnough === false) { result.status = "not-recommended"; result.title = "Not enough disk space"; reason(`Download needs ${size(downloadBytes)} plus temporary space; only ${size(h.diskFree!)} is free.`); suggest("Free disk space or choose a smaller variant before downloading."); }
  if (result.diskEnough === null) reason("Free disk space could not be checked.");
  reason("This is a memory estimate, not a speed benchmark or proof of architecture/backend support. Parallel requests, custom options and other applications can increase memory use.");
  return result;
}
