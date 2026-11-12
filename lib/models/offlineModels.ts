import { lstatSync, realpathSync } from "node:fs";
import { rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, relative, isAbsolute, sep } from "node:path";
import { listLocalModels, localServerState, type LocalModel } from "./localModels";
import { modelHome, listDownloads } from "./modelLibrary";
import { resolveInside } from "../tools/workspace";
import { setExternalModelsHidden } from "./localModelVisibility";
import { removeTree } from "../platform/removeTree";
import { listSafetensorsModels, managedSnapshot, readSnapshotJson } from "./offlineModelInventory";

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

/** Combine the independent Safetensors inventory with llama.cpp's GGUF catalog. */
export function listOfflineModels(): OfflineModel[] {
  const gguf: OfflineModel[] = listLocalModels().map(model => ({ ...model, format: "gguf", availability: "loadable", deleteDirectory: managedSnapshot(model.file) }));
  return [...gguf, ...listSafetensorsModels()].sort((a,b) => a.name.localeCompare(b.name));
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
  const metadata = readSnapshotJson(join(target, "spark-model.json"));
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
