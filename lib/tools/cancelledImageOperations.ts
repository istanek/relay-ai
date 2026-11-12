import type { DatabaseSync } from "node:sqlite";
import { ImageGenerationError } from "./imageGenerationError";

const cancelledImageMessage = new ImageGenerationError("cancelled", "dispatch").message;
const terminal = new Set(["completed", "stopped", "failed", "interrupted", "budget_exhausted", "needs_review"]);

/** Prove that an older image operation settled after cancellation, before any
 * future local save could run. The provider's outcome remains unknown. Missing,
 * ambiguous and live evidence must retain the original conservative state. */
export function settledCancelledImageOperations(store: DatabaseSync, ids: readonly string[]): boolean {
  if (!ids.length || ids.some(id => typeof id !== "string" || !id) || new Set(ids).size !== ids.length) return false;
  for (const id of ids) {
    const operation = store.prepare(`SELECT o.run_id,o.tool,o.state,o.started,o.ended,r.status,
      r.started AS run_started,r.ended AS run_ended,r.conversation_id
      FROM tool_operations o JOIN runs r ON r.id=o.run_id WHERE o.id=?`).get(id) as {
        run_id: string; tool: string; state: string; started: number; ended: number | null;
        status: string; run_started: number; run_ended: number | null; conversation_id: string;
      } | undefined;
    if (!operation || operation.tool !== "generate_image" || operation.state !== "outcome_unknown"
      || !terminal.has(operation.status) || operation.ended === null || operation.run_ended === null
      || ![operation.started, operation.ended, operation.run_started, operation.run_ended].every(Number.isFinite)
      || operation.run_started > operation.started || operation.started > operation.ended) return false;
    const count = store.prepare("SELECT count(*) AS n FROM tool_operations WHERE run_id=? AND tool='generate_image'").get(operation.run_id) as { n: number };
    if (count.n !== 1) return false;
    const results = store.prepare("SELECT conversation_id,state,content,detail,created FROM messages WHERE run_id=? AND role='tool' AND name='generate_image'").all(operation.run_id) as {
      conversation_id: string; state: string; content: string; detail: string; created: number;
    }[];
    if (results.length !== 1) return false;
    const result = results[0];
    if (result.conversation_id !== operation.conversation_id || result.state !== "stopped"
      || result.detail !== cancelledImageMessage || !Number.isFinite(result.created)
      || result.created < operation.ended || result.created > operation.run_ended) return false;
    let payload: { error?: unknown; cancelled?: unknown };
    try { payload = JSON.parse(result.content); } catch { return false; }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)
      || payload.error !== cancelledImageMessage || payload.cancelled !== true) return false;
  }
  return true;
}
