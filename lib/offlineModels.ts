import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, relative, isAbsolute, resolve, sep } from "node:path";
import { listLocalModels, localServerState, type LocalModel } from "./localModels";
import { modelHome, listDownloads } from "./modelLibrary";
import { resolveInside } from "./workspace";
import { setExternalModelsHidden } from "./localModelVisibility";
import { removeTree } from "./removeTree";

export type OfflineModel = LocalModel & {
  format: "gguf" | "safetensors";
  availability: "loadable" | "external-server" | "incomplete";
  reason?: string;
  quantization?: string;
  repo?: string;
  revision?: string;
  requestedRuntime?: string;
  deleteDirectory?: string;
};

function smallJson(file: string): Record<string, unknown> | null {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) return null;
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

function managedSnapshot(file: string): string | undefined {
  try {
    const root = resolve(modelHome());
    let folder = lstatSync(file).isDirectory() ? file : dirname(file);
    while (folder !== root) {
      const rel = relative(root,folder);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) return;
      resolveInside(folder,root);
      if (lstatSync(folder).isSymbolicLink()) return;
      const metadata = smallJson(join(folder,"spark-model.json"));
      if (metadata && (Array.isArray(metadata.files) || Array.isArray(metadata.importedFrom))) return folder;
      folder = dirname(folder);
    }
  } catch { /* External or unrecognized files are never deleted by the library. */ }
}

/** Inventory is separate from llama.cpp's loadable GGUF catalog. Only published
 * snapshots are listed; hidden download staging and history records are not models. */
export function listOfflineModels(): OfflineModel[] {
  const found: OfflineModel[] = listLocalModels().map(model => ({ ...model, format: "gguf", availability: "loadable", deleteDirectory: managedSnapshot(model.file) }));
  const root = modelHome();
  if (!existsSync(root)) return found;
  const scan = (folder: string, depth: number) => {
    const metadata = smallJson(join(folder, "spark-model.json"));
    if (metadata?.format === "safetensors" && Array.isArray(metadata.files) && metadata.files.length <= 10000) {
      const files = metadata.files.filter((file): file is string => typeof file === "string");
      const weights = files.filter(file => /\.safetensors$/i.test(file));
      if (weights.length) {
        let bytes = 0, missing = files.length !== metadata.files.length;
        for (const file of new Set(files)) {
          try {
            // A manifest is downloaded data; never follow its paths outside the snapshot.
            if (file.includes("\\") || file.startsWith("/") || file.split("/").some(part => !part || part === "." || part === ".." || part.includes(":"))) throw new Error("Invalid snapshot path");
            const path = resolveInside(file, folder), info = lstatSync(path);
            if (!info.isFile() || info.isSymbolicLink() || (/\.safetensors$/i.test(file) && !info.size)) throw new Error("Missing model file");
            bytes += info.size;
          } catch { missing = true; }
        }
        const config = smallJson(join(folder, "config.json")), text = config?.text_config as Record<string,unknown> | undefined;
        const quant = config?.quantization_config as Record<string,unknown> | undefined;
        const quantization = quant && /NVFP4/i.test(JSON.stringify(quant)) ? "NVFP4" : typeof quant?.quant_method === "string" ? quant.quant_method.slice(0,80) : "";
        const repo = typeof metadata.repo === "string" && /^[\w-]+\/[\w.-]+$/.test(metadata.repo) && !metadata.repo.includes("..") ? metadata.repo : undefined;
        const context = Number(text?.max_position_embeddings ?? config?.max_position_embeddings);
        found.push({
          file: folder, name: repo || basename(folder), bytes, format: "safetensors", availability: missing ? "incomplete" : "external-server",
          architecture: typeof config?.model_type === "string" ? config.model_type.slice(0,100) : "", trainedContext: Number.isSafeInteger(context) && context > 0 ? context : 0,
          loaded: false, server: "", quantization, repo,
          deleteDirectory: managedSnapshot(folder),
          revision: typeof metadata.revision === "string" && /^[a-f0-9]{40}$/.test(metadata.revision) ? metadata.revision : undefined,
          requestedRuntime: ["vllm","sglang"].includes(String(metadata.runtime)) ? String(metadata.runtime) : undefined,
          reason: missing ? "Some downloaded files are missing or unreadable. Restore the complete snapshot before serving it." : "These Safetensors weights are stored on this device. The managed llama.cpp server loads GGUF only. Use a separate inference server that supports this model's architecture and quantization, or download a GGUF variant for native Windows use.",
        });
      }
      return;
    }
    if (depth >= 7) return;
    let entries;
    try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) if (entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith(".")) scan(join(folder, entry.name), depth + 1);
  };
  scan(root,0);
  return found.sort((a,b) => a.name.localeCompare(b.name));
}

/** Called under the local-model mutation lock; never remove external originals. */
export async function deleteOfflineModel(file: string) {
  const models = listOfflineModels(), model = models.find(item => item.file === file);
  if (!model?.deleteDirectory) throw new Error("Only downloaded or imported copies in the agent's model library can be deleted here.");
  const target = resolveInside(model.deleteDirectory,modelHome()), root = realpathSync(modelHome());
  const actual = realpathSync(target), rel = relative(root,actual);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || lstatSync(target).isSymbolicLink()) throw new Error("Model deletion must stay inside the agent's library.");
  if (models.some(item => item.file !== file && item.file.startsWith(target + sep))) throw new Error("This folder contains multiple models; it cannot be deleted as one model.");
  if (listDownloads().some(job => job.status === "downloading" && (job.destination === target || job.destination.startsWith(target + sep)))) throw new Error("Cancel the active transfer before deleting this model.");
  const server = await localServerState();
  if (model.loaded || server.loading === model.name || (model.format === "gguf" && server.running && !server.ours)) throw new Error("Stop the local model server before deleting these model files.");
  // Rename the verified published directory out of the catalog before removal.
  // No manifest-provided path is passed to recursive deletion.
  const trash = resolveInside(`.removing-${randomUUID()}`,modelHome());
  const metadata = smallJson(join(target, "spark-model.json"));
  const originals = Array.isArray(metadata?.importedFrom) ? metadata.importedFrom.filter((path): path is string => typeof path === "string") : [];
  await rename(target,trash);
  const trashRel = relative(root,realpathSync(trash));
  if (!trashRel || trashRel.startsWith("..") || isAbsolute(trashRel) || lstatSync(trash).isSymbolicLink()) throw new Error("Invalid model deletion target.");
  try { await removeTree(trash,{force:false,maxRetries:3,retryDelay:100}); }
  catch { throw new Error(`Some files could not be removed. The remaining files are at ${trash}.`); }
  setExternalModelsHidden(originals, modelHome(), true);
  return { deleted: true, file, bytes: model.bytes };
}

export async function setExternalModelVisible(file: string, visible: boolean) {
  const model = listLocalModels({ includeHiddenExternal: true }).find(item => item.file === file);
  if (!model?.external) throw new Error("Only discovered external models can be hidden or restored here.");
  const server = await localServerState();
  if (!visible && (model.loaded || server.loading === model.name || (server.running && !server.ours))) throw new Error("Stop the local model server before removing this model from the list.");
  setExternalModelsHidden([file], modelHome(), !visible);
  return { file, visible };
}
