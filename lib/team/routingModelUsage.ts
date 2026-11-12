import { AsyncLocalStorage } from "node:async_hooks";
import { db, newId } from "../storage/db";
import { harnessSettings } from "../storage/harnessSettings";
import { appendTaskEvent } from "../storage/taskSchema";
import { recordTaskUsage, taskContext, type TaskUsage } from "./taskCoordinator";

type Context = { batchId?: string; dispatched: number; limit: number };
const shared = globalThis as typeof globalThis & { sparkRoutingModelUsage?: AsyncLocalStorage<Context> };
const context = shared.sparkRoutingModelUsage ??= new AsyncLocalStorage<Context>();
export function withRoutingModelBatch<T>(batchId: string | undefined, work: () => T): T {
  const taskLimit = harnessSettings().maxTaskRequests;
  return context.run({ batchId, dispatched: 0, limit: taskLimit === 0 ? 2 : Math.min(2, taskLimit) }, work);
}
export function withRoutingModelDecision<T>(work: () => T): T { return context.getStore() ? work() : withRoutingModelBatch(undefined, work); }
function store() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS routing_model_requests (
    id TEXT PRIMARY KEY, batch_id TEXT, endpoint TEXT NOT NULL, model TEXT NOT NULL,
    started INTEGER NOT NULL, prompt_tokens INTEGER, completion_tokens INTEGER,
    error TEXT NOT NULL DEFAULT '', run_id TEXT REFERENCES runs(id) ON DELETE CASCADE)`);
  return handle;
}
/** Bounded pre-run classification, including protocol retries; no tools, prompts or response bodies. */
export function reserveRoutingModelRequest(request: Pick<TaskUsage, "endpoint" | "model">): string | undefined {
  const current = context.getStore();
  if (!current) return;
  if (current.dispatched >= current.limit) throw new Error("Routing request allowance exhausted.");
  current.dispatched++;
  const handle = store(), id = newId();
  // A pending routing token may still be confirmed later. Only orphan requests
  // without a token can expire without losing charges from a future task.
  handle.prepare("DELETE FROM routing_model_requests WHERE run_id IS NULL AND batch_id IS NULL AND started<?").run(Date.now() - 86400000);
  handle.prepare("INSERT INTO routing_model_requests(id,batch_id,endpoint,model,started) VALUES(?,?,?,?,?)")
    .run(id, current.batchId ?? null, request.endpoint, request.model, Date.now());
  return id;
}
export function settleRoutingModelRequest(id: string, usage: { promptTokens?: number; completionTokens?: number; error?: string }) {
  const token = (value?: number) => Number.isSafeInteger(value) && value! >= 0 ? value! : null;
  store().prepare("UPDATE routing_model_requests SET prompt_tokens=coalesce(?,prompt_tokens),completion_tokens=coalesce(?,completion_tokens),error=coalesce(?,error) WHERE id=?")
    .run(token(usage.promptTokens), token(usage.completionTokens), usage.error ?? null, id);
}
/** Called within the existing one-time, exact-prompt routing ticket transaction. These requests already happened.
 * If the user lowered the cap since routing, keep the truthful count; normal reservations then deny further calls. */
export function bindRoutingModelUsage(batchId: string, runId: string) {
  const task = taskContext(runId);
  if (!task) return;
  const handle = store();
  const rows = handle.prepare("SELECT * FROM routing_model_requests WHERE batch_id=? AND run_id IS NULL").all(batchId) as {
    id: string; endpoint: string; model: string; prompt_tokens: number | null; completion_tokens: number | null; error: string;
  }[];
  for (const row of rows) recordTaskUsage(runId, { purpose: "start_task_route_current_model", endpoint: row.endpoint, model: row.model,
    promptTokens: row.prompt_tokens ?? undefined, completionTokens: row.completion_tokens ?? undefined, reported: true, error: row.error });
  if (!rows.length) return;
  handle.prepare("UPDATE agent_tasks SET rounds_used=rounds_used+? WHERE id=?").run(rows.length, task.taskId);
  handle.prepare("UPDATE routing_model_requests SET run_id=? WHERE batch_id=? AND run_id IS NULL").run(runId, batchId);
  appendTaskEvent(handle, task.taskId, runId, "routing_model_requests_bound", { requests: rows.length });
}
