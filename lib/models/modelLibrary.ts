import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, statfsSync, writeFileSync, createReadStream, linkSync, unlinkSync } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { agentHome } from "../memory/agentMemory";
import { setSetting } from "../storage/db";
import { resolveInside } from "../tools/workspace";
import { saveConfigValues, validateApiKey } from "../security/credentials";
import { ensureLlamaRuntime, llamaExecutable, nativeRuntimeStatus, runtimeSupport } from "./nativeRuntime";
import { modelHardware } from "./modelHardware";
import { assessModelFit } from "./modelFit";
import { ggufMemoryMetadata } from "./modelMemoryMetadata";
import { localWindowSetting } from "./localModelConnection";
import { usesVllm, vllmSettings } from "./vllmSettings";
import { requestedWindow } from "./localWindow";
import type { HardwareSnapshot, ModelFit, ModelMemoryMetadata } from "./modelFitTypes";
import { isModelWeightFile } from "./modelFiles";
import { replaceFile } from "../platform/replaceFile";
import { wait } from "../platform/limits";
import { managedModelSnapshot, modelPathInside, modelRelativePath, selectImageProjector, snapshotProjector, verifyModelFile, type ModelSnapshot } from "./modelVision";
export { llamaExecutable } from "./nativeRuntime";

export type ModelFormat = "gguf" | "safetensors";
type HubFile = { path: string; bytes: number; sha256?: string; blobId?: string };
export type HubModel = { id: string; downloads: number; gated: boolean };
export type HubManifest = { repo: string; revision: string; files: HubFile[] };
export type DownloadJob = { id: string; repo: string; kind?: "model" | "image-support"; modelFile?: string; status: "downloading" | "completed" | "cancelled" | "failed" | "interrupted"; phase?: "runtime" | "model"; downloaded: number; total: number; file: string; destination: string; error: string; created: number };
const globalJobs = globalThis as typeof globalThis & { sparkModelDownloads?: Map<string, DownloadJob & { controller?: AbortController }> };
const jobs = () => globalJobs.sparkModelDownloads ??= new Map();
export function modelHome() {
  const home = agentHome() || join(tmpdir(), `spark-chat-ephemeral-${process.pid}`);
  return join(home, "models");
}
export function librarySettings() { return { directory: modelHome(), llamaExecutable: llamaExecutable(), runtimeInstalled: existsSync(llamaExecutable()), native: nativeRuntimeStatus(), tokenConfigured: Boolean(process.env.HF_TOKEN) }; }
export function saveLibrarySettings(input: { llamaExecutable?: string; token?: string; removeToken?: boolean }) {
  if (input.llamaExecutable !== undefined && (!isAbsolute(input.llamaExecutable) || !statSync(input.llamaExecutable).isFile())) throw new Error("Choose the full path to an installed llama-server executable.");
  const token = input.token ? validateApiKey(input.token) : "";
  if (token && input.removeToken) throw new Error("Choose replacing or removing the token.");
  if (input.llamaExecutable !== undefined) setSetting("models.llamaExecutable", input.llamaExecutable);
  if (token || input.removeToken) saveConfigValues({ HF_TOKEN: input.removeToken ? "" : token }, input.removeToken ? ["HF_TOKEN"] : []);
  return librarySettings();
}
function repoId(value: string) {
  if (!/^[\w-]+\/[\w.-]+$/.test(value) || value.includes("..")) throw new Error("Use a Hugging Face repository ID, such as unsloth/Qwen3-0.6B-GGUF.");
  return value;
}
function safeFile(value: string) {
  if (!value || value.length > 240 || value.split("/").some(part => !/^[\w.()+ -]+$/.test(part) || /^\.+$/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error("Unsupported model filename.");
  return value;
}
const hubOrigin = () => {
  // Test-only override is deliberately limited to loopback.
  if (process.env.SPARK_HF_TEST_URL && process.env.NODE_ENV === "test") {
    const url = new URL(process.env.SPARK_HF_TEST_URL); if (["127.0.0.1", "localhost"].includes(url.hostname)) return url.origin;
  }
  return "https://huggingface.co";
};
/**
 * weights: the body is a model file, so the whole request has no time limit. One hour used to end every download that
 * the line could not finish in it, 54 GiB on anything under 130 Mbit/s. What still ends one: Cancel, closing the app,
 * and a server that sends nothing at all, which the transport gives up on by itself (undici: five minutes of silence).
 */
async function hubFetch(path: string, signal?: AbortSignal, weights = false, range?: string) {
  let url = new URL(path, hubOrigin());
  for (let redirects = 0; redirects < 6; redirects++) {
    const origin = url.origin;
    const permitted = origin === hubOrigin() || url.protocol === "https:" && /(?:^|\.)(?:huggingface\.co|hf\.co|xethub\.com|cloudfront\.net|amazonaws\.com)$/.test(url.hostname);
    if (!permitted || url.username || url.password) throw new Error("Unexpected Hugging Face download host.");
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.any([...(signal ? [signal] : []), ...(weights ? [] : [AbortSignal.timeout(30000)])]), headers: { ...(origin === hubOrigin() && process.env.HF_TOKEN ? { authorization: `Bearer ${process.env.HF_TOKEN}` } : {}), ...(range ? { range } : {}) } });
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get("location"); await response.body?.cancel(); if (!location) throw new Error("Invalid download redirect."); url = new URL(location, url); continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Hugging Face returned HTTP ${response.status}.${[401,403].includes(response.status) ? " Add a Hugging Face read token and accept the model's license on its repository page." : ""}`); }
    return response;
  }
  throw new Error("Too many download redirects.");
}
export async function searchHubModels(query: string, format: ModelFormat, author = "", signal?: AbortSignal): Promise<HubModel[]> {
  const q = new URLSearchParams({ search: query.slice(0,160), filter: format, sort: "downloads", direction: "-1", limit: "30" });
  if (author === "unsloth") q.set("author", "unsloth");
  const data = await (await hubFetch(`/api/models?${q}`, signal)).json();
  if (!Array.isArray(data)) throw new Error("Invalid model catalog.");
  return data.slice(0,30).map(item => ({ id: repoId(String(item.id)), downloads: Number(item.downloads) || 0, gated: Boolean(item.gated) }));
}
export async function hubManifest(repo: string, revision = "main", signal?: AbortSignal): Promise<HubManifest> {
  repoId(repo); if (!/^(main|[a-f0-9]{40})$/.test(revision)) throw new Error("Invalid repository revision.");
  const data = await (await hubFetch(`/api/models/${repo}/revision/${revision}?blobs=true`, signal)).json();
  if (!/^[a-f0-9]{40}$/.test(data.sha) || !Array.isArray(data.siblings)) throw new Error("Model metadata lacks an immutable revision.");
  if (revision !== "main" && data.sha !== revision) throw new Error("Repository metadata does not match the requested immutable revision.");
  const files = data.siblings.filter((f: { rfilename?: string }) => /\.(gguf|safetensors|json|model|txt|tiktoken|jinja|jinja2)$/i.test(f.rfilename || "") || /^README\.md$/i.test(f.rfilename || "")).flatMap((f: { rfilename: string; size?: number; lfs?: { size: number; sha256: string }; blobId?: string }) => {
    try { safeFile(f.rfilename); } catch { return []; }
    const bytes = f.lfs?.size ?? f.size;
    if (!Number.isSafeInteger(bytes) || Number(bytes) < 0) return [];
    return [{ path: f.rfilename, bytes: Number(bytes), sha256: /^[a-f0-9]{64}$/.test(f.lfs?.sha256 || "") ? f.lfs!.sha256 : undefined, blobId: /^[a-f0-9]{40}$/.test(f.blobId || "") ? f.blobId : undefined }];
  });
  return { repo, revision: data.sha, files };
}
export function selectModelFiles(manifest: HubManifest, format: ModelFormat, file?: string): HubFile[] {
  if (format === "safetensors") {
    const selected = manifest.files.filter(f => !/\.gguf$/i.test(f.path));
    if (!selected.some(f => /\.safetensors$/i.test(f.path))) throw new Error("This repository has no Safetensors weights.");
    if (!selected.some(f => f.path === 'config.json')) throw new Error('This repository has no root config.json. Choose a complete checkpoint repository.');
    return selected;
  }
  const selected = manifest.files.find(f => f.path === file && isModelWeightFile(f.path));
  if (!selected) throw new Error("Choose a GGUF file from the repository.");
  const shard = selected.path.match(/^(.*)-(\d+)-of-(\d+)\.gguf$/i);
  if (!shard) return [selected];
  const total = Number(shard[3]);
  const parts = manifest.files.filter(f => { const m = f.path.match(/^(.*)-(\d+)-of-(\d+)\.gguf$/i); return m && m[1] === shard[1] && Number(m[3]) === total; });
  if (parts.length !== total || new Set(parts.map(f => Number(f.path.match(/-(\d+)-of-/)![1]))).size !== total || parts.some(f => { const n = Number(f.path.match(/-(\d+)-of-/)![1]); return n < 1 || n > total; })) throw new Error("The GGUF shard set is incomplete.");
  return parts.sort((a,b) => a.path.localeCompare(b.path));
}
/**
 * The image projector that goes with a GGUF download, or why none does. A projector the repository has is left out
 * when it cannot be paired with the chosen weights with certainty (selectImageProjector refuses,
 * lib/models/modelVision.ts): the weights are a complete text model without it, the review says why, and Prepare image
 * support on the installed model gives the same reason. Until 2026-11-30 the refusal left the compatibility check
 * without a result, so a repository with a GGUF the pairing did not know could not be downloaded at all (owner's
 * report: unsloth/Inkling-2-Mini-GGUF, whose dspark drafter counted as a second model).
 */
function downloadProjector(manifest: HubManifest, format: ModelFormat, file?: string): { projector?: HubFile; withheld?: string } {
  if (format !== "gguf") return {};
  try { return { projector: selectImageProjector(manifest.files, file) }; }
  catch (error) { return { withheld: (error as Error).message }; }
}
function preparedModelFiles(manifest: HubManifest, format: ModelFormat, file?: string): HubFile[] {
  const weights = selectModelFiles(manifest, format, file), { projector } = downloadProjector(manifest, format, file);
  return projector ? [...weights, projector] : weights;
}
const memoryHeaders = new Map<string, ModelMemoryMetadata>();
async function downloadAssessment(manifest: HubManifest, format: ModelFormat, file: string | undefined, readHeader: boolean, signal?: AbortSignal, refresh = false, hardware?: HardwareSnapshot): Promise<ModelFit> {
  const selected = preparedModelFiles(manifest, format, file), key = `${manifest.repo}@${manifest.revision}/${file || ""}`;
  if (refresh) memoryHeaders.delete(key);
  let metadata = memoryHeaders.get(key) || {};
  if (format === "gguf" && readHeader && !memoryHeaders.has(key)) {
    try {
      // Read at most 512 KiB of metadata, never the complete model. Servers that ignore
      // Range are cancelled after the prefix. Remote code/model instructions are not run.
      const limit = 512 * 1024, response = await hubFetch(`/${manifest.repo}/resolve/${manifest.revision}/${selected[0].path.split("/").map(encodeURIComponent).join("/")}`, signal, false, `bytes=0-${limit - 1}`);
      const reader = response.body?.getReader(); if (reader) {
        const chunks: Uint8Array[] = []; let length = 0;
        try { while (length < limit) { const { done, value } = await reader.read(); if (done) break; const part = value.subarray(0, limit - length); chunks.push(part); length += part.length; } }
        finally { await reader.cancel().catch(() => {}); }
        metadata = ggufMemoryMetadata(Buffer.concat(chunks));
      }
      if (memoryHeaders.size >= 32) memoryHeaders.delete(memoryHeaders.keys().next().value!);
      memoryHeaders.set(key, metadata);
    } catch { signal?.throwIfAborted(); /* An unverified cache estimate must not become a false green badge. */ }
  }
  signal?.throwIfAborted();
  // The window a load would start this model with (lib/models/localModels.ts launchContext); the fit clamps it to the trained context.
  const context = format === 'safetensors' && usesVllm() ? vllmSettings().contextTokens : requestedWindow(localWindowSetting()).tokens;
  const fit = assessModelFit({ hardware: hardware || await modelHardware(modelHome(), refresh), weightBytes: selected.filter(f => /\.(gguf|safetensors)$/i.test(f.path)).reduce((sum, f) => sum + f.bytes, 0), downloadBytes: selected.reduce((sum, f) => sum + f.bytes, 0), metadata,
    contextTokens: context, customRuntime: !!process.env.LLAMA_EXTRA_ARGS?.trim(), cpuOnly: process.env.LLAMA_NGL === "0" });
  const { projector, withheld } = downloadProjector(manifest, format, file);
  if (projector) {
    fit.imageComponent = { file: projector.path, bytes: projector.bytes };
    fit.reasons.push("Includes the image projector. Image encoding adds runtime memory beyond these file sizes; support is confirmed only after the server loads it.");
  } else if (withheld) fit.imageWithheld = withheld;
  signal?.throwIfAborted();
  if (format === "gguf") for (const candidate of manifest.files.filter(f => isModelWeightFile(f.path) && Number(f.path.match(/-(\d+)-of-\d+\.gguf$/i)?.[1] || 1) === 1)) {
    try { const bytes = preparedModelFiles(manifest, format, candidate.path).reduce((sum, f) => sum + f.bytes, 0); if (bytes < fit.weightBytes && bytes > 0) fit.alternatives.push({ file: candidate.path, bytes }); } catch { /* Incomplete shards are not alternatives. */ }
  }
  fit.alternatives.sort((a, b) => b.bytes - a.bytes); fit.alternatives = fit.alternatives.slice(0, 5);
  return fit;
}
export async function checkModelManifest(manifest: HubManifest, file: string, signal?: AbortSignal, refresh = false, hardware?: HardwareSnapshot) {
  return downloadAssessment(manifest, "gguf", file, true, signal, refresh, hardware);
}
export async function checkModelDownload(repo: string, revision: string, format: ModelFormat, file?: string, signal?: AbortSignal, refresh = false) {
  if (!["gguf", "safetensors"].includes(format) || !/^[a-f0-9]{40}$/.test(revision)) throw new Error("Choose a pinned model variant first.");
  const manifest = await hubManifest(repo, revision, signal);
  return downloadAssessment(manifest, format, file, true, signal, refresh);
}
export class ModelFitWarning extends Error {
  assessment: ModelFit;
  constructor(assessment: ModelFit) { super("This model is not recommended for this computer. Review the memory check and explicitly choose to download anyway, or pick a smaller model."); this.assessment = assessment; }
}
function journal(job: DownloadJob) {
  const directory = modelPathInside(modelHome(), ".downloads"); mkdirSync(directory, { recursive: true });
  const { controller: _controller, ...record } = job as DownloadJob & { controller?: AbortController };
  const path = modelPathInside(modelHome(), join(directory, `${job.id}.json`)), temp = modelPathInside(modelHome(), path + ".tmp");
  writeFileSync(temp, JSON.stringify(record)); replaceFile(temp, path);
}
export function listDownloads(): DownloadJob[] {
  let directory = "";
  try { directory = modelPathInside(modelHome(), ".downloads"); } catch { /* Retain in-memory transfer failures without traversing an unsafe journal. */ }
  const records = new Map<string, DownloadJob>();
  if (directory && existsSync(directory)) for (const name of readdirSync(directory).filter(n => /^[a-f0-9-]+\.json$/.test(n)).slice(-100)) {
    try { const job = JSON.parse(readFileSync(modelPathInside(modelHome(), join(directory, name)), "utf8")); if (job.status === "downloading" && !jobs().has(job.id)) { job.status = "interrupted"; job.error = "App closed during download. Start the download again."; } records.set(job.id, job); } catch { /* Incomplete or redirected journal. */ }
  }
  for (const [id, job] of jobs()) { const { controller: _controller, ...record } = job; records.set(id, record); }
  return [...records.values()].sort((a,b) => b.created - a.created).slice(0,30);
}
export function cancelDownload(id: string) { const job = jobs().get(id); if (job?.status === "downloading") job.controller?.abort(); return { cancelled: Boolean(job) }; }
function newJob(repo: string, total: number, destination: string) {
  if ([...jobs().values()].some(job => job.status === "downloading")) throw new Error("Finish or cancel the current model download first.");
  modelPathInside(modelHome(), modelHome()); mkdirSync(modelHome(), { recursive: true });
  const disk = statfsSync(modelHome()); if (disk.bavail * disk.bsize < total + 256 * 1024 * 1024) throw new Error("Not enough free disk space for this model.");
  const job = { id: randomUUID(), repo, status: "downloading" as const, downloaded: 0, total, file: "", destination, error: "", created: Date.now(), controller: new AbortController() };
  journal(job); jobs().set(job.id, job); return job as DownloadJob & { controller: AbortController };
}
async function downloadModelFile(job: DownloadJob & { controller: AbortController }, manifest: HubManifest, file: HubFile, stage: string) {
  job.controller.signal.throwIfAborted(); job.file = file.path; journal(job);
  const path = modelPathInside(modelHome(), modelPathInside(stage, safeFile(file.path))); mkdirSync(dirname(path), { recursive: true });
  const response = await hubFetch(`/${manifest.repo}/resolve/${manifest.revision}/${file.path.split("/").map(encodeURIComponent).join("/")}`, job.controller.signal, true);
  let handle: Awaited<ReturnType<typeof open>>;
  try { handle = await open(modelPathInside(modelHome(), modelPathInside(stage, file.path)), "wx"); }
  catch (error) { await response.body?.cancel().catch(() => {}); throw error; }
  let count = 0;
  const sha = createHash("sha256"), git = createHash("sha1").update(`blob ${file.bytes}\0`);
  try {
    if (!response.body) throw new Error("Download returned no content.");
    const reader = response.body.getReader();
    try { for (;;) {
      const { value: chunk, done } = await reader.read(); if (done) break;
      job.controller.signal.throwIfAborted(); count += chunk.length;
      if (count > file.bytes) throw new Error("Download is larger than the repository manifest.");
      sha.update(chunk); git.update(chunk); await handle.writeFile(chunk); job.downloaded += chunk.length;
    } } finally { await reader.cancel().catch(() => {}); }
  } finally { await handle.close(); }
  if (count !== file.bytes || (file.sha256 && sha.digest("hex") !== file.sha256) || (!file.sha256 && file.blobId && git.digest("hex") !== file.blobId)) throw new Error(`Integrity check failed for ${file.path}.`);
}
/** Windows scanners can briefly hold a completed staging directory. Never retry against unchecked paths or an occupied destination. */
async function publishModelDirectory(stage: string, destination: string, signal: AbortSignal) {
  const root = modelHome(), delays = [20, 40, 60, 80, 100];
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    modelPathInside(root, stage); modelPathInside(root, destination);
    if (existsSync(destination)) throw new Error("This model version is already installed.");
    try { renameSync(stage, destination); return; }
    catch (error) {
      if (process.platform !== "win32" || attempt >= delays.length || !["EPERM", "EBUSY", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await wait(delays[attempt], signal);
    }
  }
}

async function downloadFiles(job: DownloadJob & { controller: AbortController }, manifest: HubManifest, selected: HubFile[], format: ModelFormat, autoSetup: boolean, runtimeId?: string) {
  const stage = join(modelHome(), ".downloads", job.id);
  try {
    modelPathInside(modelHome(), stage); mkdirSync(stage, { recursive: true });
    if (autoSetup) { job.phase = "runtime"; journal(job); await ensureLlamaRuntime(job.controller.signal); }
    job.controller.signal.throwIfAborted(); job.phase = "model"; journal(job);
    for (const file of selected) await downloadModelFile(job, manifest, file, stage);
    job.controller.signal.throwIfAborted();
    writeFileSync(modelPathInside(modelHome(), join(stage, "spark-model.json")), JSON.stringify({ repo: manifest.repo, revision: manifest.revision, format, runtime: runtimeId, files: selected.map(f => f.path), ...(format === "gguf" ? { imageProjector: selectImageProjector(selected) } : {}) }));
    mkdirSync(modelPathInside(modelHome(), dirname(job.destination)), { recursive: true });
    await publishModelDirectory(stage, job.destination, job.controller.signal); job.status = "completed";
  } catch (error) {
    // Remove only files owned by this download; no recursive delete of user folders.
    for (const file of selected) { try { await unlink(modelPathInside(modelHome(), modelPathInside(stage, file.path))); } catch { /* absent or unsafe */ } }
    // Stop waits on this state. Publish it only after async cleanup, so shutdown/profile
    // teardown cannot race a late journal write (especially with Windows file locks).
    job.status = job.controller.signal.aborted ? "cancelled" : "failed"; job.error = job.status === "cancelled" ? "Download cancelled." : (error as Error).message;
  } finally { try { journal(job); } catch { /* A changed library path must not trigger an unhandled rejection. */ } }
}
export async function startModelDownload(repo: string, revision: string, format: ModelFormat, file?: string, options: { runtime?: string; autoSetup?: boolean; acknowledgeRisk?: boolean } = {}) {
  if (!["gguf", "safetensors"].includes(format)) throw new Error("Unsupported model format.");
  const support = runtimeSupport(options.runtime || "llama");
  if (options.autoSetup && ((!support.automatic && !existsSync(llamaExecutable())) || !["llama", "unsloth"].includes(options.runtime || "llama"))) throw new Error(support.reason);
  if (options.autoSetup && format !== "gguf") throw new Error("Automatic native setup requires a GGUF model. Safetensors need a separately managed server.");
  const manifest = await hubManifest(repo, revision), selected = preparedModelFiles(manifest, format, file);
  const variant = format === "gguf" ? basename(file!).replace(/-\d+-of-\d+(?=\.gguf$)/i, "").replace(/\.gguf$/i, "") : "safetensors";
  const destination = resolveInside(`${repo}/${manifest.revision.slice(0,12)}/${safeFile(variant)}`, modelHome());
  if (existsSync(destination)) throw new Error("This model version is already installed.");
  const fit = await downloadAssessment(manifest, format, file, false);
  if (fit.status === "not-recommended" && !options.acknowledgeRisk) throw new ModelFitWarning(fit);
  const job = newJob(repo, selected.reduce((sum, f) => sum + f.bytes, 0), destination);
  void downloadFiles(job, manifest, selected, format, Boolean(options.autoSetup), options.runtime);
  const { controller: _controller, ...record } = job; return record;
}

async function imagePreparation(file: string, signal?: AbortSignal) {
  const snapshot = managedModelSnapshot(file, modelHome());
  if (!snapshot) throw new Error("Image preparation is available only for models downloaded through this library from a pinned Hugging Face revision.");
  const manifest = await hubManifest(snapshot.metadata.repo, snapshot.metadata.revision, signal);
  const weights = selectModelFiles(manifest, "gguf", snapshot.modelPath);
  // Do not attach an unrelated repository's projector to a file absent from its snapshot.
  for (const weight of weights) {
    if (!snapshot.metadata.files.includes(weight.path)) throw new Error("The complete model is not included in its pinned snapshot.");
    const path = modelPathInside(modelHome(), modelPathInside(snapshot.directory, modelRelativePath(weight.path)));
    if (!statSync(path).isFile() || statSync(path).size !== weight.bytes) throw new Error("The downloaded model weights differ from their pinned snapshot. Restore the original model before preparing image support.");
  }
  const recorded = snapshotProjector(snapshot);
  const projector = recorded ? manifest.files.find(candidate => candidate.path === recorded.path && candidate.bytes === recorded.bytes && candidate.sha256 === recorded.sha256 && candidate.blobId === recorded.blobId) : selectImageProjector(manifest.files, snapshot.modelPath);
  if (!projector) throw new Error(recorded ? "The saved projector does not match the pinned model revision." : "This model revision does not provide an image projector. It remains available for text; use a vision model for image input.");
  selectImageProjector([projector]);
  const target = modelPathInside(modelHome(), modelPathInside(snapshot.directory, projector.path));
  const present = existsSync(target);
  if (present) await verifyModelFile(target, projector, signal);
  const fit = assessModelFit({ hardware: await modelHardware(modelHome()), weightBytes: weights.reduce((sum, weight) => sum + weight.bytes, 0) + projector.bytes,
    downloadBytes: present ? 0 : projector.bytes, contextTokens: requestedWindow(localWindowSetting()).tokens, customRuntime: !!process.env.LLAMA_EXTRA_ARGS?.trim(), cpuOnly: process.env.LLAMA_NGL === "0" });
  fit.imageComponent = { file: projector.path, bytes: projector.bytes };
  fit.reasons.push("Only the missing image component is downloaded. The memory estimate includes the existing text model and projector, but image encoding can need additional memory.");
  return { snapshot, manifest, projector, target, present, fit };
}

export async function checkModelImageSupport(file: string, signal?: AbortSignal): Promise<ModelFit> {
  return (await imagePreparation(file, signal)).fit;
}

function unchangedSnapshot(file: string, snapshot: ModelSnapshot) {
  const current = managedModelSnapshot(file, modelHome());
  if (!current || current.directory !== snapshot.directory || current.raw !== snapshot.raw) throw new Error("The model snapshot changed during preparation. Its existing files were left unchanged; retry preparation.");
  return current;
}

export async function prepareModelImageSupport(file: string, options: { acknowledgeRisk?: boolean } = {}) {
  const preparation = await imagePreparation(file);
  const { snapshot, manifest, projector, target, present, fit } = preparation;
  unchangedSnapshot(file, snapshot);
  if (fit.diskEnough === false || fit.status === "not-recommended" && !options.acknowledgeRisk) throw new ModelFitWarning(fit);
  const job = newJob(manifest.repo, present ? 0 : projector.bytes, snapshot.directory);
  job.kind = "image-support"; job.modelFile = file; job.phase = "model"; job.file = projector.path; journal(job);
  void (async () => {
    const stage = join(modelHome(), ".downloads", job.id);
    let metadataTemp = "";
    try {
      modelPathInside(modelHome(), stage); mkdirSync(stage, { recursive: true });
      if (!present) await downloadModelFile(job, manifest, projector, stage);
      else await verifyModelFile(modelPathInside(modelHome(), target), projector, job.controller.signal);
      job.controller.signal.throwIfAborted();
      unchangedSnapshot(file, snapshot);
      const publishTarget = modelPathInside(modelHome(), modelPathInside(snapshot.directory, projector.path));
      if (!present) {
        mkdirSync(dirname(publishTarget), { recursive: true });
        modelPathInside(modelHome(), publishTarget);
        // link is atomic and never replaces an existing file, including one created while downloading.
        linkSync(modelPathInside(modelHome(), modelPathInside(stage, projector.path)), publishTarget);
      } else if (target !== publishTarget) throw new Error("The image projector path changed during preparation.");
      const metadata = { ...snapshot.metadata, files: [...new Set([...snapshot.metadata.files, projector.path])], imageProjector: projector };
      metadataTemp = modelPathInside(modelHome(), join(snapshot.directory, `.spark-model-${job.id}.tmp`));
      writeFileSync(metadataTemp, JSON.stringify(metadata), { flag: "wx" });
      unchangedSnapshot(file, snapshot);
      renameSync(metadataTemp, modelPathInside(modelHome(), snapshot.metadataPath));
      job.status = "completed";
    } catch (error) {
      job.status = job.controller.signal.aborted ? "cancelled" : "failed";
      job.error = job.status === "cancelled" ? "Image preparation cancelled. The text model was left unchanged." : (error as Error).message;
    } finally {
      // Only unique staging paths are removed. A valid projector published before a metadata
      // error is retained, so the next explicit preparation can verify and reuse it.
      try { unlinkSync(modelPathInside(modelHome(), modelPathInside(stage, projector.path))); } catch { /* absent */ }
      if (metadataTemp) try { unlinkSync(modelPathInside(modelHome(), metadataTemp)); } catch { /* absent */ }
      try { journal(job); } catch { /* In-memory failure remains available if the journal path changed. */ }
    }
  })();
  const { controller: _controller, ...record } = job; return record;
}
export async function importModelFiles(files: string[], label: string, server?: string) {
  const destination = resolveInside(`imported/${randomUUID()}`, modelHome());
  const job = newJob(label, files.reduce((sum, file) => sum + statSync(file).size, 0), destination);
  const stage = modelPathInside(modelHome(), join(modelHome(), ".downloads", job.id)); mkdirSync(stage, { recursive: true });
  void (async () => {
    try {
      for (const file of files) {
        job.controller.signal.throwIfAborted(); job.file = basename(file);
        const before = statSync(file), handle = await open(resolveInside(safeFile(basename(file)), stage), "wx");
        try { for await (const chunk of createReadStream(file, { signal: job.controller.signal, highWaterMark: 4 * 1024 * 1024 })) { await handle.writeFile(chunk); job.downloaded += chunk.length; } }
        finally { await handle.close(); }
        const after = statSync(file); if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error("The source model changed during import.");
      }
      writeFileSync(modelPathInside(modelHome(), join(stage, "spark-model.json")), JSON.stringify({ importedFrom: files, server }));
      job.controller.signal.throwIfAborted(); mkdirSync(modelPathInside(modelHome(), dirname(destination)), { recursive: true });
      await publishModelDirectory(stage, destination, job.controller.signal); job.status = "completed";
    } catch (error) {
      for (const file of files) { try { await unlink(modelPathInside(modelHome(), modelPathInside(stage, basename(file)))); } catch { /* absent or unsafe */ } }
      job.status = job.controller.signal.aborted ? "cancelled" : "failed"; job.error = (error as Error).message;
    }
    finally { try { journal(job); } catch { /* Keep in-memory failure when the journal path changed. */ } }
  })();
  const { controller: _controller, ...record } = job; return record;
}

export async function stopModelDownloads() {
  for (const job of jobs().values()) if (job.status === "downloading") job.controller?.abort();
  const deadline = Date.now() + 5000;
  while ([...jobs().values()].some(job => job.status === "downloading") && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
}
(globalThis as typeof globalThis & { __sparkChatStopDownloads?: () => Promise<void> }).__sparkChatStopDownloads = stopModelDownloads;
