/** Client-safe filters: adapters and calibration/draft weights are not chat models. */
export function isImageProjector(path: string): boolean {
  return /^mmproj(?:[-_.].*)?\.gguf$/i.test(path.split(/[\\/]/).at(-1) || "");
}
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
