import { isAbsolute, relative, resolve } from "node:path";
import { getSetting, setSetting } from "../storage/db";

export const modelPathKey = (file: string) => process.platform === "win32" ? resolve(file).toLowerCase() : resolve(file);
export function isExternalModel(file: string, root: string) {
  const path = relative(resolve(root), resolve(file));
  return path === ".." || path.startsWith("..\\") || path.startsWith("../") || isAbsolute(path);
}
export function hiddenExternalModels(): Set<string> {
  try {
    const value: unknown = JSON.parse(getSetting("models.hiddenExternalFiles") || "[]");
    return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && isAbsolute(item)).map(modelPathKey) : []);
  } catch { return new Set(); }
}
/** This controls inventory only; it never deletes external files. */
export function setExternalModelsHidden(files: string[], root: string, hidden: boolean) {
  const paths = hiddenExternalModels();
  for (const file of files) {
    if (!isAbsolute(file) || !isExternalModel(file, root)) continue;
    if (hidden) paths.add(modelPathKey(file)); else paths.delete(modelPathKey(file));
  }
  setSetting("models.hiddenExternalFiles", JSON.stringify([...paths]));
}
