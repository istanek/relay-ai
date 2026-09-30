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
 * reasoning_content renders an empty or no think block, so the next prompt leaves the cache at that turn, and a hybrid
 * (Qwen3-Next, Qwen3.8) or sliding-window (Laguna) model resumes from its latest context checkpoint before it. Sending the
 * model's own turns back with their reasoning makes each request extend the previous one exactly, but it only pays where
 * the template keeps rendering them and the window has room for them.
 *
 * - A template that keeps reasoning across user messages (pastReasoning "all": Qwen3.8, Laguna) gets it by default from a
 *   128k window, when the run thinks: the current run's turns and earlier runs' by the same bot on the same connection
 *   and model. Only the current run's is worse warm than none (a follow-up re-renders the whole previous run), and below
 *   128k the reasoning brings compaction forward (5 runs at 64k: a step).
 * - A template that drops reasoning before the last user message (pastReasoning "run": Qwen3, GLM) gets none: every
 *   steering message, note and follow-up re-renders the tool loop before it without reasoning, which costs more than
 *   exact extensions save (5 runs 109 / 110 instead of 69 / 89 KB; 2 runs with a cutoff 66 / 268 instead of 41 / 108).
 *
 * Which turns:
 * - Every turn of the current run (one above turnBytes is not sent back; its empty think block leaves the cache there
 *   once). Only compaction bounds them: their reasoning counts in the history budget, and a step keeps the newest turns'
 *   within stepBytes, an eighth of the budget. So every request between two steps extends the one before and carries the
 *   reasoning of every turn since the last step, however long the run.
 * - Earlier runs' turns within earlierBytes (ECHO_EARLIER_BYTES) together, oldest first over the turns the request sends;
 *   the first that does not fit closes the bound. Which turns keep their reasoning then never changes until the horizon
 *   moves, a run never waits for earlier runs, and a follow-up leaves the cache no earlier than the first turn the bound
 *   leaves out, a turn of the previous run. Keeping the newest instead (the previous run's, say) would leave it at the
 *   oldest turn that had reasoning, at every follow-up.
 * - Only turns after the conversation's horizon (agent_state.reasoning_from, a message row). It moves only where the
 *   prompt is processed again anyway: at a compaction step to just before the current run's newest turns it keeps; at a
 *   restore of compacted history and at a cold start the app sees (its own local server started after the conversation's
 *   last run on it: an app restart, a model reload; coldLocalServer) to the newest row.
 * - A cold start the app does not see pays for earlierBytes at most. llama-server (b10360 defaults: -np auto with unified
 *   KV, --cache-idle-slots, --cache-ram 8192) saves every idle slot to its RAM prompt cache and clears it whenever another
 *   task starts, and the app starts one after every completed chat run (learning, on by default), besides titles, workers
 *   and other conversations. A slot state over that limit, checkpoints included, is not saved: Qwen3.8-27B keeps 64 KiB a
 *   token, so from roughly 80-120k tokens a conversation starts every follow-up from scratch.
 *
 * SPARK_REASONING_ECHO, for measurements and at any window: off; run = the current run's turns, whatever the template;
 * all = every turn the template keeps, without the bound. SPARK_REASONING_ECHO_EARLIER_KB: another bound. Unset or auto:
 * the default above.
 *
 * MEASUREMENTS, scripts/prefix-replay.mjs --thinking --no-cutoff, Qwen3.8-like template (Laguna-like within 0.5 KB): KB
 * processed, full attention / hybrid with checkpoints every 1024 tokens. b10360 also saves one a few tokens before the end
 * of every prompt (tools/server/server-context.cpp), so for the turn a request leaves out the attention figure is the
 * closer one. warm: one slot keeps the conversation, every request after the first. cold: the same requests with each
 * follow-up's first from scratch, a cold start the app does not see; seen: the same when the app sees it. prompts: every
 * request's prompt together. The same at 64k, 128k and 256k, except that the default sends nothing below 128k:
 *                  not sent       this run only   default        no bound (step 12b)
 *   2 runs  warm    40 /  51       68 /  68        29 /  29       29 /  29
 *           cold   108 / 119      101 / 101       111 / 111      111 / 111      seen 101
 *        prompts   775            820             839            839
 *   5 runs  warm    69 /  90      110 / 111        61 /  62       52 /  52
 *           cold   385 / 399      373 / 373       425 / 425      434 / 434      seen 373
 *        prompts  1843           1905            2096           2131
 * The bound, ten runs with three times the reasoning at 128k (--followups=9 --reasoning-scale=3), warm | cold: not sent
 * 117 / 157 | 1037 / 1056, this run only 192 / 193 | 1016, 8 KB 168 / 171 | 1087, 16 KB 161 / 164 | 1146, 32 KB
 * 152 / 153 | 1273, 64 KB 135 / 135 | 1504, no bound 216 / 216 | 1847 / 1880 and a compaction step, only the previous
 * run's (what-if) 361 / 790 | 1152; at 256k the same, but no bound takes no step (90 / 90 | 1722). 16 KB keeps a cold
 * start within 2-12 % of not sending in every replay (5 runs x3: 431 against 385 / 399, 32 KB 486, no bound 545) and the
 * light runs' warm gain. With an output cutoff, whose recovery and closing answer switch thinking off and so re-render
 * Qwen3.8's head and every Laguna turn anyway, 5 runs at 128k: default 189 / 189 | 473 against 190 / 202 | 441 / 446 not
 * sent (Laguna-like 120 / 186 | 437 / 470 against 124 / 202 | 408 / 445). The current run's turns are never left out: one
 * run of 120 rounds at 128k with 3 KB of reasoning and 1 KB results (tests/reasoning-echo.test.mjs) takes 2 compaction
 * steps, warm 334 / 409 against 135 / 269 not sent, which takes none.
 */
export const ECHO_TURN_BYTES = 16 * 1024;
export const ECHO_STEP_SHARE = 0.125;
export const ECHO_EARLIER_BYTES = 16 * 1024;
export const ECHO_MIN_WINDOW = 131072;

export type EchoSetting = "auto" | "off" | "run" | "all";
export const echoSetting = (): EchoSetting => {
  const value = process.env.SPARK_REASONING_ECHO?.trim().toLowerCase();
  return value === "off" || value === "run" || value === "all" ? value : "auto";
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
  const stepBytes = Math.max(0, Math.floor(historyBudget * ECHO_STEP_SHARE)) * 3;
  const earlierBytes = earlierSetting() ?? (echoSetting() === "all" ? Number.POSITIVE_INFINITY : Math.min(ECHO_EARLIER_BYTES, stepBytes));
  return { scope, runId: run.runId, anchor: run.anchor, botId, endpoint: cfg.endpoint.id, model: cfg.model, turnBytes: Math.min(ECHO_TURN_BYTES, stepBytes), stepBytes,
    earlierBytes, from, omitted: new Set(omitted) };
}

const botOf = (snapshot: string): string | undefined => { try { return JSON.parse(snapshot || "null")?.id; } catch { return undefined; } };
/** Rendered as a turn: lib/context.ts skips an assistant row with neither text nor tool calls. */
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
 * while it runs one (lib/localModels.ts), and that server was started after this conversation's latest run on it, by an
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

/** At a run's start (lib/llm.ts), with its capacity known: on a cold cache the app can see, no earlier run's turn carries
 * its reasoning from now on. Returns whether the run starts cold. */
export function echoAtRunStart(conversationId: string, cfg: TurnConfig, limit: number): boolean {
  const cold = coldLocalServer(conversationId, cfg);
  if (cold && echoScope(cfg, limit)) saveReasoningFrom(conversationId, newestMessageId(conversationId));
  return cold;
}
