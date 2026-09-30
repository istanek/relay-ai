import type { MessageRow } from "./db";
import { readConfig, type TurnConfig } from "./provider";
import type { AgentRun } from "./types";
import { isLocalHost, type PastReasoning } from "./modelContext";
import { reasoningFor } from "./reasoning";

/**
 * Thinking models on llama.cpp (speed step 12). Their chat templates render a past assistant turn with its reasoning
 * (<think>…</think>), and llama-server keeps the reasoning the model generated in its cache. A turn sent back without
 * reasoning_content renders an empty or no think block, so the next prompt leaves the cache where the previous one
 * ended: a hybrid model (Qwen3-Next, Qwen3.8) then restores a context checkpoint before that point or processes the whole
 * prompt again, and a sliding-window one (Laguna) mostly does too. Sending the model's own turns back with their
 * reasoning makes each request extend the previous one exactly, but it only pays where the template keeps rendering them
 * and the window has room for them. scripts/prefix-replay.mjs --thinking measures it: KB re-processed over the warm
 * requests of a conversation, full attention / hybrid with checkpoints every 1024 tokens (as the app starts hybrid models).
 *
 * - A template that keeps reasoning across user messages (pastReasoning "all": Qwen3.8, Laguna) gets it by default from a
 *   128k window, for the current run's turns and earlier runs' by the same bot on the same connection and model. 5 runs:
 *   52 instead of 69 / 90 KB, every warm request an exact extension; 2 runs: 29 instead of 40 / 51. With an output cutoff,
 *   where the recovery switches thinking off and such a template re-renders its head or every turn anyway, it is about
 *   even (2 runs: 166 vs 161 / 163 Qwen3.8-like, 97 / 163 vs 95 / 163 Laguna-like; 5 runs: 189 vs 190 / 202). At 64k the
 *   same 5 runs took a compaction step for the reasoning (107 / 140 instead of 69 / 90), at 32k 2 runs did (55 / 89
 *   instead of 44 / 53), so nothing below 128k. The current run alone is worse than nothing at any window (2 runs: 68
 *   instead of 40 / 51): at the next run's first request every turn of the previous run loses its reasoning.
 * - A template that drops reasoning before the last user message (pastReasoning "run": Qwen3, GLM) gets none: every
 *   steering message, note and follow-up re-renders the tool loop before it without reasoning, which costs more than
 *   exact extensions save (5 runs 109 / 110 instead of 69 / 89 KB; 2 runs with a cutoff 66 / 268 instead of 41 / 108).
 *
 * Bounded: one turn's reasoning above turnBytes is not sent back (the template renders its empty think block), and all
 * turns of the conversation together get at most ECHO_SHARE of the history budget, first come first served, so ten runs
 * of heavy reasoning never take more room than one would. A turn's choice depends only on it and the turns before it, so
 * it renders the same way in every later request and run.
 *
 * SPARK_REASONING_ECHO, for measurements and at any window: off; run = the current run's turns, whatever the template;
 * all = every turn the template keeps. Unset or auto: the default above.
 */
export const ECHO_TURN_BYTES = 16 * 1024;
export const ECHO_SHARE = 0.25;
export const ECHO_MIN_WINDOW = 131072;

export type EchoSetting = "auto" | "off" | "run" | "all";
export const echoSetting = (): EchoSetting => {
  const value = process.env.SPARK_REASONING_ECHO?.trim().toLowerCase();
  return value === "off" || value === "run" || value === "all" ? value : "auto";
};

export type ReasoningEcho = { scope: PastReasoning; runId?: string; anchor?: string; botId?: string; endpoint: string; model: string; turnBytes: number; totalBytes: number };

/** Which turns a run on this connection sends back with their reasoning, or undefined for none; limit is its window. */
export function echoScope(cfg: TurnConfig, limit: number): PastReasoning | undefined {
  const setting = echoSetting();
  if (!cfg.pastReasoning || setting === "off" || cfg.ollamaContext) return undefined;
  if (setting === "auto" && (cfg.pastReasoning !== "all" || limit < ECHO_MIN_WINDOW)) return undefined;
  try { if (!isLocalHost(new URL(cfg.endpoint.baseUrl).hostname)) return undefined; } catch { return undefined; }
  // The run's own choice, without the floor that output recovery and the closing answer put on a request (reasoningEffort
  // and the llama.cpp enable flag, lib/outputBudget.ts): a template that renders reasoning whether or not the request
  // thinks (Qwen3.8) would otherwise re-render every turn of the run.
  const wire = reasoningFor({ ...cfg, reasoningEffort: undefined, enableThinking: readConfig().enableThinking }).wire;
  if (wire.kind !== "template" || !wire.enable) return undefined;
  return setting === "run" ? "run" : cfg.pastReasoning;
}

/** The policy for one request, or undefined when nothing is sent back. limit: the request's window; historyBudget: its
 * compaction budget in tokens at pressure 1, so a retry after a context rejection makes the same choices. */
export function reasoningEcho(cfg: TurnConfig, { limit, historyBudget }: { limit: number; historyBudget: number }, botId?: string): ReasoningEcho | undefined {
  const run = cfg.runContext;
  if (!run || (!run.runId && !run.anchor)) return undefined;
  const scope = echoScope(cfg, limit);
  if (!scope) return undefined;
  const totalBytes = Math.max(0, Math.floor(historyBudget * ECHO_SHARE)) * 3;
  return { scope, runId: run.runId, anchor: run.anchor, botId, endpoint: cfg.endpoint.id, model: cfg.model, turnBytes: Math.min(ECHO_TURN_BYTES, totalBytes), totalBytes };
}

const botOf = (snapshot: string): string | undefined => { try { return JSON.parse(snapshot || "null")?.id; } catch { return undefined; } };
/** Rendered as a turn: lib/context.ts skips an assistant row with neither text nor tool calls. */
const rendered = (row: MessageRow) => Boolean(row.content) || Boolean(row.tool_calls && row.tool_calls !== "[]");

/**
 * The turns that carry their reasoning. The current run's: rows of echo.runId, or from the anchor on for a run without a
 * runs row. With scope "all" also earlier runs' turns by the same bot on the same connection and model (`runs`: the
 * conversation's runs; a row written after a handoff to another bot is left out, its model is not the run's). All of them
 * share totalBytes in stored order.
 */
export function echoedTurns(rows: readonly MessageRow[], echo: ReasoningEcho, runs: readonly Pick<AgentRun, "id" | "endpoint" | "model" | "bot_snapshot">[] = []): Set<string> {
  const ids = new Set<string>();
  const earlier = new Set(echo.scope === "all" ? runs.filter(run => run.id !== echo.runId && run.endpoint === echo.endpoint && run.model === echo.model && botOf(run.bot_snapshot ?? "") === echo.botId).map(run => run.id) : []);
  const start = echo.runId ? -1 : rows.findIndex(row => row.id === echo.anchor);
  let used = 0;
  rows.forEach((row, index) => {
    if (row.role !== "assistant" || !row.reasoning || !rendered(row) || (echo.botId && botOf(row.bot_snapshot) !== echo.botId)) return;
    const current = echo.runId ? row.run_id === echo.runId : start >= 0 && index >= start && !earlier.has(row.run_id);
    if (!current && !earlier.has(row.run_id)) return;
    const bytes = Buffer.byteLength(row.reasoning);
    if (bytes > echo.turnBytes || used + bytes > echo.totalBytes) return;
    used += bytes; ids.add(row.id);
  });
  return ids;
}
