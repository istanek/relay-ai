import { addMessage, guardFired, updateMessage } from "../storage/db";
import { endCodeProgress } from "./codeProgress";
import { wait } from "../platform/limits";
import { reduceOutputReasoning, OUTPUT_RECOVERY_HINT, OUTPUT_RECOVERY_STRICT_HINT, PROSE_CONTINUATION_HINT, THINKING_LIMIT_HINT,
  THINKING_OFF_STRICT_HINT } from "./outputBudget";
import { brokeOff, InterruptedModelStreamError } from "../models/interruptedStream";
import { markGuardMoment, type ModelCall } from "../models/sentRequest";
import { providerWords, rejectionWords } from "../models/modelEndpointError";
import { reasoningFamily } from "../models/reasoning";
import { botIdentity, DEFAULT_BOT, type BotIdentity } from "../team/botTypes";
import { recordRunCall } from "./runLoopDispatch";
import type { TurnConfig, TurnResult } from "../models/provider";
import type { OutputBudget, RecoveryCounters, RunContext, RunLedger, Speaker } from "./runLoopState";
import type { CutoffKind } from "./runRecoveryEpisode";

/**
 * Request-side guards of the agent loop: the provider's context rejection and
 * the bounded per-progress-episode recoveries (an interrupted stream, an output
 * cutoff in reasoning, prose or a tool call). Predicates are pure; the record* functions
 * perform the writes, log lines and events in the order the loop always used,
 * and the loop keeps its own `continue`. Live reads (time left, shared rounds)
 * arrive as thunks and are evaluated in the original conjunction order, so the
 * number of remainingMs() calls and SQLite reads does not change.
 */
export const isContextRejection = (error: unknown): boolean => /context.{0,50}(length|window|limit|exceed)|too many tokens|maximum context/i.test(providerWords(error));

/** A response that broke off on the way says nothing of the model: it is asked for again this many times in an episode.
 * One the model made unusable, once. */
export const BROKEN_STREAM_LIMIT = 3;
/** Before the second and the third time, in case it is the server that needs a moment. */
export const brokenStreamPauseMs = (earlier: number): number => [0, 2_000, 10_000][Math.min(earlier, 2)];
/** That pause. "Send now" ends it early (step), and the next request answers the message; Stop and the time limit end the run (run). */
export async function pauseUnlessWritten(ms: number, step?: AbortSignal, run?: AbortSignal): Promise<void> {
  if (ms) try { await wait(ms, step); } catch (error) { if (run?.aborted) throw error; }
}

type StreamGate = { aborted: boolean; final: boolean; streamRecoveries: number; brokenStreams?: number;
  round: number; maxRounds: number; summaryTimeReached: () => boolean; roundsRemaining: () => number };
export function canRecoverStream(error: unknown, gate: StreamGate): error is InterruptedModelStreamError {
  return error instanceof InterruptedModelStreamError && !gate.aborted && !gate.final
    && (brokeOff(error) ? (gate.brokenStreams ?? 0) < BROKEN_STREAM_LIMIT : gate.streamRecoveries < 1)
    && gate.round + 1 < gate.maxRounds && !gate.summaryTimeReached() && gate.roundsRemaining() > 1;
}

/**
 * An unusable response when this episode's one recovery is already used. Nothing in it ran, and asking a third time in
 * the same words gets the same answer: a live run returned the same six tokens twice on a fully cached prompt and
 * ended `failed` with its evidence already collected (2026-11-11). While a request is left, the run closes instead
 * the way a run that stopped making progress closes (lib/agent/llm.ts): one closing turn without tools, judged on the
 * recorded evidence. A tool call written as text is not here; its text stands as the answer. Without a request left,
 * or in the closing turn itself, the error ends the run as before.
 */
/** An unusable response that is still text the model said: with its one recovery used, the text stands as the answer. */
export const standsAsAnswer = (error: InterruptedModelStreamError): boolean => error.causeKind === "text_call" || error.causeKind === "discarded";

export function closesAfterUnusable(error: unknown, gate: { aborted: boolean; final: boolean; round: number; maxRounds: number; roundsRemaining: () => number },
): error is InterruptedModelStreamError {
  return error instanceof InterruptedModelStreamError && !standsAsAnswer(error) && !gate.aborted && !gate.final
    && gate.round < gate.maxRounds && gate.roundsRemaining() >= 1;
}

