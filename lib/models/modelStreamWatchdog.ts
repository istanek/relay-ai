import { InterruptedModelStreamError } from "./interruptedStream";
import type { StreamCallbacks, TurnResult } from "./provider";

/** A task may run for hours; a single connection may not wait forever on
 * keepalives. Only generated content, reasoning or changed arguments renew it.
 * This controls the transport, not the task's duration or request allowance. */
export const MODEL_SEMANTIC_IDLE_MS = 5 * 60_000;

export function watchModelStream(options: StreamCallbacks, output: () => void) {
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const partial: TurnResult = { content: "", reasoning: "", toolCalls: [], promptTokens: 0, completionTokens: 0,
    generatedChars: 0, finishReason: "", servedModel: "", telemetry: options.telemetry };
  const argumentsSeen = new Map<number, string>();
  const timeout = options.semanticIdleMs ?? MODEL_SEMANTIC_IDLE_MS;
  let retryWaiting = false;
  let queueWaiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const renew = () => {
    clearTimeout(timer);
    if (retryWaiting || queueWaiting) return;
    timer = setTimeout(() => controller.abort(new DOMException("The model stopped producing output.", "TimeoutError")), timeout);
    timer.unref?.();
  };
  const progress = () => { renew(); output(); };
  renew();
  const callbacks: StreamCallbacks = { ...options, signal,
    onQueueWait: waiting => { queueWaiting = waiting; renew(); options.onQueueWait?.(waiting); },
    onRetryWait: retry => {
      retryWaiting = retry !== null;
      renew();
      options.onRetryWait?.(retry);
    },
    onDelta: text => { if (text) { partial.content += text; partial.generatedChars += text.length; progress(); } options.onDelta(text); },
    onThinking: text => { if (text) { partial.reasoning += text; partial.generatedChars += text.length; progress(); } options.onThinking(text); },
    onToolArguments: (index, name, raw, force) => {
      const value = JSON.stringify([name, raw]);
      if ((name || raw) && argumentsSeen.get(index) !== value) { argumentsSeen.set(index, value); progress(); }
      options.onToolArguments?.(index, name, raw, force);
    },
  };
  return { callbacks,
    check(error: unknown): never {
      // Stop or the configured deadline always wins over transport recovery.
      options.signal?.throwIfAborted();
      if (controller.signal.aborted) throw new InterruptedModelStreamError(partial, "idle");
      throw error;
    },
    dispose() { clearTimeout(timer); },
  };
}
