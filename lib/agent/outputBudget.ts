import type { TurnConfig, TurnResult } from "../models/provider";
import { hostedProtocol, isOllamaEndpoint } from "../models/providerProtocol";
import { reasoningFamily } from "../models/reasoning";

export const RECOMMENDED_OUTPUT_TOKENS = 16384;
/** The time one run may work unless the user sets another: two hours, the most the field takes. The task's request
 * allowance ends a run that turns in circles long before; the time is for one that hangs. It was fifteen minutes until
 * 2026-12-25, which cut ordinary work on a local model in the middle. */
export const RECOMMENDED_RUN_SECONDS = 7200;

/** Leave room for the tool catalog, system instructions and useful input.
 * prepareMessages separately accounts for the actual prompt and compacts history. */
export function effectiveOutputTokens(requested: number, context: number, modelMaximum = requested): number {
  const inputReserve = 12288;
  return Math.min(requested, modelMaximum, Math.max(128, Math.min(Math.floor(context / 2), context - inputReserve)));
}

/** A limit as the prompt states it: the run's ceiling while a request gets all of it, otherwise the request's limit
 * rounded down to 1 KiB, so small per-request swings do not add notes and it never overstates max_tokens. */
export function statedOutputTokens(ceiling: number, requestLimit: number): number {
  if (requestLimit >= ceiling) return ceiling;
  return requestLimit < 1024 ? requestLimit : requestLimit - requestLimit % 1024;
}

/** A conservative planning target, not a tokenizer or a restriction on file size. */
export const argumentCharGuide = (tokens: number) => Math.max(80, Math.min(6000, Math.floor(tokens * 0.75 / 100) * 100));

/** More room than the model was told is worth a note only from this gain on; less room is always told. */
const limitRaiseStep = (ceiling: number) => Math.max(1024, Math.floor(ceiling / 8));

/**
 * The response limit a round must state, when the prompt head states the run's ceiling and notes state smaller limits
 * (lib/prompt/runContext.ts). told: the limit the model reads last (undefined: the head's ceiling; Infinity: unknown, so it is
 * stated). room: what the context leaves for this request's response once the note is in the prompt, at least 128;
 * max_tokens is min(ceiling, room). Returns null when the told limit still fits and more room is not worth a note,
 * undefined for "the full budget again", otherwise room rounded down to 1 KiB. The model is never told more than
 * max_tokens.
 */
export function limitToTell(told: number | undefined, ceiling: number, room: number): number | undefined | null {
  const next = room >= ceiling ? undefined : statedOutputTokens(ceiling, Math.max(1, room));
  const current = told ?? ceiling, offered = next ?? ceiling;
  // A limit below 1 KiB is not rounded, so it rises at the first 1 KiB level (or when the room doubles, or to the whole
  // budget): kept small, it pushes a small model toward tiny edits and more rounds. From 1 KiB up it rises by a step.
  const raise = current < 1024 ? offered >= Math.min(1024, 2 * current) || next === undefined : offered >= current + limitRaiseStep(ceiling);
  if (current <= Math.min(ceiling, room) && !raise) return null;
  return next === told ? null : next;
}

export function outputBudgetInstruction(tokens: number): string {
  const argumentChars = argumentCharGuide(tokens);
  return `Response budget: ${tokens.toLocaleString("en-US")} tokens total for reasoning, prose and tools. Keep reasoning brief. Aim for about ${argumentChars.toLocaleString("en-US")} characters of serialized JSON arguments per mutation (a conservative guide, not a file-size limit). If file edits are permitted, create a small working file first. For large file-producing tasks, read, derive and save each small batch's results and processed/next IDs in task files before reading more. Do not read everything first: compaction cannot retain all derived work. Resume saved outputs; recall only missing inputs. Inspect before edits. Use one complete edit_file per response with its returned hash and unique anchors; never repeat the whole growing file. For a requested single HTML file, add CSS and JavaScript incrementally in that file. Preserve every requirement: partial output is unfinished. Verify the final result. Stay within your role and authorized scope.`;
}

/** Run-local recovery only; never changes the user's saved generation settings or a Reasoning choice (connection or model). */
export function reduceOutputReasoning(cfg: TurnConfig): string {
  if (cfg.endpoint.type === "anthropic") return "";
  // A cap, not a level: Off stays Off, and an explicit High for this connection or model drops to low for the rest of the run.
  cfg.reasoningEffort = "low";
  const family = reasoningFamily(cfg.endpoint, cfg.model);
  if (isOllamaEndpoint(cfg.endpoint) || family === "xai" || family === "openai") return " and lower reasoning effort";
  if (cfg.endpoint.type === "openai" && !hostedProtocol(cfg.endpoint)) {
    // llama.cpp consumes enable_thinking through its chat template. Existing
    // compatibility fallback omits this option if a server explicitly rejects it.
    cfg.enableThinking = false;
    return " and thinking disabled where the server supports it";
  }
  return "";
}

