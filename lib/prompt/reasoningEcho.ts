import { listMessages, newestMessageId, saveReasoningFrom, type MessageRow } from "../storage/db";
import { readConfig, type TurnConfig } from "../models/provider";
import type { AgentRun } from "../types";
import type { PastReasoning } from "../models/modelContext";
import { isLocalHost } from "../models/localHost";
import { reasoningFor } from "../models/reasoning";
import { llamaBaseUrl } from "../models/localModelConnection";
import { ownServerGeneration } from "../models/localModels";

/**
 * Reasoning sent back (reasoning_content) to thinking models on a local llama.cpp server (speed step 12): off by default.
 *
 * Their chat templates render a past assistant turn with its reasoning: Qwen3.8 (preserve_thinking) and Laguna every turn
 * (pastReasoning "all"), Qwen3 and GLM the turns after the last user message ("run"). llama-server caches the reasoning
 * the model generated, so a turn sent back without it leaves the cache where the previous prompt ended, and b10360 saves
 * a context checkpoint a few tokens before the end of every prompt (tools/server/server-context.cpp, checkpoint_offsets),
 * so hybrid (Qwen3-Next, Qwen3.8) and sliding-window (Laguna) models resume there too. Not sending costs each assistant
 * turn's visible text (calls, arguments, answer) processed once more. Sending costs the reasoning in every later prompt
 * until a compaction step drops it, which measured more (MEASUREMENTS below):
 * - Long runs: the reasoning brings compaction steps, and each processes the prompt again (128k, 120 rounds of reads: 2
 *   steps and 333 KB warm against none and 135). Sending is ahead only when every turn writes large arguments (6 KB: 541
 *   against 720 KB at 128k, 901 against 1556 at 256k) and level (within 2 %) in runs that take no step.
 * - A cold start mid-run processes the whole prompt, the current run's reasoning included: up to 190 KB at 128k and 434 KB
 *   at 256k, 70 % of it. The slot is idle while the run's tools work, and with -np auto (unified KV) and
 *   --cache-idle-slots b10360 saves every idle slot to its RAM prompt cache and clears it when another task starts: a
 *   delegated worker on the same server, another conversation, a title, learning after a run. A state over --cache-ram
 *   (8192 MiB; Qwen3.8-27B keeps 64 KiB a token, so roughly 80-120k tokens with its checkpoints) is not saved, and the
 *   reasoning brings a conversation there much sooner (256k, 200 rounds: largest prompt 609 KB against 233).
 * - Decoding attends to the whole context. Qwen3.8-27B reads about 16 GB of weights and 64 KiB a token of context for
 *   every token it generates, so 10k tokens (about 30 KB) of reasoning carried slow decoding by 3-4 %; the long run above
 *   carries 89 KB on average (an estimate: the replays count prompt processing only).
 * - Short conversations gain little warm (2 runs 29 against 40 KB, 5 runs 61 against 69) and lose cold (111 against 108,
 *   425 against 385). A template that drops reasoning before the last user message loses warm too: every steering message,
 *   note and follow-up re-renders the tool loop before it without reasoning.
 *
 * SPARK_REASONING_ECHO, for live A/B measurements of cache_n (run.capacity logs pastReasoning and echo), at any window and
 * only when the run thinks: run = the current run's turns; all = every turn the template keeps (with "run" the current
 * run's), earlier runs' within ECHO_EARLIER_BYTES (SPARK_REASONING_ECHO_EARLIER_KB: another bound); unset or anything
 * else: off. Which turns then:
 * - Every turn of the current run (one above turnBytes is not sent back; its empty think block leaves the cache there
 *   once). Only compaction bounds them: their reasoning counts in the history budget, and a step keeps the newest turns'
 *   within stepBytes, an eighth of the budget. So every request between two steps extends the one before.
 * - Earlier runs' turns by the same bot on the same connection and model within earlierBytes together, oldest first over
 *   the turns the request sends; the first that does not fit closes the bound. Which turns keep their reasoning then never
 *   changes until the horizon moves, and a follow-up leaves the cache no earlier than the first turn the bound leaves out.
 * - Only turns after the conversation's horizon (agent_state.reasoning_from, a message row). It moves only where the
 *   prompt is processed again anyway: at a compaction step to just before the current run's newest turns it keeps; at a
 *   restore of compacted history and at a cold start the app sees (its own local server started after the conversation's
 *   last run on it: an app restart, a model reload; coldLocalServer) to the newest row. A cold start the app does not see
 *   (above) processes everything sent.
 *
 * MEASUREMENTS, KB processed: full attention / hybrid with checkpoints every 1024 tokens (for a turn sent without its
 * reasoning the attention figure is the closer one, above). scripts/prefix-replay.mjs --thinking --no-cutoff
 * --followups=1|4, Qwen3.8-like template (Laguna-like within 0.5 KB). warm: one slot keeps the conversation, every request
 * after the first. cold: the same with each follow-up's first request from scratch; seen: the same when the app sees it.
 * prompts: every request's prompt together. The same at 64k, 128k and 256k (all at 64k, 5 runs: 63 / 64 | 422 | 2081):
 *                  not sent (default)  this run only   all
 *   2 runs  warm    40 /  51            68 /  68        29 /  29
 *           cold   108 / 119           101 / 101       111 / 111     seen 101
 *        prompts   775                 820             839
 *   5 runs  warm    69 /  90           110 / 111        61 /  62
 *           cold   385 / 399           373 / 373       425 / 425     seen 373
 *        prompts  1843                1905            2096
 * With an output cutoff (its recovery and closing answer switch thinking off, which re-renders Qwen3.8's head and every
 * Laguna turn anyway), 5 runs at 128k, warm | cold: not sent 190 / 202 | 441 / 446, all 189 / 189 | 473; Qwen3-like,
 * this run only 107 / 311 | 408 / 575 against 70 / 147 | 389 / 446.
 * scripts/reasoning-long-run.mjs, one run, Qwen3.8-like: window, rounds, bytes a turn of reasoning, result and arguments;
 * not sent | all: compaction steps, KB warm, prompt KB mean / largest:
 *   128k  60  2000 3000    0   0   182 /  182   99 / 190 | 1   350 /  357  146 / 275
 *   128k 120  3000 1000    0   0   135 /  269   75 / 142 | 2   333 /  408  164 / 272
 *   128k 120  3000 6000    0   5  1550 / 1589  192 / 272 | 9  2226 / 2299  205 / 276
 *   256k 100  2000 3000    0   0   305 /  305  160 / 313 | 0   299 /  299  257 / 506
 *   256k 200  3000 1000    0   0   226 /  450  120 / 233 | 1   466 /  474  322 / 609
 *   128k  60  1500 1000 6000   2   720 /  760  167 / 274 | 3   541 /  574  177 / 273
 *   128k 120  2000  500 3000   2   766 /  781  170 / 273 | 5   938 /  977  190 / 274
 *   256k 200  2000  500 3000   1  1107 / 1114  331 / 607 | 3  1312 / 1335  395 / 612
 *   256k 120  1500 1000 6000   2  1556 / 1625  364 / 617 | 2   901 /  936  386 / 617
 */
