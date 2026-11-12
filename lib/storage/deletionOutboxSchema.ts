import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const BACKUP_REMOVAL_PENDING = "db.backup.removals";
export type DeletionProjection = { conversationIds: string[]; journals: { id: string; bots: string[] }[]; forgottenBots: string[]; backups: boolean };
export function migrateDeletionOutbox(handle: DatabaseSync) {
  handle.exec(`CREATE TABLE IF NOT EXISTS deletion_outbox (
    id TEXT PRIMARY KEY, root_id TEXT NOT NULL, payload TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done')),
    attempts INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
    created INTEGER NOT NULL, updated INTEGER NOT NULL
  ); CREATE INDEX IF NOT EXISTS deletion_pending ON deletion_outbox(state,created);`);
}
export function deletionJournals(handle: DatabaseSync, family: readonly string[]) {
  return family.flatMap(id => {
    const rows = handle.prepare("SELECT r.id,r.bot_snapshot,c.bot_id FROM runs r JOIN conversations c ON c.id=r.conversation_id WHERE c.id=?").all(id) as { id: string; bot_snapshot: string; bot_id: string }[];
    return rows.map(run => {
      const bot = (snapshot: string, fallback: string) => { try { const value = JSON.parse(snapshot).id; return typeof value === "string" ? value : fallback; } catch { return fallback; } };
      const owner = bot(run.bot_snapshot, run.bot_id || "spark");
      const snapshots = handle.prepare("SELECT bot_snapshot FROM messages WHERE run_id=? AND bot_snapshot<>''").all(run.id) as { bot_snapshot: string }[];
      return { id: run.id, bots: [...new Set([owner, ...snapshots.map(row => bot(row.bot_snapshot, owner))])] };
    });
  });
}
/** Inside the delete transaction: neither a crash nor a failed file export can lose these choices. */
export function enqueueDeletionProjection(handle: DatabaseSync, rootId: string, payload: DeletionProjection, forgetMemories: boolean) {
  const id = randomUUID(), now = Date.now();
  if (payload.backups) {
    const raw = handle.prepare("SELECT value FROM settings WHERE key=?").get(BACKUP_REMOVAL_PENDING) as { value: string } | undefined;
    const pending: unknown = JSON.parse(raw?.value || "[]");
    if (!Array.isArray(pending)) throw new Error("The saved backup cleanup queue is invalid; history was not deleted.");
    handle.prepare("INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(BACKUP_REMOVAL_PENDING, JSON.stringify([...pending, { ids: payload.conversationIds, forget: forgetMemories }]));
  }
  handle.prepare("INSERT INTO deletion_outbox(id,root_id,payload,created,updated) VALUES (?,?,?,?,?)").run(id, rootId, JSON.stringify(payload), now, now);
  return id;
}
