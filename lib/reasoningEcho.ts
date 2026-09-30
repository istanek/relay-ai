import { listMessages, newestMessageId, saveReasoningFrom, type MessageRow } from "./db";
import { readConfig, type TurnConfig } from "./provider";
import type { AgentRun } from "./types";
import { isLocalHost, type PastReasoning } from "./modelContext";
import { reasoningFor } from "./reasoning";
import { llamaBaseUrl } from "./localModelConnection";
import { ownServerGeneration } from "./localModels";

/**
 * Thinking models on llama.cpp (speed step 12). Their chat templates render a past assistant turn with its reasoning
 * (<think>…</think>), and llama-server keeps the reasoning the model generated in its cache. A turn sent back without
 * reasoning_content renders an empty or no think block, so the next prompt leaves the cache where the previous one
 * ended: a hybrid model (Qwen3-Next, Qwen3.8) then restores a context checkpoint before that point or processes the whole
 * prompt again, and a sliding-window one (Laguna) mostly does too. Sending the model's own turns back with their
 * reasoning makes each request extend the previous one exactly, but it only pays where the template keeps rendering them
 * and the window has room for them.
 *
 * - A template that keeps reasoning across user messages (pastReasoning "all": Qwen3.8, Laguna) gets it by default from a
 *   128k window, when the run thinks: the current run's turns and earlier runs' by the same bot on the same connection
 *   and model. Only the current run's is worse than none (a follow-up re-renders the whole previous run), and below 128k
 *   the reasoning brings compaction forward (5 runs at 64k: a step).
 * - A template that drops reasoning before the last user message (pastReasoning "run": Qwen3, GLM) gets none: every
 *   steering message, note and follow-up re-renders the tool loop before it without reasoning, which costs more than
 *   exact extensions save (5 runs 109 / 110 instead of 69 / 89 KB; 2 runs with a cutoff 66 / 268 instead of 41 / 108).
 *
 * Which turns, so that every warm request extends the one before, and the current run is never starved:
 * - Each run's turns share one allowance, ECHO_SHARE of the history budget, first come first served over the turns the
 *   request sends (a turn a compaction step omitted takes nothing), and one turn above turnBytes is not sent back (the
 *   template renders its empty think block). The current run has an allowance of its own, whatever earlier runs took.
 *   A turn's choice depends only on it and its run's turns before it, so it stays the same in every later request and run.
 * - Only turns after the conversation's horizon (agent_state.reasoning_from, a message row). It moves only where the
 *   prompt is processed again anyway, and then no earlier run's turn keeps its reasoning: at a compaction step to just
 *   before the current run's newest turns, which keep theirs up to ECHO_STEP_KEEP of its allowance (what it thought last,
 *   and room for new turns); at a restore of compacted history and at a cold start the app sees, its own local server
 *   started after the conversation's last run on it (an app restart, a model reload; coldLocalServer), to the newest row.
 *   After such a point nothing in the server matches that reasoning any more, so keeping it would only make the point,
 *   every later cold start and the next step slower. Between two such points nothing is ever dropped: a bound there
 *   breaks the prefix at the oldest turn it drops, and costs warm requests more than it saves cold ones (MEASUREMENTS).
 *
 * SPARK_REASONING_ECHO, for measurements and at any window: off; run = the current run's turns, whatever the template;
 * all = every turn the template keeps. Unset or auto: the default above.
 *
 * MEASUREMENTS, scripts/prefix-replay.mjs --thinking --no-cutoff with a Qwen3.8-like template (Laguna-like within 1 KB):
 * KB processed, full attention / hybrid with checkpoints every 1024 tokens (as the app starts hybrid models). warm: one
 * slot keeps the conversation, every request after the first. cold: the same requests with each follow-up's first from
 * scratch, a cold start the app does not see (an evicted slot llama-server's RAM prompt cache does not restore, a server
 * it did not start restarting); seen: the same when the app sees it. prompts: every request's prompt together, what a
 * server without a prompt cache processes. The same at 64k, 128k and 256k, but the default sends nothing below 128k:
 *                  not sent          this run only        default
 *   2 runs  warm    40 /  51          68 /  68             29 /  29
 *           cold   108 / 119         101 / 101            111 / 111, seen 101 / 101
 *        prompts   775               820                  839
 *   5 runs  warm    69 /  90         110 / 111             52 /  52
 *           cold   385 / 399         373 / 373            434 / 434, seen 373 / 373
 *        prompts  1843              1905                 2131
 * Forced at 64k, the 5 runs take a compaction step (warm 98 / 98, cold 480 / 513). With an output cutoff, where recovery
 * and the closing answer switch thinking off and so re-render Qwen3.8's head and every Laguna turn anyway, the default is
 * about even: 2 runs warm 166 / 166 against 161 / 163 (Laguna-like 97 / 163 against 95 / 163), 5 runs 189 / 189 against
 * 190 / 202 (120 / 186 against 124 / 202). A bound on earlier runs' reasoning where a follow-up starts (the replay's
 * --bounds, 5 runs at 128k): only the previous run's warm 134 / 215, cold 395 / 395; the newest 16 KB 170 / 193, 426 / 426;
 * 32 KB is not reached there. Ten heavy runs at 256k (--reasoning-scale=3): the default warm 90 / 90 against 117 / 157, a
 * cold start the app sees 1016, one it does not see 1722 against 1037 / 1056, because it pays for all the reasoning since
 * the last such point; bounds where a follow-up starts cost warm requests far more (the previous run only 361 / 790, 32 KB
 * 561 / 916, 64 KB 666 / 847) and still leave that cold start above not sending (1152, 1278, 1505). llama-server saves an
 * idle slot in its RAM prompt cache (--cache-ram, 8 GiB by default) and restores it, so that cold start is the rare one.
 */
