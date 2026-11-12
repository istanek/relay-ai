import { randomUUID, createHash } from "node:crypto";
import { open, realpath, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import sharp from "sharp";
import type { Attachment } from "../types";
import { displayPath, resolveInside } from "./workspace";

export const MAX_IMAGE_EVIDENCE_BYTES = 24 * 1024 * 1024;
export const MAX_IMAGE_EVIDENCE_PIXELS = 40_000_000;
export const MAX_IMAGE_EVIDENCE_EDGE = 1536;
export const MAX_IMAGE_EVIDENCE_OUTPUT = 2 * 1024 * 1024;
export const MAX_DELEGATED_IMAGES = 4;
const formats: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
const extensions: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

/** Only decoded pixels enter model context; metadata/text never contains the data URL. */
async function prepare(bytes: Buffer, name: string, expectedMime: string, path: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!bytes.length || bytes.length > MAX_IMAGE_EVIDENCE_BYTES) throw new Error("Image evidence must be nonempty and at most 24 MiB.");
  if (!Object.values(formats).includes(expectedMime)) throw new Error("Image evidence supports PNG, JPEG, GIF and WebP only.");
  try {
    const input = sharp(bytes, { limitInputPixels: MAX_IMAGE_EVIDENCE_PIXELS, failOn: "warning", animated: false });
    const metadata = await input.metadata();
    if (!metadata.format || formats[metadata.format] !== expectedMime) throw new Error("type");
    const width = metadata.width, height = metadata.pageHeight || metadata.height;
    if (!width || !height || width * height > MAX_IMAGE_EVIDENCE_PIXELS) throw new Error("dimensions");
    const rotated = [5, 6, 7, 8].includes(metadata.orientation || 1);
    const originalWidth = rotated ? height : width, originalHeight = rotated ? width : height;
    const image = await input.rotate().resize({ width: MAX_IMAGE_EVIDENCE_EDGE, height: MAX_IMAGE_EVIDENCE_EDGE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 90 }).toBuffer({ resolveWithObject: true });
    signal?.throwIfAborted();
    if (image.data.length > MAX_IMAGE_EVIDENCE_OUTPUT) throw new Error("output");
    const attachment: Attachment = { id: randomUUID(), name, mime: "image/webp", kind: "image", text: "",
      data: `data:image/webp;base64,${image.data.toString("base64")}`,
      note: `${originalWidth} × ${originalHeight}; model view ${image.info.width} × ${image.info.height}${(metadata.pages || 1) > 1 ? "; first frame only" : ""}` };
    return { attachment, metadata: { path, name, mime: expectedMime, width: originalWidth, height: originalHeight,
      viewedWidth: image.info.width, viewedHeight: image.info.height, imageMime: attachment.mime,
      bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
      frames: metadata.pages || 1, firstFrameOnly: (metadata.pages || 1) > 1,
      resized: image.info.width !== originalWidth || image.info.height !== originalHeight } };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && error.message === "type") throw new Error("Image content does not match its PNG, JPEG, GIF or WebP type.");
    throw new Error("Image could not be decoded safely. Use a valid PNG, JPEG, GIF or WebP of at most 40 million pixels.");
  }
}

export async function readImageEvidence(path: string, workspace: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (typeof path !== "string" || path.length > 4096 || /^(?:[a-z][a-z0-9+.-]*:\/\/|data:|file:)/i.test(path)) throw new Error("Use a local image path inside the workspace.");
  const mime = extensions[extname(path).toLowerCase()];
  if (!mime) throw new Error("Image evidence supports PNG, JPEG, GIF and WebP files only.");
  const target = resolveInside(path, workspace), canonical = await realpath(target);
  resolveInside(canonical, workspace);
  const file = await open(canonical, "r");
  let bytes: Buffer;
  try {
    const info = await file.stat(), current = await stat(resolveInside(target, workspace));
    if (!info.isFile() || info.dev !== current.dev || info.ino !== current.ino) throw new Error("Image changed while being opened. Try reading it again.");
    if (!info.size || info.size > MAX_IMAGE_EVIDENCE_BYTES) throw new Error("Image evidence must be nonempty and at most 24 MiB.");
    let stamp = info.mtimeMs, previous: Buffer | undefined;
    // Windows can settle a just-written file's timestamp backwards while its
    // bytes stay unchanged. Re-read at most twice, requiring identical bytes
    // AND a stable timestamp; actual content/identity changes still fail.
    for (let attempt = 0; ; attempt++) {
      // Read at most the checked size plus one byte; growth cannot bypass the cap.
      const bounded = Buffer.alloc(info.size + 1); let length = 0;
      while (length < bounded.length) {
        signal?.throwIfAborted();
        const result = await file.read(bounded, length, bounded.length - length, length);
        if (!result.bytesRead) break;
        length += result.bytesRead;
      }
      const after = await file.stat(), named = await stat(resolveInside(target, workspace));
      bytes = bounded.subarray(0, length);
      if (length !== info.size || after.size !== info.size || named.dev !== info.dev || named.ino !== info.ino
        || (previous && !previous.equals(bytes))) throw new Error("Image changed while being read. Try again.");
      if (after.mtimeMs === stamp) break;
      if (attempt === 2) throw new Error("Image changed while being read. Try again.");
      previous = bytes; stamp = after.mtimeMs;
    }
  } finally { await file.close(); }
  return prepare(bytes, basename(target), mime, displayPath(target, workspace).replaceAll("\\", "/"), signal);
}

export async function attachmentImageEvidence(attachment: Pick<Attachment, "name" | "mime" | "data" | "kind">, signal?: AbortSignal) {
  if (attachment.kind !== "image" || attachment.data.length > Math.ceil(MAX_IMAGE_EVIDENCE_BYTES / 3) * 4 + 100) throw new Error("Image attachment is unsupported or larger than 24 MiB.");
  const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]*={0,2})$/.exec(attachment.data);
  if (!match || match[1] !== attachment.mime) throw new Error("Only local PNG, JPEG, GIF and WebP image attachments can be forwarded.");
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.toString("base64") !== match[2]) throw new Error("Image attachment contains invalid base64 data.");
  return prepare(bytes, attachment.name.slice(0, 240), attachment.mime, "", signal);
}
