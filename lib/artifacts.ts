import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname } from "node:path";
import { displayPath, resolveInside } from "./workspace";
import { assertOperationMayCommit } from "./operationEffects";

export const MAX_IMAGE_BYTES = 24 * 1024 * 1024;
export const MAX_PDF_BYTES = 64 * 1024 * 1024;
export function readPdfArtifact(path: string, root: string) {
  const file = resolveInside(path, root), stat = statSync(file);
  if (extname(file).toLowerCase() !== ".pdf" || !stat.isFile() || stat.size > MAX_PDF_BYTES) throw new Error("Expected a PDF document no larger than 64 MiB in this workspace.");
  const bytes = readFileSync(file);
  if (!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r|\n)/.test(bytes.subarray(0, 10).toString("ascii"))) throw new Error("This file does not have a valid PDF header.");
  return { bytes, mime: "application/pdf", name: basename(file), sha256: createHash("sha256").update(bytes).digest("hex") };
}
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
/**
 * Saves a generated image. Without a requested path it gets a new name under images/. A requested path is used as given;
 * replacing an existing file there is allowed only when the caller says so (a specialist's assigned output).
 */
/** The format a requested image path asks for, or null when it is not one an image can be saved as. */
export const imagePathFormat = (path: string): "png" | "jpeg" | "webp" | null =>
  (/\.(png|jpe?g|webp)$/i.exec(path)?.[1].toLowerCase().replace("jpg", "jpeg") as "png" | "jpeg" | "webp" | undefined) ?? null;

/**
 * Why an image cannot be saved at a requested path, or null. Asked before the image is generated: the service is slow
 * and paid, and a path it can never be saved at used to be found only afterwards (audit 2026-11-11).
 */
export function imageTargetProblem(requested: { path: string; replace: boolean }, root: string): string | null {
  if (!imagePathFormat(requested.path)) return "An image path must end in .png, .jpg, .jpeg or .webp.";
  let target: string;
  try { target = resolveInside(requested.path, root); } catch (error) { return error instanceof Error ? error.message : String(error); }
  if (!existsSync(target)) return null;
  if (statSync(target).isDirectory()) return `${requested.path} is a folder. Name the image file.`;
  return requested.replace ? null : `${requested.path} already exists. Choose a new path; an image is never written over an existing file.`;
}

export function saveImageArtifact(bytes: Buffer, root: string, requested?: { path: string; replace: boolean }) {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error("Generated image exceeds 24 MiB or is empty.");
  const type = imageType(bytes), path = requested?.path ?? `images/generated-${randomUUID()}.${type.extension}`;
  const target = resolveInside(path, root);
  const problem = requested && imageTargetProblem(requested, root);
  if (problem) throw new Error(problem);
  const replaced = existsSync(target);
  assertOperationMayCommit();
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes, { flag: requested?.replace ? "w" : "wx" });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (readImageArtifact(path, root).sha256 !== sha256) throw new Error("Image changed immediately after saving.");
  return { path: displayPath(target, root), bytes: bytes.length, sha256, verified: true, replaced };
}
/**
 * The built-in browser's screenshot, named by its content: the same picture
 * gets the same path, so a repeated capture is not new evidence to the run's
 * progress guard and leaves no second file. A different file already under that
 * name (edited by hand) is never overwritten: a longer name is used instead.
 */
export function saveBrowserScreenshot(bytes: Buffer, root: string) {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error("The screenshot is empty or larger than 24 MiB.");
  if (imageType(bytes).mime !== "image/png") throw new Error("The browser returned a screenshot that is not a PNG.");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  for (const name of [sha256.slice(0, 10), sha256.slice(0, 20), `${sha256.slice(0, 10)}-${randomUUID().slice(0, 8)}`]) {
    const path = `screenshots/browser-${name}.png`, target = resolveInside(path, root);
    if (existsSync(target)) {
      let same = false;
      try { same = readImageArtifact(path, root).sha256 === sha256; } catch { /* A folder, a huge or unreadable file: not ours. */ }
      if (same) return { path, bytes: bytes.length, sha256, verified: true, replaced: false, reused: true };
      continue;
    }
    assertOperationMayCommit();
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: "wx" });
    if (readImageArtifact(path, root).sha256 !== sha256) throw new Error("The screenshot changed immediately after saving.");
    return { path, bytes: bytes.length, sha256, verified: true, replaced: false, reused: false };
  }
  throw new Error("Could not find a free name for the screenshot in screenshots/.");
}

/** Only known document types may be handed to the desktop's default application. */
const OPENABLE = [".html", ".htm", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf"];
export function openableArtifactPath(path: string, root: string) {
  const target = resolveInside(path, root);
  if (!OPENABLE.includes(extname(target).toLowerCase()) || !statSync(target).isFile()) throw new Error("Only HTML pages, pictures and PDF documents in this workspace can be opened outside the app.");
  if (extname(target).toLowerCase() === ".pdf") readPdfArtifact(path, root);
  return target;
}
