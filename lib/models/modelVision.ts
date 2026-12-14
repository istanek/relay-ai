import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isImageProjector, isModelWeightFile } from "./modelFiles";

export type ModelFile = { path: string; bytes: number; sha256?: string; blobId?: string };
export type ImageSupport = { status: "unprepared" | "prepared" | "unavailable" | "invalid"; canPrepare: boolean; reason?: string; projector?: string; bytes?: number };
export type ModelSnapshot = { directory: string; metadataPath: string; raw: string; metadata: Record<string, unknown> & { repo: string; revision: string; files: string[] }; modelPath: string };

export function modelRelativePath(path: string): string {
  if (!path || path.length > 240 || path.includes("\\") || isAbsolute(path) || path.split("/").some(part => !/^[\w.()+ -]+$/.test(part) || /^\.+$/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error("Invalid model snapshot path.");
  return path;
}

/** Reject links even when they happen to point back into the managed directory. */
export function modelPathInside(root: string, path: string): string {
  const base = resolve(root), target = resolve(base, path), rel = relative(base, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error("Model file is outside the managed snapshot.");
  let current = base;
  for (const part of ["", ...rel.split(sep).filter(Boolean)]) {
    if (part) current = join(current, part);
    try { if (lstatSync(current).isSymbolicLink()) throw new Error("Model snapshot paths must not contain symbolic links."); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return target;
}

export function managedModelSnapshot(file: string, root: string): ModelSnapshot | undefined {
  const target = modelPathInside(root, file), rel = relative(resolve(root), target);
  if (!rel || !isModelWeightFile(target)) return;
  if (rel.split(sep).some(part => part.startsWith("."))) throw new Error("Unpublished model staging files cannot be prepared.");
  const info = lstatSync(target);
  if (!info.isFile()) throw new Error("The model must be a regular file.");
  // The model's own folder and up to seven above it, below the root. They are listed before the loop on purpose: with
  // the step to the parent in the loop's header (`depth++, folder = dirname(folder)`) the production build left that one
  // call unbound, so 2.9.0 and 3.0.0 failed with "dirname is not defined" on Load for every model whose
  // spark-model.json is in a folder above its own, as a split model's in a subfolder is (owner's report, 2026-12-13).
  // The source was right and every test ran the source; scripts/check-built-references.mjs reads the build.
  const folders: string[] = [];
  let above = dirname(target);
  while (folders.length < 8 && above !== resolve(root)) {
    folders.push(above);
    above = dirname(above);
  }
  for (const folder of folders) {
    const metadataPath = modelPathInside(root, join(folder, "spark-model.json"));
    let metaInfo;
    try { metaInfo = lstatSync(metadataPath); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    if (!metaInfo.isFile() || metaInfo.size > 1024 * 1024) throw new Error("Invalid model snapshot metadata.");
    const raw = readFileSync(metadataPath, "utf8"), metadata = JSON.parse(raw);
    // Imported files have no verified Hugging Face origin. Keep their text loading unchanged.
    if (metadata?.importedFrom && !metadata.repo) return;
    if (!metadata || metadata.format !== "gguf" || typeof metadata.repo !== "string" || !/^[\w-]+\/[\w.-]+$/.test(metadata.repo) || metadata.repo.includes("..") || !/^[a-f0-9]{40}$/.test(metadata.revision) || !Array.isArray(metadata.files) || metadata.files.length > 10000 || metadata.files.some((value: unknown) => typeof value !== "string")) throw new Error("This model has no valid pinned Hugging Face snapshot. Download it through the model library to prepare image support.");
    metadata.files.forEach(modelRelativePath);
    const modelPath = relative(folder, target).split(sep).join("/");
    if (!metadata.files.includes(modelPath)) throw new Error("The model is not included in its snapshot manifest.");
    return { directory: folder, metadataPath, raw, metadata, modelPath };
  }
}

const modelFamily = (path: string) => basename(path).replace(/\.gguf$/i, "").replace(/-\d+-of-\d+$/i, "")
  .replace(/[-_](?:BF16|F16|F32|(?:UD-)?(?:I?Q|TQ)[1-8](?:_[A-Z0-9]+)*|(?:MXFP|NVFP)[48](?:_MOE)?)$/i, "").toLowerCase();

export function selectImageProjector(files: ModelFile[], modelPath?: string): ModelFile | undefined {
  const candidates = files.filter(file => isImageProjector(file.path));
  if (!candidates.length) return;
  let selected: ModelFile;
  if (candidates.length === 1) selected = candidates[0];
  else {
    // Canonical precision variants in one directory describe the same component.
    // Unknown/named projectors still require explicit pairing; prefer F16 for
    // compatibility rather than downloading the larger F32 alternative.
    const folders = new Set(candidates.map(file => file.path.split("/").slice(0, -1).join("/")));
    const canonical = candidates.every(file => /^mmproj-(?:F16|BF16|F32)\.gguf$/i.test(basename(file.path))) && candidates.some(file => basename(file.path).toLowerCase() === "mmproj-f16.gguf");
    // Some converters put the full model name before the projector precision.
    // Treat those as alternatives only with an exact family match to the chosen
    // weights. Never use fuzzy name similarity to pair different models.
    const named = Boolean(modelPath) && candidates.every(file => /^mmproj-.+-(?:F16|BF16|F32|Q8_0)\.gguf$/i.test(basename(file.path))
      && modelFamily(basename(file.path).replace(/^mmproj-/i, "")) === modelFamily(modelPath!));
    if (folders.size !== 1 || (!canonical && !named)) throw new Error("This repository has several image projectors with ambiguous model pairing. Use a repository with one matching projector or configure the runtime manually.");
    const rank = (file: ModelFile) => ["F16", "BF16", "F32", "Q8_0"].indexOf(basename(file.path).match(/-(F16|BF16|F32|Q8_0)\.gguf$/i)![1].toUpperCase());
    selected = [...candidates].sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path))[0];
  }
  modelRelativePath(selected.path);
  const directory = selected.path.split("/").slice(0, -1).join("/");
  if (modelPath && directory && !modelPath.startsWith(directory + "/")) throw new Error("The available image projector belongs to a different model directory. Configure an explicit matching runtime instead.");
  if (modelPath) {
    const families = new Set(files.filter(file => isModelWeightFile(file.path) && (!directory || file.path.startsWith(directory + "/"))).map(file => modelFamily(file.path)));
    if (families.size > 1 || families.size === 1 && !families.has(modelFamily(modelPath))) throw new Error("This repository contains different model families without an explicit image-projector mapping. Automatic image preparation cannot safely pair them; configure the matching runtime manually.");
  }
  if (!Number.isSafeInteger(selected.bytes) || selected.bytes <= 0 || !(/^[a-f0-9]{64}$/.test(selected.sha256 || "") || /^[a-f0-9]{40}$/.test(selected.blobId || ""))) throw new Error("The image projector needs a verified size and checksum in the pinned repository manifest.");
  return selected;
}

export function snapshotProjector(snapshot: ModelSnapshot): ModelFile | undefined {
  const value = snapshot.metadata.imageProjector as ModelFile | undefined;
  if (value === undefined) return;
  if (!value || typeof value.path !== "string" || !isImageProjector(value.path) || !snapshot.metadata.files.includes(value.path)) throw new Error("Invalid image projector metadata.");
  return selectImageProjector([value], snapshot.modelPath);
}

export function projectorFile(snapshot: ModelSnapshot, file: ModelFile): string {
  const path = modelPathInside(snapshot.directory, modelRelativePath(file.path)), info = lstatSync(path);
  if (!info.isFile() || info.size !== file.bytes) throw new Error("The prepared image projector has changed. Restore the verified original component or download a fresh model snapshot before loading it.");
  return path;
}

export async function verifyModelFile(path: string, file: ModelFile, signal?: AbortSignal): Promise<void> {
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink() || before.size !== file.bytes) throw new Error("Image projector integrity check failed.");
  const hash = createHash(file.sha256 ? "sha256" : "sha1");
  if (!file.sha256) hash.update(`blob ${file.bytes}\0`);
  for await (const chunk of createReadStream(path, { signal, highWaterMark: 4 * 1024 * 1024 })) hash.update(chunk);
  const after = lstatSync(path);
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || after.isSymbolicLink() || hash.digest("hex") !== (file.sha256 || file.blobId)) throw new Error("Image projector integrity check failed. The existing file was left unchanged.");
}

export function modelImageSupport(file: string, root: string): ImageSupport {
  const unavailable: ImageSupport = { status: "unavailable", canPrepare: false, reason: "Automatic image preparation requires a model downloaded from a pinned Hugging Face snapshot. Imported and externally managed models keep their existing configuration." };
  if (relative(resolve(root), resolve(file)).startsWith("..") || isAbsolute(relative(resolve(root), resolve(file)))) return unavailable;
  try {
    const snapshot = managedModelSnapshot(file, root);
    if (!snapshot) return unavailable;
    const projector = snapshotProjector(snapshot);
    if (!projector) return { status: "unprepared", canPrepare: true, reason: "Check the original model revision for a matching image component." };
    try { projectorFile(snapshot, projector); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "unprepared", canPrepare: true, projector: projector.path, bytes: projector.bytes, reason: "The image component is missing. Prepare image support to download it again without changing the text weights." };
      throw error;
    }
    return { status: "prepared", canPrepare: false, projector: projector.path, bytes: projector.bytes, reason: "Image component is ready. Load or reload the model; image support is confirmed by the running server." };
  } catch (error) { return { status: "invalid", canPrepare: false, reason: (error as Error).message }; }
}

export async function preparedProjector(file: string, root: string, signal?: AbortSignal): Promise<string | undefined> {
  const rel = relative(resolve(root), resolve(file));
  if (rel.startsWith("..") || isAbsolute(rel)) return;
  const snapshot = managedModelSnapshot(file, root);
  if (!snapshot) return;
  const projector = snapshotProjector(snapshot);
  if (!projector) return;
  const path = projectorFile(snapshot, projector);
  await verifyModelFile(path, projector, signal);
  // Revalidate paths/metadata after asynchronous file hashing, before passing them to a child.
  const latest = managedModelSnapshot(file, root);
  if (latest?.raw !== snapshot.raw) throw new Error("The model snapshot changed during image preparation. Retry loading the model.");
  return projectorFile(latest, projector);
}