export const ECHO_TURN_BYTES = 16 * 1024;
export const ECHO_SHARE = 0.25;
export const ECHO_STEP_KEEP = 0.5;
export const ECHO_MIN_WINDOW = 131072;

export type EchoSetting = "auto" | "off" | "run" | "all";
export const echoSetting = (): EchoSetting => {
  const value = process.env.SPARK_REASONING_ECHO?.trim().toLowerCase();
  return value === "off" || value === "run" || value === "all" ? value : "auto";
};

/** One request's policy. runBytes: each run's allowance. from: the horizon; no turn at or before this row carries its
 * reasoning ('' = none). omitted: the rows the request does not send, which take nothing from an allowance. */
export type ReasoningEcho = { scope: PastReasoning; runId?: string; anchor?: string; botId?: string; endpoint: string; model: string; turnBytes: number; runBytes: number;
  from: string; omitted: ReadonlySet<string> };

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
 * compaction budget in tokens at pressure 1, so a retry after a context rejection makes the same choices; from and
 * omitted: the conversation's horizon and the rows the request leaves out. */
export function reasoningEcho(cfg: TurnConfig, { limit, historyBudget }: { limit: number; historyBudget: number }, botId?: string, from = "", omitted: Iterable<string> = []): ReasoningEcho | undefined {
  const run = cfg.runContext;
  if (!run || (!run.runId && !run.anchor)) return undefined;
  const scope = echoScope(cfg, limit);
  if (!scope) return undefined;
  const runBytes = Math.max(0, Math.floor(historyBudget * ECHO_SHARE)) * 3;
  return { scope, runId: run.runId, anchor: run.anchor, botId, endpoint: cfg.endpoint.id, model: cfg.model, turnBytes: Math.min(ECHO_TURN_BYTES, runBytes), runBytes,
    from, omitted: new Set(omitted) };
}

const botOf = (snapshot: string): string | undefined => { try { return JSON.parse(snapshot || "null")?.id; } catch { return undefined; } };
/** Rendered as a turn: lib/context.ts skips an assistant row with neither text nor tool calls. */
const rendered = (row: MessageRow) => Boolean(row.content) || Boolean(row.tool_calls && row.tool_calls !== "[]");
/** The current run's first row: its rows, or from the anchor on for a run without a runs row; -1 before it has one. */
const firstOfRun = (rows: readonly MessageRow[], echo: ReasoningEcho) => rows.findIndex(row => echo.runId ? row.run_id === echo.runId : row.id === echo.anchor);

/**
 * The turns that carry their reasoning, and whether each is the current run's or an earlier run's: turns after the
 * horizon that the request sends, of the current run (rows of echo.runId, or from the anchor on for a run without a runs
 * row) and, with scope "all", of earlier runs by the same bot on the same connection and model (`runs`: the
 * conversation's runs; a row written after a handoff to another bot is left out, its model is not the run's). A horizon
 * no row matches leaves every turn in.
 */
