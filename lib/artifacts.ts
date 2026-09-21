import { createHash, randomUUID } from "node:crypto";
import { readFileSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, extname } from "node:path";
import { displayPath, resolveInside } from "./workspace";

export const MAX_IMAGE_BYTES = 24 * 1024 * 1024;
export function imageType(bytes: Buffer): { mime: string; extension: string } {
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return { mime: "image/png", extension: "png" };
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { mime: "image/jpeg", extension: "jpg" };
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return { mime: "image/webp", extension: "webp" };
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())) return { mime: "image/gif", extension: "gif" };
  throw new Error("Expected a PNG, JPEG, WebP or GIF image.");
}
export function readImageArtifact(path: string, root: string) {
  const file = resolveInside(path, root), stat = statSync(file);
  if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) throw new Error("Image is missing or exceeds 24 MiB.");
  const bytes = readFileSync(file);
  return { bytes, ...imageType(bytes), sha256: createHash("sha256").update(bytes).digest("hex") };
}
export function saveImageArtifact(bytes: Buffer, root: string) {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error("Generated image exceeds 24 MiB or is empty.");
  const type = imageType(bytes), path = `images/generated-${randomUUID()}.${type.extension}`;
  const target = resolveInside(path, root);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes, { flag: "wx" });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (readImageArtifact(path, root).sha256 !== sha256) throw new Error("Image changed immediately after saving.");
  return { path: displayPath(target, root), bytes: bytes.length, sha256, verified: true, replaced: false };
}
export function htmlArtifactPath(path: string, root: string) {
  const target = resolveInside(path, root);
  if (![".html", ".htm"].includes(extname(target).toLowerCase()) || !statSync(target).isFile()) throw new Error("Only HTML files in this workspace can be opened in the browser.");
  return target;
}