export const ECHO_TURN_BYTES = 16 * 1024;
export const ECHO_STEP_SHARE = 0.125;
export const ECHO_EARLIER_BYTES = 16 * 1024;

export type EchoSetting = "off" | "run" | "all";
/** SPARK_REASONING_ECHO: run or all; unset or anything else is off, the default. */
export const echoSetting = (): EchoSetting => {
  const value = process.env.SPARK_REASONING_ECHO?.trim().toLowerCase();
  return value === "run" || value === "all" ? value : "off";
};
/** SPARK_REASONING_ECHO_EARLIER_KB, for measurements: the bound on earlier runs' reasoning in KB instead of the default. */
const earlierSetting = (): number | undefined => {
  const value = process.env.SPARK_REASONING_ECHO_EARLIER_KB?.trim(), kb = value ? Number(value) : NaN;
  return Number.isFinite(kb) && kb >= 0 ? Math.floor(kb * 1024) : undefined;
};

/** One request's policy. stepBytes: what a compaction step keeps of the current run's newest reasoning. earlierBytes: the
 * bound on earlier runs' reasoning. from: the horizon; no turn at or before this row carries its reasoning ('' = none).
 * omitted: the rows the request does not send, which take nothing from the bound. */
export type ReasoningEcho = { scope: PastReasoning; runId?: string; anchor?: string; botId?: string; endpoint: string; model: string; turnBytes: number; stepBytes: number;
  earlierBytes: number; from: string; omitted: ReadonlySet<string> };

