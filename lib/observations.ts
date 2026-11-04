import { createHash } from "node:crypto";
import { addObservation, db, getObservation, newId, type AttachmentRow } from "./db";
import { boundedNumber, excerpt } from "./limits";
import { projectGoogleObservation } from "./googleObservation";

export const PACK_THRESHOLD_BYTES = 10 * 1024;
export const EXCERPT_BYTES = 1024;
export const RECALL_PAGE_BYTES = 4 * 1024;
/** Same durable marker used by context pruning and evidence reacquisition. */
export const imageFrameHandle = (conversationId: string, attachmentId: string) =>
  `frame_${createHash("sha256").update(`${conversationId}\0${attachmentId}`).digest("hex")}`;

/** JSON contains escaped newlines. Bound bytes, not physical lines. */
export function packedView(handle: string, bytes: number, content: string, summary = ""): string {
  if (bytes <= EXCERPT_BYTES) return content;
  const pages = Math.ceil(bytes / RECALL_PAGE_BYTES);
  return [
    `[observation ${handle} - ${bytes} bytes, ${pages} pages]`,
    `This is an excerpt, not complete JSON. Use obs_recall with handle "${handle}" and page 1 to ${pages} for original evidence.`,
    ...(summary ? [`${summary.includes('"marker":"verified_log_receipt"') ? "Verified log excerpts (selection may be incomplete)" : "Model-generated evidence summary (verify against the original)"}:\n${excerpt(summary, 4096)}`] : []),
    excerpt(content, EXCERPT_BYTES),
  ].join("\n\n");
}

export function archiveIfLarge(conversationId: string, tool: string, content: string, requestIndex: number) {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes < PACK_THRESHOLD_BYTES) return { content, handle: null, bytes };
  const handle = `obs_${newId()}`;
  addObservation({ handle, conversation_id: conversationId, tool, bytes, content, first_request: requestIndex });
  return { content, handle, bytes };
}

/**
 * An observation is sent in full until a compaction step packs it (packed_at, lib/contextPolicy.ts), and from then on
 * as the same packed view: its summary is written in that step, before the view is first sent. mode "pack": the view
 * the step would send; "full": ignore packed_at (a restored history). `tally.packed` counts packed views.
 */
export function project(storedContent: string, handle: string | null, mode: "stored" | "pack" | "full" = "stored", tally?: { packed: number }): string {
  if (!handle) return storedContent;
  const observation = getObservation(handle);
  if (!observation) return storedContent;
  if (mode === "full" || (mode === "stored" && observation.packed_at == null)) return observation.content;
  if (tally) tally.packed += 1;
  return projectGoogleObservation(observation.tool, observation.content, observation.handle, observation.bytes, RECALL_PAGE_BYTES)
    ?? packedView(observation.handle, observation.bytes, observation.content, observation.summary);
}

export function recall(handle: string, page: number, conversationId?: string) {
  const observation = getObservation(handle);
  if (!observation || (conversationId && observation.conversation_id !== conversationId)) return null;
  const pages = Math.max(1, Math.ceil(observation.bytes / RECALL_PAGE_BYTES));
  const wanted = boundedNumber(page, 1, 1, pages);
  const buffer = Buffer.from(observation.content, "utf8");
  let start = (wanted - 1) * RECALL_PAGE_BYTES;
  let end = Math.min(buffer.length, wanted * RECALL_PAGE_BYTES);
  // Neighbouring pages share the adjusted boundary; all pages reconstruct the original.
  while (start > 0 && (buffer[start] & 0xc0) === 0x80) start -= 1;
  while (end < buffer.length && end > start && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return { handle, page: wanted, pages, bytes: observation.bytes, tool: observation.tool, text: buffer.subarray(start, end).toString("utf8") };
}

/** A saved image has an attachment id, not an obs_ text handle. Resolve only
 * this conversation's original pixels; recalling a screen never grants control
 * or turns that historical frame into a fresh view. */
export function recallImage(handle: string, conversationId: string): (AttachmentRow & { source_tool: string; captured_at: number }) | null {
  let attachmentId = handle;
  const archive = handle.startsWith("frame_") ? getObservation(handle) : null;
  if (archive) {
    if (archive.conversation_id !== conversationId || archive.tool !== "tool_image_frame") return null;
    try { attachmentId = JSON.parse(archive.content).attachment_id; } catch { return null; }
    if (typeof attachmentId !== "string") return null;
  }
  return db().prepare(`SELECT a.*, m.name AS source_tool, m.created AS captured_at FROM attachments a
    JOIN messages m ON m.id = a.message_id
    WHERE a.id = ? AND m.conversation_id = ? AND a.kind = 'image'
      AND (m.role = 'user' OR (m.role = 'tool' AND m.state = 'done'))`).get(attachmentId, conversationId) as (AttachmentRow & { source_tool: string; captured_at: number }) | undefined ?? null;
}

const MARKER = /^@@obs:([A-Za-z0-9_]+)@@\n/;
export const withHandle = (content: string, handle: string | null) => handle ? `@@obs:${handle}@@\n${content}` : content;
export function splitHandle(stored: string): { handle: string | null; content: string } {
  const found = stored.match(MARKER);
  return found ? { handle: found[1], content: stored.slice(found[0].length) } : { handle: null, content: stored };
}
