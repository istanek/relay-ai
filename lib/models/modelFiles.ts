/** Client-safe filters: adapters and calibration/draft weights are not chat models. */
export function isImageProjector(path: string): boolean {
  return /^mmproj(?:[-_.].*)?\.gguf$/i.test(path.split(/[\\/]/).at(-1) || "");
}
/**
 * The name a GGUF model goes by: its file's name without the extension and, for a model split into several files,
 * without the part number ("-00001-of-00002"), which says how it was cut up and nothing about the model. It is the name
 * the local server is started with, so it is what a bot and a connection are set to. Until 2026-12-13 a split model
 * went by its first file's whole name; a name saved then still means the same model (sameGgufModel).
 */
export function ggufModelName(file: string): string {
  return (file.split(/[\\/]/).at(-1) || "").replace(/\.gguf$/i, "").replace(/-\d+-of-\d+$/i, "");
}
/** Whether two names are the same GGUF model, with or without a split model's part number. */
export const sameGgufModel = (a: string | null | undefined, b: string | null | undefined): boolean =>
  Boolean(a && b) && (a === b || ggufModelName(a!) === ggufModelName(b!));

/**
 * The GGUF files a repository ships beside a model's weights, by the first part of their name: an importance matrix
 * (imatrix), a drafter for speculative decoding (mtp, dspark, dflash) and a correction component (lilicorr). None of them is a
 * chat model, and each is named after the model it belongs to, so the image pairing must not take one for the weights
 * of a second model (lib/models/modelVision.ts). A kind missing here does not stop a download: its repository then
 * downloads without an image component (lib/models/modelLibrary.ts downloadProjector).
 */
const COMPANION_FILE = /^(?:imatrix|mtp|dspark|dflash|lilicorr)(?:[-_.]|$)/i;
export function isModelWeightFile(path: string): boolean {
  const name = path.split(/[\\/]/).at(-1) || "";
  return /\.gguf$/i.test(name) && !isImageProjector(path) && !COMPANION_FILE.test(name);
}
