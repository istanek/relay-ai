import { isIP } from "node:net";
import { imageType, MAX_IMAGE_BYTES, saveImageArtifact } from "../tools/artifacts";
import { combinedSignal } from "../platform/limits";
import { assertOperationMayCommit } from "../tools/operationEffects";

/**
 * A picture an MCP server produced, kept the way a generated one is kept: a file in the workspace, so the chat shows it
 * and the model is given a path instead of base64 (lib/prompt/assembly.ts charges a flat 4,096 tokens for an inline image).
 *
 * Servers hand one over two ways. Some return an image content block. ComfyUI's returns a line with the address it can
 * be fetched from - `hh_mcp_comfyui/server.py` ends in `return image_url` - and without this the result was a URL the
 * user had to open by hand.
 */
export type McpPicture = { path: string; sha256: string; bytes: number; from: string };

/** A server that returns a gallery does not get to fill the workspace from one call. */
const MAX_PICTURES = 4;

/**
 * Only the machine the app runs on. A server reachable somewhere else still returns its address and the model can pass
 * it on, but the app does not make the request: a result is external data, and a URL inside it is not authorization to
 * fetch anything (docs/HTTP-PERIMETER.md).
 */
export function loopbackImageUrl(raw: string) {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost") return url;
  const family = isIP(host);
  if (family === 4 && /^127\./.test(host)) return url;
  if (family === 6 && ["::1", "0:0:0:0:0:0:0:1"].includes(host)) return url;
  return null;
}

async function fetchImage(url: URL, signal?: AbortSignal) {
  const response = await fetch(url, { redirect: "error", signal: combinedSignal(signal, 30000) });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
  const type = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!type.startsWith("image/")) { await response.body?.cancel(); throw new Error(`answered with ${type || "no content type"}`); }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("answered with no body");
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > MAX_IMAGE_BYTES) throw new Error("is larger than 24 MiB");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => { /* already finished */ }); }
  const bytes = Buffer.concat(chunks);
  if (!bytes.length) throw new Error("is empty");
  // The bytes decide, not the header a server chose to send.
  imageType(bytes);
  return bytes;
}

const base64 = (value: unknown) => typeof value === "string" && value.length > 0 && value.length < MAX_IMAGE_BYTES * 2 && /^[A-Za-z0-9+/\r\n]*={0,2}$/.test(value);
const TEXT_URL = /https?:\/\/[^\s"'<>)\]}]+/g;

/**
 * The result's content with its pictures saved: an image block becomes the path it was written to, and a loopback
 * address in a text block is fetched and written too. Anything that cannot be saved is left as it was and said so in
 * the note, so a failure reads as a failure rather than a missing picture.
 */
export async function savePictures(content: unknown[], root: string | undefined, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const pictures: McpPicture[] = [], failures: string[] = [], seen = new Set<string>();
  const save = (bytes: Buffer, from: string) => {
    assertOperationMayCommit(signal);
    const file = saveImageArtifact(bytes, root!);
    const picture: McpPicture = { path: file.path, sha256: file.sha256, bytes: file.bytes, from };
    pictures.push(picture);
    return picture;
  };
  const out = [];
  for (const block of content as Record<string, unknown>[]) {
    signal?.throwIfAborted();
    if (!block || typeof block !== "object") { out.push(block); continue; }
    if (block.type === "image" || block.type === "audio") {
      if (root && block.type === "image" && pictures.length < MAX_PICTURES && base64(block.data)) {
        try { out.push({ type: "image", mimeType: block.mimeType, path: save(Buffer.from(String(block.data), "base64"), "content").path }); continue; }
        catch (error) { signal?.throwIfAborted(); if (error instanceof Error && error.name === "AbortError") throw error; failures.push(`an attached image ${error instanceof Error ? error.message : String(error)}`); }
      }
      out.push({ type: block.type, mimeType: block.mimeType, note: "Binary content omitted from text context." });
      continue;
    }
    out.push(block);
    if (!root || typeof block.text !== "string") continue;
    for (const raw of block.text.match(TEXT_URL) || []) {
      if (pictures.length >= MAX_PICTURES || seen.has(raw)) continue;
      const url = loopbackImageUrl(raw);
      if (!url) continue;
      seen.add(raw);
      signal?.throwIfAborted();
      try { save(await fetchImage(url, signal), raw); }
      catch (error) { signal?.throwIfAborted(); if (error instanceof Error && error.name === "AbortError") throw error; failures.push(`${raw} ${error instanceof Error ? error.message : String(error)}`); }
    }
  }
  return { content: out, pictures, failures };
}