const DISCARDED ="text and tool calls were discarded. Continuing once from the last completed action; earlier actions will not be replayed.";
const ASKED_AGAIN = "text and tool calls were discarded. Continuing from the last completed action; earlier actions will not be replayed.";
/** What an empty response is asked to do next; the same after one whose output the server discarded. */
const EMPTY_NEXT = "Continue the original task from completed results, with brief reasoning and one small complete next action allowed by your role, "
  + "or a final answer if the work is verified. Do not repeat completed actions, restart the task or expand its scope.";

/**
 * The tokens a response generated that the server returned neither as thinking, text nor a call: an "empty" response
 * that was not empty, or text with a call after it that never arrived. Text that came back accounts for at most one
 * token a byte, so the count is a floor. Known when the response had no thinking, or the server counted its thinking
 * itself (llama.cpp does not: lib/models/turnTelemetry.ts estimates it there); otherwise 0.
 *
 * Only on a server of one's own (the "llama" family of lib/models/reasoning.ts), where the usage counts what the
 * response shows. A hosted model's count can hold thinking it never returns, and a test double's is made up: an
 * Anthropic fixture's "Created claude.txt." counted more tokens than it has bytes.
 */
export function discardedOutputTokens(result: TurnResult, served: Pick<TurnConfig, "endpoint" | "model">): number {
  const generated = result.completionTokens;
  if (!(generated > 0) || result.toolCalls.length || reasoningFamily(served.endpoint, served.model) !== "llama") return 0;
  const thought = !result.reasoning.trim() ? 0 : result.telemetry?.source === "llama.cpp" ? null : result.telemetry?.reasoningTokens;
  return typeof thought === "number" ? Math.max(0, generated - thought - Buffer.byteLength(result.content)) : 0;
}
/** From this many on, the tokens of a response with nothing in it were a call and not an end marker with a line break or two. */
export const DISCARDED_OUTPUT_FROM = 4;
/** After text, from this many on: a model said what it would do ("I will check it with a script") and the call that
 * followed never arrived, so the sentence read as its whole answer (the owner's chat of 2026-12-06: a 12 s run that the
 * reviewer held back as not addressing the request). The dropped calls seen carried a script: 150 to 250 tokens more
 * than their sentence has bytes. The margin leaves markers a server strips from an answer far below it. */
export const DISCARDED_AFTER_TEXT_FROM = 64;

/**
 * After a response whose output the server discarded. A server that drops a call to a tool it was not offered returns
 * no text and no call (TensorFold), so the run cannot say "Unknown tool" as it does when the call arrives. The model
 * then made the same call again: a research bot asked to support its answer called write_file and execute_code, which
 * it is not given, until the run closed for attention. Told what happened and which tools it has, it took a step it
 * can take, most often handing the script to a teammate. Replays of five recorded requests, four times each
 * (GLM-5.3-Flash-EXL3, 2026-12-07), with the run's records read as notes: empty 16 of 20 with the plain instruction,
 * 18 of 20 with a sentence that such a call does not run, 0 of 20 with the tools named.
 */
export const discardedOutputHint = (offered: readonly string[]): string =>
  "The previous response produced output, but none of it was an answer or a call to a tool you are offered, so nothing ran. "
  + "A call to any other tool is discarded. "
  + (offered.length ? `The tools you are offered: ${offered.join(", ")}. ` : "No tools are offered in this request. ")
  + "If the step needs a tool you lack, give it to a teammate who has it when your role allows, or say in the answer what is missing. "
  + EMPTY_NEXT;
const PROVIDER_INTERRUPTED = { label: "Recovering interrupted response", flags: { interrupted: true }, replaced: "Replaced: the provider interrupted this response.",
  instruction: "Continue the original task. Use completed tool results already in history. Generate any unfinished tool call again in full; no action from the interrupted response was executed." };