export function echoedTurns(rows: readonly MessageRow[], echo: ReasoningEcho, runs: readonly Pick<AgentRun, "id" | "endpoint" | "model" | "bot_snapshot">[] = []): Map<string, "current" | "earlier"> {
  const turns = new Map<string, "current" | "earlier">();
  const earlier = new Set(echo.scope === "all" ? runs.filter(run => run.id !== echo.runId && run.endpoint === echo.endpoint && run.model === echo.model && botOf(run.bot_snapshot ?? "") === echo.botId).map(run => run.id) : []);
  const horizon = echo.from ? rows.findIndex(row => row.id === echo.from) : -1;
  const start = echo.runId ? -1 : firstOfRun(rows, echo);
  const spent = new Map<string, number>();
  rows.forEach((row, index) => {
    if (index <= horizon || row.role !== "assistant" || !row.reasoning || !rendered(row) || echo.omitted.has(row.id) || (echo.botId && botOf(row.bot_snapshot) !== echo.botId)) return;
    const current = echo.runId ? row.run_id === echo.runId : start >= 0 && index >= start && !earlier.has(row.run_id);
    if (!current && !earlier.has(row.run_id)) return;
    // The current run's allowance is the one it keeps as an earlier run: the same turns, in the same order.
    const run = current ? "" : row.run_id, bytes = Buffer.byteLength(row.reasoning), used = spent.get(run) ?? 0;
    if (bytes > echo.turnBytes || used + bytes > echo.runBytes) return;
    spent.set(run, used + bytes); turns.set(row.id, current ? "current" : "earlier");
  });
  return turns;
}

/**
 * A compaction step's horizon for the rows it sends (`sent`: row ids): every earlier run's reasoning goes, and the current
 * run's newest turns keep theirs up to ECHO_STEP_KEEP of its allowance, so the run keeps what it thought last and has
 * room for new turns. The newest row when none keeps any; never a turn the step leaves out, never before the horizon so
 * far. Fewer rows sent never moves it back.
 */
export function stepHorizon(conversationId: string, echo: ReasoningEcho, sent: ReadonlySet<string>): string {
  const rows = listMessages(conversationId), stored = echo.from ? rows.findIndex(row => row.id === echo.from) : -1, first = firstOfRun(rows, echo);
  const limit = Math.floor(echo.runBytes * ECHO_STEP_KEEP);
  let at = rows.length - 1, kept = 0;
  for (let index = rows.length - 1; first >= 0 && index >= first && index > stored; index--) {
    const row = rows[index];
    if (row.role === "assistant" && !rendered(row)) continue;
    if (!sent.has(row.id)) break;
    if (row.role !== "assistant" || !row.reasoning || (echo.botId && botOf(row.bot_snapshot) !== echo.botId)) continue;
    const bytes = Buffer.byteLength(row.reasoning);
    if (bytes > echo.turnBytes) continue;
    if (kept + bytes > limit) break;
    kept += bytes; at = index - 1;
  }
  return at >= 0 ? rows[at].id : "";
}

/** conversation id -> the generation of the app's own local server its latest run there started on. Process memory: a
 * new app process starts without entries, like the server it starts. */
const served = () => (globalThis as { sparkReasoningServed?: Map<string, number> }).sparkReasoningServed ??= new Map();
const origin = (url: string) => { try { const parsed = new URL(url); return `${parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname}:${parsed.port}`; } catch { return ""; } };

/**
 * Whether a run starts on a cold cache the app can see, and records the run: the endpoint is the app's own local server
 * while it runs one (lib/localModels.ts), and that server was started after this conversation's latest run on it, by an
 * app restart or a model reload. The run's first request is then processed whole anyway. A server the app did not start
 * is taken as warm, even on the same port; a slot other requests took is mostly restored from llama-server's RAM prompt
 * cache (--cache-ram).
 */
export function coldLocalServer(conversationId: string, cfg: TurnConfig): boolean {
  const generation = ownServerGeneration();
  if (generation === undefined || origin(cfg.endpoint.baseUrl) !== origin(llamaBaseUrl())) return false;
  const map = served(), cold = map.get(conversationId) !== generation;
  map.delete(conversationId); map.set(conversationId, generation);
  if (map.size > 1000) map.delete(map.keys().next().value!);
  return cold;
}

/** At a run's start (lib/llm.ts), with its capacity known: on a cold cache the app can see, no earlier run's turn carries
 * its reasoning from now on. Returns whether the run starts cold. */
export function echoAtRunStart(conversationId: string, cfg: TurnConfig, limit: number): boolean {
  const cold = coldLocalServer(conversationId, cfg);
  if (cold && echoScope(cfg, limit)) saveReasoningFrom(conversationId, newestMessageId(conversationId));
  return cold;
}
