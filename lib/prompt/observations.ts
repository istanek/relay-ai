import { createHash } from "node:crypto";
import { addObservation, db, getObservation, newId, type AttachmentRow } from "../storage/db";
import { boundedNumber, excerpt } from "../platform/limits";
import { projectGoogleObservation } from "../integrations/googleObservation";
import { projectAssetCatalog, projectSceneCatalog } from "../integrations/sceneCatalog";
import { projectVerificationObservation } from "../review/verificationObservation";

export const PACK_THRESHOLD_BYTES = 10 * 1024;
export const EXCERPT_BYTES = 1024;
export const RECALL_PAGE_BYTES = 4 * 1024;
/** Same durable marker used by context pruning and evidence reacquisition. */
export const imageFrameHandle = (conversationId: string, attachmentId: string) =>
  `frame_${createHash("sha256").update(`${conversationId}\0${attachmentId}`).digest("hex")}`;
/** On-demand packing leaves the original journal row untouched. Both context
 * rendering and evidence recovery must therefore resolve the same identity. */
export const messageObservationHandle = (conversationId: string, messageId: string, content: string) =>
  `msg_${createHash("sha256").update(`${conversationId}\0${messageId}\0${content}`).digest("hex")}`;

/** JSON contains escaped newlines. Bound bytes, not physical lines. */
export function packedView(handle: string, bytes: number, content: string, summary = "", tool = ""): string {
  // A recall result is a view of another record. Point back to that source
  // page when this view leaves context, instead of asking the model to page an
  // archive of a page (with a second, unrelated pagination and escaped JSON).
  // Original journal/archive bytes remain unchanged and exactly recallable.
  if (tool === "history_recall" || tool === "obs_recall") {
    try {
      const value = JSON.parse(content);
      if (value && typeof value.text === "string" && Number.isSafeInteger(value.page) && value.page >= 1
        && Number.isSafeInteger(value.pages) && value.pages >= value.page) {
        const args = tool === "history_recall" && typeof value.query === "string" ? { query: value.query, page: value.page }
          : tool === "obs_recall" && typeof value.handle === "string" && value.handle.length > 0 ? { handle: value.handle, page: value.page } : null;
        if (args) {
          const reference = JSON.stringify({ historical: true, contentOmitted: true, page: value.page, pages: value.pages,
            recall: { tool, arguments: args }, note: "Original source page; this reference is not its contents or new evidence." });
          if (Buffer.byteLength(reference) < bytes) return reference;
        }
      }
    } catch { /* Legacy or malformed recall: retain ordinary exact archive access. */ }
  }
  // On-demand journal archives include small companions of a pinned input.
  // A 1 KiB excerpt kept most of those results forever; a short recognisable
  // prefix plus the exact recall address lets the current work use that room.
  // The stable handle selects the same projection after SQLite reopen.
  const keepBytes = handle.startsWith("msg_") ? 128 : EXCERPT_BYTES;
  if (bytes <= keepBytes) return content;
  const pages = Math.ceil(bytes / RECALL_PAGE_BYTES);
  return [
    `[observation ${handle} - ${bytes} bytes, ${pages} pages]`,
    `This is an excerpt, not complete JSON. Use obs_recall with handle "${handle}" and page 1 to ${pages} for original evidence.`,
    ...(summary ? [`${summary.includes('"marker":"verified_log_receipt"') ? "Verified log excerpts (selection may be incomplete)" : "Model-generated evidence summary (verify against the original)"}:\n${excerpt(summary, 4096)}`] : []),
    excerpt(content, keepBytes),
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
 * An observation is sent in full until a compaction step packs it (packed_at, lib/prompt/contextPolicy.ts), and from then on
 * as the same packed view: its summary is written in that step, before the view is first sent. mode "pack": the view
 * the step would send; "full": ignore packed_at (a restored history). `tally.packed` counts packed views.
 */
export function project(storedContent: string, handle: string | null, mode: "stored" | "pack" | "full" = "stored",
  tally?: { packed: number }, mcpArguments?: string): string {
  if (!handle) return storedContent;
  const observation = getObservation(handle);
  if (!observation) return storedContent;
  if (mode === "stored" && observation.packed_at == null && observation.tool === "fetch_page") {
    const index = projectAssetCatalog(observation.content, handle, Math.ceil(observation.bytes / RECALL_PAGE_BYTES));
    if (index) return index;
  }
  if (mode === "stored" && observation.packed_at == null && observation.tool === "mcp_call" && mcpArguments) {
    const index = projectSceneCatalog(observation.content, mcpArguments, handle, Math.ceil(observation.bytes / RECALL_PAGE_BYTES));
    if (index) return index;
  }
  const verification = mode !== "full" ? projectVerificationObservation(observation.tool, observation.content, observation.handle, observation.bytes, RECALL_PAGE_BYTES) : null;
  if (verification !== null) {
    if (tally && (mode === "pack" || observation.packed_at != null)) tally.packed += 1;
    return verification;
  }
  if (mode === "full" || (mode === "stored" && observation.packed_at == null)) return observation.content;
  if (tally) tally.packed += 1;
  return projectGoogleObservation(observation.tool, observation.content, observation.handle, observation.bytes, RECALL_PAGE_BYTES)
    ?? packedView(observation.handle, observation.bytes, observation.content, observation.summary, observation.tool);
}

export function recall(handle: string, page: number, conversationId?: string) {
  let observation = getObservation(handle);
  // Checkpoints name original tool receipts, while packed views name archives.
  // Both identify the same evidence. Resolve an exact receipt in this chat to
  // the existing canonical archive instead of making the model guess an ID
  // namespace, fail recall, then reread the source to recover it.
  if (!observation && conversationId) {
    const row = db().prepare("SELECT id,name,content FROM messages WHERE conversation_id=? AND id=? AND role='tool' AND state IN ('done','error')")
      .get(conversationId, handle) as { id: string; name: string; content: string } | undefined;
    if (row?.name) {
      const original = splitHandle(row.content);
      const canonical = original.handle ?? messageObservationHandle(conversationId, row.id, original.content);
      observation = getObservation(canonical);
      if (observation && (observation.conversation_id !== conversationId || observation.content !== original.content)) return null;
      if (!observation) {
        addObservation({ handle: canonical, conversation_id: conversationId, tool: row.name,
          content: original.content, bytes: Buffer.byteLength(original.content), first_request: 0 });
        observation = getObservation(canonical);
      }
    }
  }
  if (!observation || (conversationId && observation.conversation_id !== conversationId)) return null;
  const pages = Math.max(1, Math.ceil(observation.bytes / RECALL_PAGE_BYTES));
  const wanted = boundedNumber(page, 1, 1, pages);
  const buffer = Buffer.from(observation.content, "utf8");
  let start = (wanted - 1) * RECALL_PAGE_BYTES;
  let end = Math.min(buffer.length, wanted * RECALL_PAGE_BYTES);
  // Neighbouring pages share the adjusted boundary; all pages reconstruct the original.
  while (start > 0 && (buffer[start] & 0xc0) === 0x80) start -= 1;
  while (end < buffer.length && end > start && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return { handle: observation.handle, page: wanted, pages, bytes: observation.bytes, tool: observation.tool, text: buffer.subarray(start, end).toString("utf8") };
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
