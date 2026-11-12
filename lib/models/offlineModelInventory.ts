// Filesystem inventory only. This module must not load a local model runtime.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, isAbsolute, resolve } from "node:path";
import { modelHome } from "./modelLibrary";
import { resolveInside } from "../tools/workspace";
import type { OfflineModel } from "./offlineModels";

export function readSnapshotJson(file: string): Record<string, unknown> | null {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) return null;
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

export function managedSnapshot(file: string): string | undefined {
  try {
    const root = resolve(modelHome());
    let folder = lstatSync(file).isDirectory() ? file : dirname(file);
    while (folder !== root) {
      const rel = relative(root,folder);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) return;
      resolveInside(folder,root);
      if (lstatSync(folder).isSymbolicLink()) return;
      const metadata = readSnapshotJson(join(folder,"spark-model.json"));
      if (metadata && (Array.isArray(metadata.files) || Array.isArray(metadata.importedFrom))) return folder;
      folder = dirname(folder);
    }
  } catch { /* External or unrecognized files are never deleted by the library. */ }
}

/** Inventory is separate from llama.cpp's loadable GGUF catalog. Only published
 * snapshots are listed; hidden download staging and history records are not models. */
export function listSafetensorsModels(): OfflineModel[] {
  const found: OfflineModel[] = [];
  const root = modelHome();
  if (!existsSync(root)) return found;
  const scan = (folder: string, depth: number) => {
    const metadata = readSnapshotJson(join(folder, "spark-model.json"));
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
        const config = readSnapshotJson(join(folder, "config.json")), text = config?.text_config as Record<string,unknown> | undefined;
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
