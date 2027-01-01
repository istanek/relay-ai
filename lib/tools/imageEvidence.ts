import { randomUUID, createHash } from "node:crypto";
import { readdir, open, realpath, stat } from "node:fs/promises";
import { join, basename, extname } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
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
export function imageRegion(value: string, width: number, height: number) {
  if (!/^\d{1,5},\d{1,5},\d{1,5},\d{1,5}$/.test(value)) throw new Error("Use left,top,width,height in original oriented pixels.");
  const [left, top, w, h] = value.split(",").map(Number);
  if (!w || !h || left + w > width || top + h > height) throw new Error("Crop exceeds image bounds.");
  return { left, top, width: w, height: h };
}

async function prepare(bytes: Buffer, name: string, expectedMime: string, path: string, signal?: AbortSignal, region?: string, edge = MAX_IMAGE_EVIDENCE_EDGE) {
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
    const crop = region ? imageRegion(region, originalWidth, originalHeight) : undefined;
    input.rotate();
    if (crop) input.extract(crop);
    const image = await input.resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 90 }).toBuffer({ resolveWithObject: true });
    signal?.throwIfAborted();
    if (image.data.length > MAX_IMAGE_EVIDENCE_OUTPUT) throw new Error("output");
    const attachment: Attachment = { id: randomUUID(), name, mime: "image/webp", kind: "image", text: "",
      data: `data:image/webp;base64,${image.data.toString("base64")}`,
      note: `${originalWidth} × ${originalHeight}; model view ${image.info.width} × ${image.info.height}${(metadata.pages || 1) > 1 ? "; first frame only" : ""}` };
    return { attachment, metadata: { path, name, mime: expectedMime, width: originalWidth, height: originalHeight,
      ...(crop ? { crop } : {}), viewedWidth: image.info.width, viewedHeight: image.info.height, imageMime: attachment.mime,
      bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
      frames: metadata.pages || 1, firstFrameOnly: (metadata.pages || 1) > 1,
      resized: image.info.width !== originalWidth || image.info.height !== originalHeight } };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && error.message === "type") throw new Error("Image content does not match its PNG, JPEG, GIF or WebP type.");
    throw new Error("Image could not be decoded safely. Use a valid PNG, JPEG, GIF or WebP of at most 40 million pixels.");
  }
}

export async function readImageEvidence(path: string, workspace: string, signal?: AbortSignal, region?: string, edge?: number) {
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
  return prepare(bytes, basename(target), mime, displayPath(target, workspace).replaceAll("\\", "/"), signal, region, edge);
}

export async function attachmentImageEvidence(attachment: Pick<Attachment, "name" | "mime" | "data" | "kind">, signal?: AbortSignal) {
  if (attachment.kind !== "image" || attachment.data.length > Math.ceil(MAX_IMAGE_EVIDENCE_BYTES / 3) * 4 + 100) throw new Error("Image attachment is unsupported or larger than 24 MiB.");
  const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]*={0,2})$/.exec(attachment.data);
  if (!match || match[1] !== attachment.mime) throw new Error("Only local PNG, JPEG, GIF and WebP image attachments can be forwarded.");
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.toString("base64") !== match[2]) throw new Error("Image attachment contains invalid base64 data.");
  return prepare(bytes, attachment.name.slice(0, 240), attachment.mime, "", signal);
}

type Image = Awaited<ReturnType<typeof readImageEvidence>>;
const PAGE = 24;
const pixels = (image: Image) => Buffer.from(image.attachment.data.split(",")[1], "base64");

