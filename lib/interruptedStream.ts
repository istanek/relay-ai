import type { TurnResult } from "./provider";

/** The provider ended before committing a completion. No tool calls are executable. */
export class InterruptedModelStreamError extends Error {
  readonly result: TurnResult;
  constructor(result: TurnResult) {
    super("The model stream ended before a completion marker. Partial text was kept; retry to continue.");
    this.name = "InterruptedModelStreamError";
    this.result = result;
  }
}
