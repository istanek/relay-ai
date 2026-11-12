import { createHash, randomBytes } from "node:crypto";
import { db, getConversation } from "../storage/db";
import type { BotRoutingRequest } from "../team/botRouting";
import { taskTransaction } from "../storage/taskSchema";
import { bindJevUsageBatch, withJevUsageBatch } from "./jevUsage";
import { bindRoutingModelUsage, withRoutingModelBatch } from "../team/routingModelUsage";

const validToken = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const digest = (prompt: string) => createHash("sha256").update(prompt.trim()).digest("hex");
type Decision = { suggestion?: { bot: { id: string } } | null; coding?: { workerBotId: string; orchestratorBotId: string } | null };
type Batch = {
  id: string; prompt_digest: string; source_bot_id: string; source_conversation_id: string | null;
  allowed_bot_ids: string; target_conversation_id: string | null; created: number; ready: number; bound_run_id: string | null;
};

/** Correlation only: no prompt, provider response, credential or authority to execute a task. */
export function routingUsageStore() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS jev_routing_batches (
    id TEXT PRIMARY KEY, prompt_digest TEXT NOT NULL, source_bot_id TEXT NOT NULL,
    source_conversation_id TEXT, allowed_bot_ids TEXT NOT NULL DEFAULT '[]',
    target_conversation_id TEXT, created INTEGER NOT NULL, ready INTEGER NOT NULL DEFAULT 0,
    bound_run_id TEXT)`);
  return handle;
}

function pending(token: unknown): Batch | undefined {
  if (!validToken(token)) return undefined;
  const row = routingUsageStore().prepare("SELECT * FROM jev_routing_batches WHERE id=?").get(token) as Batch | undefined;
  const age = row ? Date.now() - row.created : -1;
  // This token attributes requests that already happened; it never grants permission.
  // A user may leave the confirmation open overnight. Expiring attribution would
  // silently give that task a fresh allowance without charging its routing calls.
  return row && row.ready === 1 && !row.bound_run_id && age >= 0 ? row : undefined;
}
function sourceExists(row: Batch) {
  return !row.source_conversation_id || getConversation(row.source_conversation_id)?.bot_id === row.source_bot_id;
}
function allows(row: Batch, botId: string) {
  const ids: unknown = JSON.parse(row.allowed_bot_ids);
  return Array.isArray(ids) && ids.includes(botId);
}

/** The result is already validated by the server's routing/permission policy. Never accept client candidates. */
export async function withRoutingUsageBatch<T extends Decision>(input: BotRoutingRequest, work: () => Promise<T>): Promise<T & { jevUsageBatch?: string }> {
  let id: string | undefined;
  try {
    const handle = routingUsageStore();
    // Bound requests already live in the task ledger. Keep unbound matching metadata
    // for delayed confirmations; exact message/source/target and one-use checks remain.
    handle.prepare("DELETE FROM jev_routing_batches WHERE bound_run_id IS NOT NULL AND created<?").run(Date.now() - 24 * 60 * 60 * 1000);
    id = randomBytes(32).toString("hex");
    handle.prepare("INSERT INTO jev_routing_batches(id,prompt_digest,source_bot_id,source_conversation_id,created) VALUES(?,?,?,?,?)")
      .run(id, digest(input.message), input.botId, input.conversationId ?? null, Date.now());
  } catch { /* Telemetry cannot prevent the task from being routed. */ }
  const result = await withRoutingModelBatch(id, () => id ? withJevUsageBatch(id, work) : work());
  if (!id) return result;
  try {
    const allowed = [...new Set([input.botId, result.suggestion?.bot.id, result.coding?.workerBotId, result.coding?.orchestratorBotId]
      .filter((value): value is string => typeof value === "string" && value.length > 0 && value.length <= 100))];
    routingUsageStore().prepare("UPDATE jev_routing_batches SET allowed_bot_ids=?, ready=1 WHERE id=? AND ready=0")
      .run(JSON.stringify(allowed), id);
    return { ...result, jevUsageBatch: id };
  } catch { return result; }
}

/** Called only inside the creation endpoint's transaction, after its normal routing checks, for its new chat. */
export function registerRoutingUsageTarget(token: unknown, conversationId: string, sourceConversationId?: string) {
  try {
    const row = pending(token), conversation = getConversation(conversationId);
    if (!row || !conversation || row.target_conversation_id || !sourceExists(row) || !allows(row, conversation.bot_id)
      || (row.source_conversation_id ?? null) !== (sourceConversationId ?? null) || conversation.created < row.created) return false;
    const handle = routingUsageStore();
    if (handle.prepare("SELECT 1 FROM runs WHERE conversation_id=? LIMIT 1").get(conversationId)
      || handle.prepare("SELECT 1 FROM messages WHERE conversation_id=? LIMIT 1").get(conversationId)) return false;
    handle.prepare("UPDATE jev_routing_batches SET target_conversation_id=? WHERE id=? AND target_conversation_id IS NULL AND bound_run_id IS NULL")
      .run(conversationId, row.id);
    return true;
  } catch { return false; }
}

/** Exact saved message + actual run/chat + server-selected bot + one-time token. A mismatch stays unattributed. */
export function bindRoutingUsageToRun(token: unknown, runId: string, conversationId: string, prompt: string) {
  if (!validToken(token)) return false;
  try {
    const handle = routingUsageStore();
    return taskTransaction(handle, () => {
      const row = pending(token), conversation = getConversation(conversationId);
      if (!row || !conversation || row.prompt_digest !== digest(prompt) || !sourceExists(row) || !allows(row, conversation.bot_id)) return false;
      if (row.target_conversation_id ? row.target_conversation_id !== conversationId : row.source_conversation_id !== conversationId) return false;
      const run = handle.prepare("SELECT started FROM runs WHERE id=? AND conversation_id=?").get(runId, conversationId) as { started: number } | undefined;
      const message = handle.prepare("SELECT content FROM messages WHERE run_id=? AND conversation_id=? AND role='user' ORDER BY created,rowid LIMIT 1")
        .get(runId, conversationId) as { content: string } | undefined;
      if (!run || run.started < row.created || !message || digest(message.content) !== row.prompt_digest) return false;
      handle.prepare("UPDATE jev_routing_batches SET bound_run_id=? WHERE id=? AND bound_run_id IS NULL").run(runId, row.id);
      bindJevUsageBatch(row.id, runId, conversationId);
      bindRoutingModelUsage(row.id, runId);
      return true;
    });
  } catch { return false; }
}
