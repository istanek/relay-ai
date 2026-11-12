/** Preserve Gmail row identity and pagination when context packing shortens evidence.
 * Generic byte excerpts can cut JSON before the cursor and cause repeated searches.
 * No model or external service is involved in this projection. */
export function projectGoogleObservation(tool: string, content: string, handle: string, bytes: number, pageBytes: number): string | null {
  if (!['gmail_search', 'gmail_read_messages', 'gmail_read_thread'].includes(tool)) return null;
  type Row = Record<string, unknown>;
  const object = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
  let envelope: unknown;
  try { envelope = JSON.parse(content); } catch { return null; }
  if (!object(envelope) || envelope.service !== 'gmail' || typeof envelope.sourceAccount !== 'string' || !object(envelope.data)) return null;
  const data = envelope.data;
  if (!Array.isArray(data.messages) || data.messages.length > 20 || !data.messages.every(object)) return null;
  const messages = data.messages as Row[];
  if (messages.some(message => typeof message.id !== 'string' || typeof message.threadId !== 'string')) return null;
  const build = (scale: number) => {
    const projected = messages.map(message => {
      const result: Row = {}, shortened: string[] = [];
      const caps: Record<string, number> = { subject: 180, from: 140, to: 100, date: 80, snippet: 180, text: Math.min(1600, Math.floor(8000 / Math.max(1, messages.length))) };
      for (const [key, value] of Object.entries(message)) {
        if (typeof value === 'string' && key in caps) {
          const maximum = Math.floor(caps[key] * scale);
          result[key] = value.slice(0, maximum);
          if (value.length > maximum) shortened.push(key);
        } else result[key] = value;
      }
      if (shortened.length) result.projectedFields = shortened;
      if (shortened.includes('text')) result.truncated = true;
      return result;
    });
    return JSON.stringify({ ...envelope, data: { ...data, messages: projected,
      ...(tool !== 'gmail_search' && projected.some(message => message.truncated || message.unavailableBody) ? { truncated: true } : {}) },
      projection: { kind: 'gmail_metadata_and_excerpts', rowCount: messages.length, allReturnedRowsPreserved: true,
        originalObservation: handle, originalBytes: bytes, originalPages: Math.ceil(bytes / pageBytes),
        note: 'IDs, source links and pagination are preserved. projectedFields names shortened text fields; snippets are previews, not full bodies. A shortened field does not imply missing search pages. Use gmail_read_messages for needed bodies, or obs_recall only for specific missing original details.' } });
  };
  // Prefer useful excerpts; retain every identity/cursor even for unusually long headers.
  let result = build(1);
  for (const scale of [0.5, 0.25, 0]) {
    if (Buffer.byteLength(result, 'utf8') <= 16 * 1024) break;
    result = build(scale);
  }
  return Buffer.byteLength(result, 'utf8') < bytes ? result : content;
}