/** What each kind of unusable response is called on screen, and what the model is told to do next. One row per cause. */
const STREAM_RECOVERY: Record<InterruptedModelStreamError["causeKind"], { label: string; flags: Record<string, boolean>; replaced: string;
  detail: (reasoningChange: string) => string; instruction: string }> = {
  empty: { label: "Recovering empty response", flags: { interrupted: false, empty: true }, replaced: "Replaced: the model ended without an answer or action.",
    detail: reasoningChange => `The model ended without an answer or tool call. Continuing once from the last completed action${reasoningChange}; earlier actions will not be replayed.`,
    instruction: `The previous response ended with no answer or action. ${EMPTY_NEXT}` },
  text_call: { label: "Recovering a tool call written as text", flags: { interrupted: false, textToolCall: true },
    replaced: "Replaced: the model wrote a tool call as text, so nothing ran.",
    detail: () => "The model wrote a tool call as text instead of calling the tool, so nothing ran. Continuing once from the last completed action; earlier actions will not be replayed.",
    instruction: "The previous response wrote a tool call as text (<tool_call>), so nothing ran. Call the tool itself instead of writing the call in the answer, "
      + "or give a final answer if the work is verified. Do not repeat completed actions, restart the task or expand its scope." },
  // What the model is told and what the step says come from the count of what was dropped: recordStreamRecovery.
  discarded: { label: "Recovering a call the server dropped", flags: { interrupted: false, discarded: true },
    replaced: "Replaced: the server returned the text and none of what the model generated after it, so nothing ran.",
    detail: () => `The server returned only the text of the response. Its ${DISCARDED}`, instruction: discardedOutputHint([]) },
  source_batch: { ...PROVIDER_INTERRUPTED, replaced: "Replaced: the requested read batch would not fit the context.",
    detail: () => `The requested read batch left too little context for useful source results. Its ${DISCARDED}`,
    instruction: "The requested batch was too large for this context and none of its actions ran. Retry with just one read_file call in the next response. Use completed results from earlier responses; do not repeat completed actions." },
  tool_batch: { ...PROVIDER_INTERRUPTED, replaced: "Replaced: the model requested too many actions at once.",
    detail: () => `The model requested more than 32 actions in one response. Its incomplete ${DISCARDED}`,
    instruction: "The response requested more than 32 tool calls and none of them ran. Continue from completed results only. Use at most 16 complete tool calls in a response; do not repeat already completed actions." },
  idle: { ...PROVIDER_INTERRUPTED, detail: () => `The model connection stopped producing output. Its incomplete ${DISCARDED}` },
  dropped: { ...PROVIDER_INTERRUPTED, detail: () => `The provider interrupted the response. Its incomplete ${DISCARDED}` },
  disconnected: { ...PROVIDER_INTERRUPTED, detail: () => `The connection broke in the middle of the response. Its incomplete ${ASKED_AGAIN}` },
  error: { ...PROVIDER_INTERRUPTED, detail: () => `The model server ended the response with an error. Its incomplete ${ASKED_AGAIN}` },
};

const discardedDetail = (tokens: number, change: string) =>
  `The model generated ${tokens.toLocaleString("en-US")} tokens that the server returned neither as text nor as a call to an offered tool: `
  + `most likely a call to a tool it is not given. Continuing once from the last completed action${change}; earlier actions will not be replayed.`;

type RejectedRound = { storedId: string; content: string; reasoning: string; earlierProse: string };
/** The interrupted response returned no executable call: reject its row, keep the earlier prose, record one recovery pair.
 * offered: the names of the tools the request offered, told to the model after a response whose output was discarded. */
export function recordStreamRecovery(error: InterruptedModelStreamError, ctx: RunContext, round: RejectedRound,
  speaker: Speaker, ledger: RunLedger, counters: RecoveryCounters, reasoningChange = "", offered: readonly string[] = []): void {
  counters.streamRecoveries++;
  guardFired(ctx.runId, "stream-recovery", { endpoint: speaker.endpoint.id, model: speaker.model, cause: error.causeKind,
    ...(error.causeKind === "error" ? { said: rejectionWords(error.message) } : {}) }, "info", error.causeKind);
  ledger.rounds++; ledger.promptTokens += error.result.promptTokens; ledger.completionTokens += error.result.completionTokens;
  // This request has not returned any executable calls. Earlier completed
  // tools remain in history; never replay them or salvage truncated JSON.
  const discarded = error.causeKind === "empty" || error.causeKind === "discarded" ? discardedOutputTokens(error.result, speaker) : 0;
  const plain = STREAM_RECOVERY[error.causeKind];
  const { label, flags, replaced, instruction, ...recovery } = discarded < DISCARDED_OUTPUT_FROM ? plain
    : { ...plain, instruction: discardedOutputHint(offered), detail: (change: string) => discardedDetail(discarded, change) };
  updateMessage(round.storedId, round.content, round.reasoning, "", "rejected", replaced);
  ctx.emit({ type: "replace_reply", text: round.earlierProse, rejectedMessageId: round.storedId, reason: replaced });
  if (ctx.runId) endCodeProgress(ctx.runId, ctx.emit);
  const detail = recovery.detail(reasoningChange);
  const { id } = recordRunCall(ctx, speaker, "stream_recovery", "recover_stream", round.storedId);
  const botSnapshot = JSON.stringify(botIdentity(speaker.bot));
  addMessage(ctx.conversationId, "tool", JSON.stringify({ ...flags, incompleteCallsExecuted: false, instruction }),
    { runId: ctx.runId, botSnapshot, name: "recover_stream", toolCallId: id, detail });
  ctx.emit({ type: "stage", id, label, icon: "list", state: "active", detail });
  ctx.emit({ type: "stage", id, label, icon: "list", state: "done", detail });
}

