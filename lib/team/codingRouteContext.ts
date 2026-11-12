import { db } from "../storage/db";

type CodingRoute = { conversation_id: string; source_conversation_id: string | null; source_bot_id: string; orchestrator_bot_id: string; worker_bot_id: string; automatic: number };
export function codingRouteStore() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS coding_routes (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
    source_bot_id TEXT NOT NULL, orchestrator_bot_id TEXT NOT NULL, worker_bot_id TEXT NOT NULL,
    automatic INTEGER NOT NULL DEFAULT 0)`);
  return handle;
}
export function codingRoute(conversationId: string): CodingRoute | undefined {
  return codingRouteStore().prepare("SELECT * FROM coding_routes WHERE conversation_id=?").get(conversationId) as CodingRoute | undefined;
}

// Only route identities are recorded. No previous conversation text, artifacts or attachments are copied.
