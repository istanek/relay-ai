import type { Attachment } from "../types";
import { attachmentImageEvidence } from "../tools/imageEvidence";

/** Only the model representation changes. Server-owned original-file IDs/paths stay attached. */
export async function normalizeImageAttachments(attachments: Attachment[], signal?: AbortSignal): Promise<Attachment[]> {
  const result: Attachment[] = [];
  // Decode sequentially: a batch must not multiply sharp's peak pixel memory.
  for (const source of attachments) {
    signal?.throwIfAborted();
    if (source.kind !== "image") { result.push(source); continue; }
    const { attachment } = await attachmentImageEvidence(source, signal);
    const note = source.note?.includes(attachment.note) ? source.note : [source.note, attachment.note].filter(Boolean).join("; ");
    result.push({ ...source, mime: attachment.mime, data: attachment.data, note });
  }
  return result;
}
