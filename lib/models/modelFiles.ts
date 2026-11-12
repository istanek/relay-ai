/** Client-safe filters: adapters and calibration/draft weights are not chat models. */
export function isImageProjector(path: string): boolean {
  return /^mmproj(?:[-_.].*)?\.gguf$/i.test(path.split(/[\\/]/).at(-1) || "");
}
export function isModelWeightFile(path: string): boolean {
  const name = path.split(/[\\/]/).at(-1) || "";
  return /\.gguf$/i.test(name) && !isImageProjector(path) && !/^(?:imatrix|mtp|lilicorr)(?:[-_.]|$)/i.test(name);
}