export const OUTPUT_RECOVERY_HINT = "The previous response hit its output token limit. No incomplete tool call was executed. Take the next step allowed by your role with brief reasoning: coding coordinators delegate implementation; read-only workers return findings. If file edits are permitted, create a small working file first, then extend it through separate complete edit_file calls and test it with available tools. Make the next file piece at most 2,000 characters and issue only one complete mutation at a time; do not include the remainder yet. Inspect existing files before changing them. Keep mutations within the response-budget guidance; do not send a whole large application in one call. Preserve the requested scope; only actual tool results establish saved progress.";

/** After the app ended a request whose thinking passed its limit (enforcedThinkingLimit, lib/models/reasoning.ts). The
 * cut thought stays on the turn the limit ended and is not sent back. For a day it was, in this result (thinkingSoFar):
 * the thought ends mid-step and thinking is off, so the model called recover_output again for the rest. That is the
 * app's record, not an offered tool, and the server dropped the call without a word: the reply came back with no text
 * and no call, the one retry got the same, and the run closed for attention (GLM-5.3-Flash-EXL3 on TensorFold,
 * 2026-12-06: 14 of 21 replies after a cut, 4 of 4 runs; without the thought 0 of 34 and 4 of 4 runs completed). A
 * sentence saying that nothing more can be fetched, a note after the result and the thought as the turn's own reasoning
 * each still failed on some thoughts. */
export const THINKING_LIMIT_HINT = "Your thinking passed its limit and the request was ended before you answered or called a tool. Nothing ran. "
  + "Take the next step now without thinking it through again: one tool call your role allows, or the answer.";
/** A different, last automatic strategy after two responses in a row that only thought, the second with thinking switched
 * off on a server that thinks all the same (OFF_THINKING_LIMIT, lib/models/reasoning.ts). It asks for an action whose
 * result settles something, because the model is not going to stop deliberating by being told to once more. */
export const THINKING_OFF_STRICT_HINT = "Two responses in a row were spent on thinking; neither answered nor called a tool, and nothing ran. "
  + "Do not work the task out in your head. Begin your next response with one small, complete action your role allows whose result settles "
  + "one open question: read one file, run one short command, or write a first small piece and try it. Decide the next step from its result. "
  + "If no tool is needed, give the answer you have now and say what is uncertain about it.";
/** A different, last automatic strategy for a second consecutive truncated tool call. */
export const OUTPUT_RECOVERY_STRICT_HINT = "Two tool calls were cut off; neither ran. Do not repeat a large call or send multiple calls together. Your next response must contain one complete, very small action allowed by your role, with at most 500 characters of arguments. For a permitted file write, create only a short skeleton or a first small piece, then add further small pieces in later complete calls; inspect existing files first. Do not attempt the entire output now. Coordinators delegate implementation and read-only workers do not write. Preserve the task and report only actions that actually completed.";

export function outputLimitReason(tokens: number, cutOffTool = false): string {
  return `${cutOffTool ? "Tool arguments were cut off. No partial tool call was executed. " : ""}The model reached its per-response output token limit (${tokens.toLocaleString("en-US")} tokens, including reasoning and tool arguments). Continue the task with smaller complete steps and brief reasoning. If needed, you can raise Generation per response in Settings > Agent > Advanced settings.`;
}

/** Preserve usage and text, but never expose truncated actions for execution. */
export class OutputLimitError extends Error {
  readonly result: TurnResult;
  /** The calls that were cut off: their names and how much of their arguments arrived, for the recovery message. Never executed. */
  readonly cutOff: { name: string; argumentChars: number }[];
  constructor(result: TurnResult, tokens: number, calls: TurnResult["toolCalls"] = result.toolCalls) {
    super(outputLimitReason(tokens, true));
    this.name = "OutputLimitError";
    this.cutOff = calls.map(call => ({ name: call.function.name || "tool", argumentChars: call.function.arguments.length }));
    this.result = { ...result, toolCalls: [] };
  }
}

/** After an answer was cut off mid-text: the partial answer stays in the history; the model continues it instead of starting over. */
export const PROSE_CONTINUATION_HINT = "Your previous answer was cut off at the output token limit; its text is above. Continue exactly where it stopped, without repeating what you already wrote. If much remains, deliver it in parts. Only when your role permits file edits may you save long content through small complete edits; otherwise return the text.";
