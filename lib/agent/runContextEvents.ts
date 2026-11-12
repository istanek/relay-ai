import { db } from "../storage/db";
import { taskTransaction } from "../storage/taskSchema";

/** Record identifiers of delivered evidence, never its text or model-supplied claims of collaboration.
 * Called after the permission-filtered tool result is persisted. Retrieval does not claim the agent used it. */
export function recordRunContext(runId: string, deliveryId: string, name: string, result: unknown) {
  if (!["session_search", "delegate_tasks", "dispatch_coding_worker"].includes(name) || !result || typeof result !== "object") return;
  const store = db();
  const delivery = store.prepare("SELECT created FROM messages WHERE id=? AND run_id=? AND role='tool' AND name=? AND state='done'").get(deliveryId, runId, name) as { created: number } | undefined;
  if (!delivery) return;
  const body = result as { matches?: { id?: unknown }[]; workers?: { runId?: unknown }[]; runId?: unknown };
  const insert = store.prepare("INSERT OR IGNORE INTO run_context_events VALUES (?,?,?,?,?,?,?)");
  taskTransaction(store, () => {
    if (name === "session_search" && Array.isArray(body.matches)) {
      for (const match of body.matches.slice(0, 8)) {
        if (typeof match?.id !== "string") continue;
        const source = store.prepare("SELECT m.id,r.id AS run_id FROM messages m LEFT JOIN runs r ON r.id=m.run_id WHERE m.id=? AND (m.run_id IS NULL OR m.run_id<>?)").get(match.id, runId) as { id: string; run_id: string | null } | undefined;
        if (source) insert.run(runId, deliveryId, source.id, source.id, source.run_id || null, "retrieved", delivery.created);
      }
    } else {
      const results = name === "delegate_tasks" ? (Array.isArray(body.workers) ? body.workers.slice(0, 3) : []) : [body];
      for (const child of results) {
        if (typeof child?.runId !== "string") continue;
        const linked = store.prepare(`SELECT run_id FROM task_attempts WHERE run_id=? AND parent_run_id=?
          UNION SELECT run_id FROM delegated_runs WHERE run_id=? AND parent_run_id=?`).get(child.runId, runId, child.runId, runId);
        if (linked) insert.run(runId, deliveryId, child.runId, null, child.runId, "result", delivery.created);
      }
    }
  });
}
