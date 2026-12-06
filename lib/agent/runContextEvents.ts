import { db } from "../storage/db";
import { taskTransaction } from "../storage/taskSchema";
import { BOARD_TOOL } from "../team/teamBoard";
import { MAX_WIDTH } from "../team/delegationWidth";

/** Record identifiers of delivered evidence, never its text or model-supplied claims of collaboration.
 * Called after the permission-filtered tool result is persisted. Retrieval does not claim the agent used it. */
export function recordRunContext(runId: string, deliveryId: string, name: string, result: unknown) {
  if (!["session_search", "delegate_tasks", "dispatch_coding_worker", BOARD_TOOL].includes(name) || !result || typeof result !== "object") return;
  const store = db();
  const delivery = store.prepare("SELECT created FROM messages WHERE id=? AND run_id=? AND role='tool' AND name=? AND state='done'").get(deliveryId, runId, name) as { created: number } | undefined;
  if (!delivery) return;
  const body = result as { matches?: { id?: unknown }[]; workers?: { runId?: unknown }[]; runId?: unknown; teammates?: { run_id?: unknown }[] };
  const insert = store.prepare("INSERT OR IGNORE INTO run_context_events VALUES (?,?,?,?,?,?,?)");
  taskTransaction(store, () => {
    if (name === "session_search" && Array.isArray(body.matches)) {
      for (const match of body.matches.slice(0, 8)) {
        if (typeof match?.id !== "string") continue;
        const source = store.prepare("SELECT m.id,r.id AS run_id FROM messages m LEFT JOIN runs r ON r.id=m.run_id WHERE m.id=? AND (m.run_id IS NULL OR m.run_id<>?)").get(match.id, runId) as { id: string; run_id: string | null } | undefined;
        if (source) insert.run(runId, deliveryId, source.id, source.id, source.run_id || null, "retrieved", delivery.created);
      }
    } else if (name === BOARD_TOOL) {
      // The teammates whose entries the board showed (lib/team/teamBoard.ts): retrieved context with a run as its source
      // and no message. Each is checked against the recorded task, never taken from the result alone.
      for (const mate of Array.isArray(body.teammates) ? body.teammates.slice(0, 8) : []) {
        if (typeof mate?.run_id !== "string") continue;
        const linked = store.prepare(`SELECT 1 FROM task_attempts mine JOIN task_attempts other ON other.task_id=mine.task_id AND other.run_id<>mine.run_id
          JOIN delegated_runs d ON d.run_id=other.run_id WHERE mine.run_id=? AND other.run_id=?`).get(runId, mate.run_id);
        if (linked) insert.run(runId, deliveryId, mate.run_id, null, mate.run_id, "retrieved", delivery.created);
      }
    } else {
      const results = name === "delegate_tasks" ? (Array.isArray(body.workers) ? body.workers.slice(0, MAX_WIDTH) : []) : [body];
      for (const child of results) {
        if (typeof child?.runId !== "string") continue;
        const linked = store.prepare(`SELECT run_id FROM task_attempts WHERE run_id=? AND parent_run_id=?
          UNION SELECT run_id FROM delegated_runs WHERE run_id=? AND parent_run_id=?`).get(child.runId, runId, child.runId, runId);
        if (linked) insert.run(runId, deliveryId, child.runId, null, child.runId, "result", delivery.created);
      }
    }
  });
}