/** Bounded, ordered reads through the normal workspace, format, pixel and byte checks. */
export async function referenceSheet(path: string, page: number, root: string, signal?: AbortSignal) {
  if (!Number.isSafeInteger(page) || page < 1) throw new Error("Sheet pages start at 1.");
  const names = (await readdir(resolveInside(path, root), { withFileTypes: true }))
    .filter(item => item.isFile() && /\.(?:png|jpe?g|gif|webp)$/i.test(item.name))
    .map(item => item.name).sort();
  const start = (page - 1) * PAGE;
  const files = names.slice(start, start + PAGE);
  if (!files.length) throw new Error("No image files on this page. Choose a folder with supported images.");
  const seen = new Map<string, number>();
  const entries: { path: string; sha256?: string; cell?: number; duplicateOf?: number; failed?: boolean }[] = [];
  const layers: OverlayOptions[] = [];
  for (let i = 0; i < files.length; i += 3) {
    signal?.throwIfAborted();
    const batch = await Promise.all(files.slice(i, i + 3).map(async name => {
      const file = join(path, name);
      try { return { file, image: await readImageEvidence(file, root, signal, undefined, 360) }; }
      catch { signal?.throwIfAborted(); return { file }; }
    }));
    for (const { file, image } of batch) {
      if (!image) { entries.push({ path: file, failed: true }); continue; }
      const { sha256, path: source } = image.metadata;
      const duplicateOf = seen.get(sha256);
      if (duplicateOf) { entries.push({ path: source, sha256, duplicateOf }); continue; }
      const n = seen.size;
      seen.set(sha256, n + 1);
      entries.push({ path: source, sha256, cell: n + 1 });
      const top = Math.floor(n / 4) * 248, left = n % 4 * 376;
      const input = await sharp(pixels(image)).resize(368, 216, { fit: "contain" }).png().toBuffer();
      layers.push({ input, top, left }, { top: top + 216, left,
        input: Buffer.from(`<svg width="70" height="30"><text x="3" y="23" fill="white" font-size="21">${n + 1}</text></svg>`) });
    }
  }
  signal?.throwIfAborted();
  if (!seen.size) throw new Error("No readable images on this page.");
  const sheet = await sharp({ create: { width: 1504, height: 248 * Math.ceil(seen.size / 4), channels: 3, background: "#1d2025" } })
    .composite(layers).webp({ quality: 82 }).toBuffer();
  const attachment: Attachment = { id: randomUUID(), kind: "image", name: `references-${page}.webp`, mime: "image/webp",
    text: "", note: "Reference contact sheet", data: "data:image/webp;base64," + sheet.toString("base64") };
  return { result: { page, entries, total: names.length, next: start + PAGE < names.length ? page + 1 : null,
    sha256: createHash("sha256").update(sheet).digest("hex"), layout: "4 columns, row order. Inspect full frames and crops before modeling." },
    images: [attachment], detail: `Reference sheet ${page} · ${seen.size} views` };
}

// Only correct an obvious reversal when both workspace folder roles are explicit.
// Neither extensions nor model-generated filenames establish which image is the source.
function pairFolder(path: string) {
  const dirs = path.toLowerCase().split(/[\\/]/).slice(0, -1);
  const reference = dirs.some(dir => /^(?:refs?|references?|photos?|fotky|fotografie|originals?)$/.test(dir));
  const render = dirs.some(dir => /^(?:renders?|rendery|renderings?|previews?)(?:[-_]?v?\d+)?$/.test(dir));
  return reference === render ? undefined : reference ? "reference" : "render";
}

export async function compareImages(source: string, render: string, root: string, signal?: AbortSignal) {
  const pair = await Promise.all([source, render].map(path => readImageEvidence(path, root, signal)));
  const reversed = pairFolder(pair[0].metadata.path) === "render" && pairFolder(pair[1].metadata.path) === "reference";
  const [a, b] = reversed ? [pair[1], pair[0]] : pair;
  if (a.metadata.sha256 === b.metadata.sha256) throw new Error("The reference and render are identical.");
  return { result: { reference: a.metadata, render: b.metadata,
    ...(reversed ? { orderCorrection: "Folders indicate reversed roles. Now source first. Use path=photo and compare_with=render." } : {}),
    sha256: createHash("sha256").update(a.metadata.sha256 + b.metadata.sha256).digest("hex"),
    instruction: "Compare source then output. Report discrepancies in viewpoint, silhouette, openings, furniture, materials and light. Repair before delivery." },
    images: [a.attachment, b.attachment], detail: "Comparing reference and render" };
}
