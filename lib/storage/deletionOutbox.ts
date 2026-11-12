import { db, dbPath } from "./db";
import { exportAgentMemories, removeRunJournalFiles } from "../memory/agentMemory";
import { resumeBackupRemoval } from "./dbBackup";
import { log } from "../platform/log";
import type { DeletionProjection } from "./deletionOutboxSchema";

type Row = { id: string; payload: string; error: string; state: string };
const shared = globalThis as typeof globalThis & { sparkDeletionOutbox?: Map<string, { work?: Promise<void>; timer?: ReturnType<typeof setTimeout> }> };
const states = () => shared.sparkDeletionOutbox ??= new Map();
export function deletionCleanupStatus(id?: string | null) {
  const rows = db().prepare(`SELECT id,state,error FROM deletion_outbox ${id ? "WHERE id=?" : "WHERE state='pending'"} ORDER BY created`).all(...(id ? [id] : [])) as Row[];
  return { pending: rows.some(row => row.state === "pending"), ...(id ? { id } : {}),
    ...(rows.some(row => row.error) ? { error: "History was deleted. Some saved copies still need cleanup; the app will retry automatically." } : {}) };
}
/** File projections are idempotent. DB history and backup-removal intent committed before this worker starts. */
export function resumeDeletionCleanup(): Promise<void> {
  const path = dbPath(), entries = states(), state = entries.get(path) ?? {};
  entries.set(path, state);
  if (state.work) return state.work;
  clearTimeout(state.timer); state.timer = undefined;
  state.work = (async () => {
    // Yield to the request that committed the deletion; UI is never held by a history export.
    await new Promise<void>(resolve => setImmediate(resolve));
    if (dbPath() !== path) return;
    resumeBackupRemoval();
    const rows = db().prepare("SELECT id,payload FROM deletion_outbox WHERE state='pending' ORDER BY created").all() as Row[];
    for (const row of rows) {
      if (dbPath() !== path) return;
      try {
        const payload = JSON.parse(row.payload) as DeletionProjection;
        for (const journal of payload.journals) {
          removeRunJournalFiles(journal.id, journal.bots);
          await new Promise<void>(resolve => setImmediate(resolve));
          if (dbPath() !== path) return;
        }
        for (const bot of payload.forgottenBots) exportAgentMemories(bot);
        exportAgentMemories();
        db().prepare("UPDATE deletion_outbox SET state='done',error='',attempts=attempts+1,updated=? WHERE id=?").run(Date.now(), row.id);
      } catch (error) {
        db().prepare("UPDATE deletion_outbox SET error=?,attempts=attempts+1,updated=? WHERE id=?").run("File projection could not be completed.", Date.now(), row.id);
        log("warn", "deletion.cleanup_pending", { id: row.id, error: error instanceof Error ? error.name : "unknown" });
      }
    }
  })().catch(error => { log("warn", "deletion.cleanup_failed", { error: error instanceof Error ? error.name : "unknown" }); }).finally(() => {
    state.work = undefined;
    let pending = false;
    // Shutdown may already have closed SQLite. Keep durable intent for startup;
    // a cleanup observer must never turn that into an unhandled rejection.
    try { pending = dbPath() === path && deletionCleanupStatus().pending; } catch { /* Startup resumes the outbox. */ }
    if (pending) {
      state.timer = setTimeout(() => { if (dbPath() === path) void resumeDeletionCleanup(); }, 5000);
      state.timer.unref?.();
    }
  });
  return state.work;
}