/** Which turns a run on this connection sends back with their reasoning, or undefined for none. */
export function echoScope(cfg: TurnConfig): PastReasoning | undefined {
  const setting = echoSetting();
  if (!cfg.pastReasoning || setting === "off" || cfg.ollamaContext) return undefined;
  try { if (!isLocalHost(new URL(cfg.endpoint.baseUrl).hostname)) return undefined; } catch { return undefined; }
  // The run's own choice, without the floor that output recovery and the closing answer put on a request (reasoningEffort
  // and the llama.cpp enable flag, lib/agent/outputBudget.ts): a template that renders reasoning whether or not the request
  // thinks (Qwen3.8) would otherwise re-render every turn of the run.
  const wire = reasoningFor({ ...cfg, reasoningEffort: undefined, enableThinking: readConfig().enableThinking }).wire;
  if (wire.kind !== "template" || !wire.enable) return undefined;
  return setting === "run" ? "run" : cfg.pastReasoning;
}

/** The policy for one request, or undefined when nothing is sent back. historyBudget: the request's compaction budget in
 * tokens at pressure 1, so a retry after a context rejection makes the same choices; from and omitted: the conversation's
 * horizon and the rows the request leaves out. */
export function reasoningEcho(cfg: TurnConfig, { historyBudget }: { historyBudget: number }, botId?: string, from = "", omitted: Iterable<string> = []): ReasoningEcho | undefined {
  const run = cfg.runContext;
  if (!run || (!run.runId && !run.anchor)) return undefined;
  const scope = echoScope(cfg);
  if (!scope) return undefined;
  const stepBytes = Math.max(0, Math.floor(historyBudget * ECHO_STEP_SHARE)) * 3;
  const earlierBytes = earlierSetting() ?? Math.min(ECHO_EARLIER_BYTES, stepBytes);
  return { scope, runId: run.runId, anchor: run.anchor, botId, endpoint: cfg.endpoint.id, model: cfg.model, turnBytes: Math.min(ECHO_TURN_BYTES, stepBytes), stepBytes,
    earlierBytes, from, omitted: new Set(omitted) };
}

const botOf = (snapshot: string): string | undefined => { try { return JSON.parse(snapshot || "null")?.id; } catch { return undefined; } };
/** Rendered as a turn: lib/prompt/assembly.ts skips an assistant row with neither text nor tool calls. */
const rendered = (row: MessageRow) => Boolean(row.content) || Boolean(row.tool_calls && row.tool_calls !== "[]");
/** The current run's first row: its rows, or from the anchor on for a run without a runs row; -1 before it has one. */
const firstOfRun = (rows: readonly MessageRow[], echo: ReasoningEcho) => rows.findIndex(row => echo.runId ? row.run_id === echo.runId : row.id === echo.anchor);

