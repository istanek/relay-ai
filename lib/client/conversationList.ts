import type { Conversation } from "../types";

/** A slower list read cannot overwrite a newer read or a local create/delete. Mutations advance the same revision. */
export async function loadConversationList(read: () => Promise<Conversation[]>, apply: (rows: Conversation[]) => void, revision: { current: number }): Promise<Conversation[]> {
  const request = ++revision.current;
  try {
    const rows = await read();
    if (request === revision.current) apply(rows);
    return rows;
  } catch { return []; }
}
