import type { TurnResult } from "./provider";

/** Normalize socket read failures to an incomplete stream. Parsing and provider
 * error events happen in the consumer and must not be swallowed here. */
export async function* readUntilDisconnected(payloads: AsyncGenerator<string>, signal?: AbortSignal,
  onDrop?: (error: unknown) => void): AsyncGenerator<string> {
  try { yield* payloads; } catch (error) { signal?.throwIfAborted(); onDrop?.(error); }
}

type StreamCause = "dropped" | "idle" | "tool_batch" | "source_batch" | "empty" | "text_call" | "discarded";

/** The provider returned no usable completion. No tool calls are executable. */
export class InterruptedModelStreamError extends Error {
  readonly result: TurnResult;
  readonly causeKind: StreamCause;
  constructor(result: TurnResult, causeKind: StreamCause = "dropped") {
    super(causeKind === "empty"
      ? "The model ended its response without an answer or a tool call."
      : causeKind === "text_call"
      ? "The model wrote a tool call as text instead of calling the tool. Nothing ran."
      : causeKind === "discarded"
      ? "The server returned the text of the model's response and none of what the model generated after it. Nothing ran."
      : causeKind === "source_batch"
      ? "The requested read batch leaves too little context for useful source results. No calls from that response were executed."
      : causeKind === "tool_batch"
      ? "The model requested more than 32 tool calls in one response. No calls from that response were executed."
      : causeKind === "idle"
      ? "The model connection stopped producing content, reasoning or tool arguments. Partial text was kept; no incomplete action was executed."
      : "The model stream ended before a completion marker. Partial text was kept; retry to continue.");
    this.name = "InterruptedModelStreamError";
    this.causeKind = causeKind;
    this.result = { ...result, toolCalls: [] };
  }
}