/**
 * The turns that carry their reasoning, and whether each is the current run's or an earlier run's: turns after the
 * horizon that the request sends, within turnBytes each; every one of the current run (rows of echo.runId, or from the
 * anchor on for a run without a runs row) and, with scope "all", earlier runs' by the same bot on the same connection and
 * model within earlierBytes together (`runs`: the conversation's runs; a row written after a handoff to another bot is left
 * out, its model is not the run's). A horizon no row matches leaves every turn in.
 */
export function echoedTurns(rows: readonly MessageRow[], echo: ReasoningEcho, runs: readonly Pick<AgentRun, "id" | "endpoint" | "model" | "bot_snapshot">[] = []): Map<string, "current" | "earlier"> {
  const turns = new Map<string, "current" | "earlier">();
  const earlier = new Set(echo.scope === "all" ? runs.filter(run => run.id !== echo.runId && run.endpoint === echo.endpoint && run.model === echo.model && botOf(run.bot_snapshot ?? "") === echo.botId).map(run => run.id) : []);
  const horizon = echo.from ? rows.findIndex(row => row.id === echo.from) : -1;
  const start = echo.runId ? -1 : firstOfRun(rows, echo);
  let spent = 0, closed = false;
  rows.forEach((row, index) => {
    if (index <= horizon || row.role !== "assistant" || !row.reasoning || !rendered(row) || echo.omitted.has(row.id) || (echo.botId && botOf(row.bot_snapshot) !== echo.botId)) return;
    const current = echo.runId ? row.run_id === echo.runId : start >= 0 && index >= start && !earlier.has(row.run_id);
    if (!current && !earlier.has(row.run_id)) return;
    const bytes = Buffer.byteLength(row.reasoning);
    if (bytes > echo.turnBytes) return;
    if (current) { turns.set(row.id, "current"); return; }
    // Earlier runs' turns oldest first; the first that does not fit closes the bound, so the turns that keep their
    // reasoning never change until the horizon moves, and a follow-up leaves the cache no earlier than that turn.
    if (closed || spent + bytes > echo.earlierBytes) { closed = true; return; }
    spent += bytes; turns.set(row.id, "earlier");
  });
  return turns;
}

/**
 * A compaction step's horizon for the rows it sends (`sent`: row ids): every earlier run's reasoning goes, and the current
 * run's newest turns keep theirs within stepBytes, so the run keeps what it thought last and the step's history is not
 * mostly reasoning. The newest row when none keeps any; never a turn the step leaves out, never before the horizon so
 * far. Fewer rows sent never moves it back.
 */
export function stepHorizon(conversationId: string, echo: ReasoningEcho, sent: ReadonlySet<string>): string {
  const rows = listMessages(conversationId), stored = echo.from ? rows.findIndex(row => row.id === echo.from) : -1, first = firstOfRun(rows, echo);
  const limit = echo.stepBytes;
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
 * while it runs one (lib/models/localModels.ts), and that server was started after this conversation's latest run on it, by an
 * app restart or a model reload. The run's first request is then processed whole anyway. A server the app did not start
 * is taken as warm, even on the same port, and so is a slot another request cleared (the cold start the app does not
 * see, above); earlierBytes bounds what that one pays for earlier runs' reasoning.
 */
export function coldLocalServer(conversationId: string, cfg: TurnConfig): boolean {
  const generation = ownServerGeneration();
  if (generation === undefined || origin(cfg.endpoint.baseUrl) !== origin(llamaBaseUrl())) return false;
  const map = served(), cold = map.get(conversationId) !== generation;
  map.delete(conversationId); map.set(conversationId, generation);
  if (map.size > 1000) map.delete(map.keys().next().value!);
  return cold;
}

/** At a run's start (lib/agent/llm.ts): on a cold cache the app can see, no earlier run's turn carries its reasoning from now
 * on. Returns whether the run starts cold. */
export function echoAtRunStart(conversationId: string, cfg: TurnConfig): boolean {
  const cold = coldLocalServer(conversationId, cfg);
  if (cold && echoScope(cfg)) saveReasoningFrom(conversationId, newestMessageId(conversationId));
  return cold;
}