/**
 * A closing answer that broke off on the way. It asks for no action, so it is simply asked for again: the run's work is
 * done or recorded by then, and only the words that say so are missing. Twice at most in a run.
 */
export function canAskClosingAgain(error: unknown, gate: { aborted: boolean; final: boolean; asked: number; roundsRemaining: () => number },
): error is InterruptedModelStreamError {
  return gate.final && !gate.aborted && error instanceof InterruptedModelStreamError && brokeOff(error)
    && gate.asked < BROKEN_STREAM_LIMIT - 1 && gate.roundsRemaining() >= 1;
}

export function dropBrokenClosing(error: InterruptedModelStreamError, ctx: RunContext, round: RejectedRound, speaker: Speaker, ledger: RunLedger): void {
  guardFired(ctx.runId, "stream-recovery",
    { endpoint: speaker.endpoint.id, model: speaker.model, cause: error.causeKind, closing: true }, "info", error.causeKind);
  ledger.rounds++; ledger.promptTokens += error.result.promptTokens; ledger.completionTokens += error.result.completionTokens;
  const reason = STREAM_RECOVERY[error.causeKind].replaced;
  updateMessage(round.storedId, round.content, round.reasoning, "", "rejected", reason);
  ctx.emit({ type: "replace_reply", text: round.earlierProse, rejectedMessageId: round.storedId, reason });
}

/**
 * Any response cut off at the output limit is retried: a long reasoning, a long
 * answer (continued from where it stopped) or a cut-off tool call (never
 * executed; rebuilt in smaller steps). Until 2026-09-24 only the reasoning case
 * recovered, so a model writing a large file ended the whole run after one
 * request. Bounded: at most twice per progress episode. A second consecutive
 * truncated tool call receives one distinct, stricter small-action strategy;
 * no partial call is executed. So does a thought the app ended with thinking
 * switched off, after a response that went on thinking as well. Other
 * consecutive cutoffs do not repeat.
 */
const OUTPUT_RECOVERY_LIMIT = 2;
export const canRecoverOutput = (gate: { outputRecoveries: number; round: number; maxRounds: number; lastRecoveryRound?: number;
  lastOutputKind?: CutoffKind; currentKind?: CutoffKind; thinkingOff?: boolean }): boolean =>
  gate.outputRecoveries < OUTPUT_RECOVERY_LIMIT && gate.round + 1 < gate.maxRounds
  && (gate.lastRecoveryRound !== gate.round - 1 || (gate.outputRecoveries === 1 && gate.lastOutputKind === gate.currentKind
    && (gate.currentKind === "tool" || (gate.currentKind === "reasoning" && Boolean(gate.thinkingOff)))));

/**
 * thinkingLimit: the app ended the request when the thinking passed this many tokens (TurnResult.thinkingLimit).
 * thinkingOff: that request had thinking switched off (TurnResult.thinkingOff).
 * call: the model call whose response was cut off, which is how its request is found for a recorded moment.
 */
export type OutputCutoff = { kind: CutoffKind; tools: { name: string; argumentChars: number }[]; thinkingLimit?: number; thinkingOff?: boolean; call?: ModelCall };
export const outputCutoff = (content: string, cutOff: { name: string; argumentChars: number }[] = []): OutputCutoff =>
  ({ kind: cutOff.length ? "tool" : content.trim() ? "prose" : "reasoning", tools: cutOff });

