import type { TurnResult } from "./provider";

export const RECOMMENDED_OUTPUT_TOKENS = 16384;

export const OUTPUT_RECOVERY_HINT = "The previous response hit its output token limit. No incomplete tool call was executed. Use brief reasoning and take the next concrete step now. For coding, create a small working file first, then extend it through separate complete edit_file calls and test it. Do not place a whole large application in one tool call or repeat a long design monologue. Preserve the user's requested scope and finish it incrementally. Inspect existing files before changing them; only actual tool results establish saved progress.";

export function outputLimitReason(tokens: number, cutOffTool = false): string {
  return `${cutOffTool ? "Tool arguments were cut off. No partial tool call was executed. " : ""}The model reached its per-response output token limit (${tokens.toLocaleString("en-US")} tokens, including reasoning and tool arguments). Increase Generation per response in Settings > Agent > Advanced settings, then continue the task.`;
}

/** Preserve usage and text, but never expose truncated actions for execution. */
export class OutputLimitError extends Error {
  readonly result: TurnResult;
  constructor(result: TurnResult, tokens: number) {
    super(outputLimitReason(tokens, true));
    this.name = "OutputLimitError";
    this.result = { ...result, toolCalls: [] };
  }
}
