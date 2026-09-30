import type { MessageRow } from "./db";
import { readConfig, type TurnConfig } from "./provider";
import type { AgentRun } from "./types";
import { isLocalHost, type PastReasoning } from "./modelContext";
import { reasoningFor } from "./reasoning";
import { FULL_RESERVE_WINDOW } from "./contextPolicy";

/**
 * Thinking models on llama.cpp (speed step 12). Their chat templates render a past assistant turn with its reasoning
 * (<think>…</think>), and llama-server keeps the reasoning the model generated in its cache. A turn sent back without
 * reasoning_content renders an empty or no think block, so the next prompt leaves the cache exactly where the previous
 * one ended: a hybrid model (Qwen3-Next, Qwen3.8) then restores a context checkpoint before that point or processes the
 * whole prompt again, and a sliding-window one (Laguna) mostly does too. The model's own turns therefore carry their
 * reasoning back, so each request extends the previous one exactly, and the model reads its own earlier reasoning in the
 * tool loop as its template expects. scripts/prefix-replay.mjs --thinking measures it.
 *
 * Only for a llama.cpp server on this machine or network whose template renders reasoning (pastReasoning, found by
 * lib/modelContext.ts); hosted APIs never get the field. Only when the run thinks, only for turns the model itself wrote
 * (not another bot's before a handoff), and only from a 64k window: below it the history is compacted every few rounds
 * and reasoning sent back fills it sooner (the 32k replay took an extra compaction step: 89 KB re-processed instead of 53).
 * The current run's turns always; earlier runs' turns only where the template keeps reasoning across user messages
 * (scope "all": Laguna, Qwen3.8), written by the same bot on the same connection and model. There, leaving them out
 * re-renders every one of them at the next run's first request: the follow-up re-processed 40 KB instead of 0.7 KB at
 * 256k. A template that drops reasoning before the last user message (scope "run": Qwen3, GLM) drops them anyway, so the
 * follow-up's first request re-processes the previous tool loop: the price of the reasoning the template asks for there.
 *
 * Bounded: one turn's reasoning above turnBytes is not sent back (the template renders its empty think block), and each
 * run's turns together get at most ECHO_SHARE of the history budget, first come first served. A turn's choice depends
 * only on that turn and the ones before it in its run, so it renders the same way in every later request and run.
 * SPARK_REASONING_ECHO=off switches it off, "run" keeps it to the current run (both for measurements).
 */
export const ECHO_TURN_BYTES = 16 * 1024;
export const ECHO_SHARE = 0.25;

export type ReasoningEcho = { scope: PastReasoning; runId?: string; anchor?: string; botId?: string; endpoint: string; model: string; turnBytes: number; runBytes: number };

/** The policy for one request, or undefined when nothing is sent back. limit: the request's window; historyBudget: its
 * compaction budget in tokens at pressure 1, so a retry after a context rejection makes the same choices. */
export function reasoningEcho(cfg: TurnConfig, { limit, historyBudget }: { limit: number; historyBudget: number }, botId?: string): ReasoningEcho | undefined {
  const run = cfg.runContext, setting = process.env.SPARK_REASONING_ECHO;
  if (!cfg.pastReasoning || setting === "off" || cfg.ollamaContext || limit < FULL_RESERVE_WINDOW || !run || (!run.runId && !run.anchor)) return undefined;
  try { if (!isLocalHost(new URL(cfg.endpoint.baseUrl).hostname)) return undefined; } catch { return undefined; }
  // The run's own choice, without the floor that output recovery and the closing answer put on a request (reasoningEffort
  // and the llama.cpp enable flag, lib/outputBudget.ts): a template that renders reasoning whether or not the request
  // thinks (Qwen3.8) would otherwise re-render every turn of the run.
  const wire = reasoningFor({ ...cfg, reasoningEffort: undefined, enableThinking: readConfig().enableThinking }).wire;
  if (wire.kind !== "template" || !wire.enable) return undefined;
  const runBytes = Math.max(0, Math.floor(historyBudget * ECHO_SHARE)) * 3;
  return { scope: cfg.pastReasoning === "all" && setting !== "run" ? "all" : "run", runId: run.runId, anchor: run.anchor, botId, endpoint: cfg.endpoint.id, model: cfg.model,
    turnBytes: Math.min(ECHO_TURN_BYTES, runBytes), runBytes };
}

const botOf = (snapshot: string): string | undefined => { try { return JSON.parse(snapshot || "null")?.id; } catch { return undefined; } };
/** Rendered as a turn: lib/context.ts skips an assistant row with neither text nor tool calls. */
const rendered = (row: MessageRow) => Boolean(row.content) || Boolean(row.tool_calls && row.tool_calls !== "[]");

/**
 * The turns that carry their reasoning. The current run's: rows of echo.runId, or from the anchor on for a run without a
 * runs row. With scope "all" also earlier runs' turns by the same bot on the same connection and model (`runs`: the
 * conversation's runs; a row written after a handoff to another bot is left out, its model is not the run's).
 */
export function echoedTurns(rows: readonly MessageRow[], echo: ReasoningEcho, runs: readonly Pick<AgentRun, "id" | "endpoint" | "model" | "bot_snapshot">[] = []): Set<string> {
  const ids = new Set<string>(), used = new Map<string, number>();
  const earlier = new Set(echo.scope === "all" ? runs.filter(run => run.id !== echo.runId && run.endpoint === echo.endpoint && run.model === echo.model && botOf(run.bot_snapshot ?? "") === echo.botId).map(run => run.id) : []);
  const start = echo.runId ? -1 : rows.findIndex(row => row.id === echo.anchor);
  rows.forEach((row, index) => {
    if (row.role !== "assistant" || !row.reasoning || !rendered(row) || (echo.botId && botOf(row.bot_snapshot) !== echo.botId)) return;
    const current = echo.runId ? row.run_id === echo.runId : start >= 0 && index >= start && !earlier.has(row.run_id);
    if (!current && !earlier.has(row.run_id)) return;
    const key = current ? "" : row.run_id, bytes = Buffer.byteLength(row.reasoning), total = (used.get(key) ?? 0) + bytes;
    if (bytes > echo.turnBytes || total > echo.runBytes) return;
    used.set(key, total); ids.add(row.id);
  });
  return ids;
}