/** speaker: whose round was cut off; a caller outside the loop that names none records under the default bot. */
export function recordOutputRecovery(cfg: TurnConfig, ctx: RunContext, storedId: string, counters: RecoveryCounters, budget: OutputBudget,
  cutoff: OutputCutoff = { kind: "reasoning", tools: [] }, round?: number, strict = false, speaker: { bot: BotIdentity } = { bot: DEFAULT_BOT }): void {
  counters.outputRecoveries += 1; budget.recoveringOutput = true;
  // With thinking switched off the run asks for no more of it, and the reason its closing gives names the setting's own limit.
  if (cutoff.thinkingLimit && !cutoff.thinkingOff) budget.thoughtLimit = cutoff.thinkingLimit;
  if (round !== undefined) counters.lastOutputRecoveryRound = round;
  const variant = cutoff.thinkingOff ? "thinking-off" : cutoff.thinkingLimit ? "thinking-limit" : cutoff.kind;
  guardFired(ctx.runId, "output-recovery", { kind: cutoff.kind, maxTokens: cfg.maxTokens, recovery: counters.outputRecoveries,
    ...(cutoff.thinkingLimit ? { thinkingLimit: cutoff.thinkingLimit } : {}) }, "info", variant);
  // The request the cut-off response answered is marked; the app's tick keeps it as a recorded moment
  // (lib/review/recordedMoments.ts). It is found by its call, so a response whose request is not held marks nothing.
  markGuardMoment(ctx.runId, { conversationId: ctx.conversationId, botId: speaker.bot.id, endpoint: cfg.endpoint.id, model: cfg.model,
    guard: "output-recovery", variant }, cutoff.call);
  const reasoningChange = reduceOutputReasoning(cfg);
  const limit = `${cfg.maxTokens.toLocaleString("en-US")}-token`;
  const names = [...new Set(cutoff.tools.map(tool => tool.name))].join(", "), chars = cutoff.tools.reduce((sum, tool) => sum + tool.argumentChars, 0);
  // The app's own thinking limit: nothing was cut off at the response limit, and the answer follows without thinking.
  const thought = cutoff.thinkingLimit && cutoff.thinkingOff
    ? `Thinking was switched off, and the model still thought past ${cutoff.thinkingLimit.toLocaleString("en-US")} tokens `
      + "without an answer or a tool call, so the request was ended there. "
      + `${strict ? "Trying one very small step" : "Asking for the next step again"}; nothing was executed and the response limit is unchanged.`
    : cutoff.thinkingLimit
    ? `The model thought past its ${cutoff.thinkingLimit.toLocaleString("en-US")}-token thinking limit, so the request was ended there. `
      + "Asking again without thinking; nothing was executed and the response limit is unchanged."
    : "";
  const detail = thought || cutoff.kind === "tool"
    ? thought || `The ${names} call was cut off at the ${limit} response limit after ${chars.toLocaleString("en-US")} characters and was not executed. ${strict ? "Trying one stricter, very small action" : "Retrying with a request to build it in smaller complete steps"}${reasoningChange}; the token limit is unchanged.`
    : cutoff.kind === "prose"
      ? `The answer was cut off at the ${limit} response limit. Retrying with a request to continue exactly where it stopped${reasoningChange}; the token limit is unchanged.`
      : `The model used its ${limit} response budget on reasoning. Retrying with a request for smaller concrete steps${reasoningChange}; the token limit is unchanged.`;
  const { id } = recordRunCall(ctx, speaker, "recover", "recover_output", storedId);
  const instruction = thought ? strict ? THINKING_OFF_STRICT_HINT : THINKING_LIMIT_HINT
    : strict ? OUTPUT_RECOVERY_STRICT_HINT : cutoff.kind === "prose" ? PROSE_CONTINUATION_HINT : OUTPUT_RECOVERY_HINT;
  // The result carries the instruction only. A cut thought is not in it: see THINKING_LIMIT_HINT.
  const result = { detail, instruction, noActionExecuted: true };
  addMessage(ctx.conversationId, "tool", JSON.stringify(result), { runId: ctx.runId, name: "recover_output", toolCallId: id, detail, state: "done" });
  // Started and finished, as recover_stream's step: the chat adds no step it first hears of as done (lib/client/chatView.ts),
  // so with only "done" the step was in Run details afterwards and never in the stream.
  const label = thought ? "Thinking limit reached" : "Recovering from response limit";
  ctx.emit({ type: "stage", id, label, detail, icon: "list", state: "active" });
  ctx.emit({ type: "stage", id, label, detail, icon: "list", state: "done" });
}
