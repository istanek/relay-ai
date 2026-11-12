import { AsyncLocalStorage } from "node:async_hooks";
import { db, getRun, newId } from "../storage/db";
import type { JevUsageSummary, JevUsageTotals } from "./jevUsageTypes";
import { bindRoutingDecisionBatch } from "./jevDecisionTelemetry";

// Next's server chunks must share attribution, just as the task allowance does.
const shared = globalThis as typeof globalThis & { sparkJevUsageBatch?: AsyncLocalStorage<string> };
const batches = shared.sparkJevUsageBatch ??= new AsyncLocalStorage<string>();
export function withJevUsageBatch<T>(batchId: string, work: () => T): T { return batches.run(batchId, work); }
export function currentJevUsageBatch(): string | undefined { return batches.getStore(); }

/** Record only an actual dispatch. No prompts, answers, URLs, headers or error bodies. */
export function beginJevRequest(input: { purpose: string; model: string; runId?: string; conversationId?: string }): string {
  const run = input.runId ? getRun(input.runId) : undefined;
  const conversationId = run?.conversation_id ?? (input.conversationId && db().prepare("SELECT id FROM conversations WHERE id=?").get(input.conversationId) ? input.conversationId : null);
  const id = newId();
  db().prepare("INSERT INTO jev_requests (id,batch_id,run_id,conversation_id,purpose,model,started,status) VALUES (?,?,?,?,?,?,?,'pending')")
    .run(id, batches.getStore() ?? null, run?.id ?? null, conversationId || null, input.purpose.slice(0, 100), input.model.slice(0, 120), Date.now());
  return id;
}

const tokens = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
export function finishJevRequest(id: string, outcome: { error?: string; inputTokens?: unknown; outputTokens?: unknown; durationMs: number }) {
  // Error is an internal category, never a provider-supplied message.
  const error = outcome.error && /^(HTTP_[1-5][0-9]{2}|AbortError|TimeoutError|InvalidResponse|TransportError|Error)$/.test(outcome.error) ? outcome.error : outcome.error ? "TransportError" : "";
  db().prepare("UPDATE jev_requests SET status=?,error=?,input_tokens=?,output_tokens=?,duration_ms=?,ended=? WHERE id=? AND status='pending'")
    .run(error ? "failed" : "succeeded", error, tokens(outcome.inputTokens), tokens(outcome.outputTokens), Math.max(0, Math.round(outcome.durationMs)), Date.now(), id);
}

/** Caller validates the routing ticket, destination and exact prompt before binding. */
export function bindJevUsageBatch(batchId: string, runId: string, conversationId: string) {
  if (getRun(runId)?.conversation_id !== conversationId) throw new Error("Jev usage destination does not match this run.");
  db().prepare("UPDATE jev_requests SET run_id=?,conversation_id=? WHERE batch_id=? AND run_id IS NULL").run(runId, conversationId, batchId);
  bindRoutingDecisionBatch(batchId, runId, conversationId);
}

const columns = `count(*) AS requests,
  coalesce(sum(status='succeeded'),0) AS succeeded, coalesce(sum(status='failed'),0) AS failed, coalesce(sum(status='pending'),0) AS pending,
  sum(input_tokens) AS inputTokens, sum(output_tokens) AS outputTokens,
  coalesce(sum(input_tokens IS NOT NULL AND output_tokens IS NOT NULL),0) AS usageReported,
  sum(duration_ms) AS durationMs, coalesce(sum(duration_ms IS NOT NULL),0) AS timedRequests`;
function summary(scope: JevUsageSummary["scope"], where: string, args: (string | number)[]): JevUsageSummary {
  const handle = db();
  const totals = handle.prepare(`SELECT ${columns} FROM jev_requests WHERE ${where}`).get(...args) as JevUsageTotals;
  const purposes = handle.prepare(`SELECT purpose,${columns} FROM jev_requests WHERE ${where} GROUP BY purpose ORDER BY count(*) DESC,purpose`).all(...args) as JevUsageSummary["purposes"];
  const meta = handle.prepare("SELECT started FROM jev_usage_tracking WHERE id=1").get() as { started: number };
  return { ...totals, scope, purposes, trackingSince: meta.started };
}
export function jevUsageForRun(runId: string) { return summary("run", "run_id=?", [runId]); }
export function jevUsageForTask(runId: string) {
  return summary("task", "run_id IN (SELECT run_id FROM task_attempts WHERE task_id=(SELECT task_id FROM task_attempts WHERE run_id=?))", [runId]);
}
export function jevUsageWeek(now = Date.now()) {
  const days = 7, since = now - days * 86_400_000;
  return { since, days, summary: summary("week", "started>=?", [since]) };
}
