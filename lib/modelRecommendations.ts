import { createHash } from "node:crypto";
import { modelCatalog } from "./modelCatalog";
import { checkModelManifest, hubManifest, modelHome, selectModelFiles, type HubManifest } from "./modelLibrary";
import { modelHardware } from "./modelHardware";
import type { ModelRecommendation, ModelRecommendations } from "./modelRecommendationTypes";

// Only public, code-owned repository IDs. Coalesce metadata requests, not hardware
// reports. One caller leaving must not abort another caller's shared metadata load.
const manifests = new Map<string, { expires: number; pending: boolean; value: Promise<HubManifest> }>();
async function catalogManifest(repo: string, refresh: boolean) {
  const identity = createHash("sha256").update(`${process.env.HF_TOKEN || ""}:${process.env.NODE_ENV === "test" ? process.env.SPARK_HF_TEST_URL || "" : ""}`).digest("hex");
  const key = `${repo}:${identity}`, cached = manifests.get(key);
  if (cached && (cached.pending || !refresh && cached.expires > Date.now())) return cached.value;
  const entry = { expires: 0, pending: true, value: hubManifest(repo, "main", AbortSignal.timeout(15000)) };
  if (manifests.size >= 8) manifests.delete(manifests.keys().next().value!);
  manifests.set(key, entry);
  try { const value = await entry.value; entry.expires = Date.now() + 5 * 60000; return value; }
  catch (error) { entry.expires = Date.now() + 30000; throw error; }
  finally { entry.pending = false; }
}
function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) { void promise.catch(() => {}); return Promise.reject(signal.reason); }
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
export function suggestedStarter(models: ModelRecommendation[]): string | null {
  const eligible = models.filter(({ assessment: a }) => {
    if (!a || a.diskEnough !== true || a.memoryBudget === null || a.status === "not-recommended" || a.status === "unknown") return false;
    if (a.status === "fits") return true;
    // A provisional starter is explicitly not a verified cache fit. Leave extra
    // headroom and suppress the pick when current memory is occupied/unknown.
    if (a.kvBytes !== null || process.env.LLAMA_EXTRA_ARGS?.trim() || process.env.LLAMA_NGL === "0") return false;
    const h = a.hardware, needed = a.weightBytes + a.overheadBytes + 4 * 1024 ** 3, unified = h.gpus.some(g => g.unified);
    if (!unified && h.ramTotal < a.weightBytes + 1024 ** 3) return false;
    const free = unified ? h.ramAvailable - 1024 ** 3 : Math.max(0, ...h.gpus.map(g => g.free === null || g.total === null ? 0 : g.free - Math.max(512 * 1024 ** 2, g.total * .1)));
    return h.ramAvailable > 2 * 1024 ** 3 && needed <= Math.min(a.memoryBudget, free);
  });
  // Prefer a complete fit; otherwise the larger MoE is a provisional starting
  // choice when there is headroom. This is a product preference, not a benchmark.
  return eligible.find(m => m.assessment?.status === "fits")?.id || eligible.find(m => m.id === "qwen36-35b")?.id || eligible[0]?.id || null;
}
export async function recommendedModels(signal?: AbortSignal, refresh = false): Promise<ModelRecommendations> {
  signal?.throwIfAborted();
  const hardware = await modelHardware(modelHome(), refresh);
  const models = await Promise.all(modelCatalog.map(async (model): Promise<ModelRecommendation> => {
    try {
      const manifest = await untilAborted(catalogManifest(model.repo, refresh), signal);
      selectModelFiles(manifest, "gguf", model.file); // Missing/incomplete builds stay unavailable.
      const assessment = await checkModelManifest(manifest, model.file, AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]), refresh, hardware);
      return { ...model, manifest, assessment, error: "" };
    } catch {
      signal?.throwIfAborted();
      return { ...model, manifest: null, assessment: null, error: "Could not verify this build on Hugging Face. Refresh to retry, or use the search below." };
    }
  }));
  return { hardware, models, suggestedId: suggestedStarter(models), checkedAt: Date.now() };
}
