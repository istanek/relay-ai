import { InterruptedModelStreamError } from "./interruptedStream";
import type { StreamCallbacks, TurnResult } from "./provider";

/** A task may run for hours; a single connection may not wait forever on
 * keepalives. Only generated content, reasoning or changed arguments renew it.
 * This controls the transport, not the task's duration or request allowance. */
export const MODEL_SEMANTIC_IDLE_MS = 5 * 60_000;

/**
 * How long a request may wait for its first output. A llama.cpp router (NVIDIA PAIR) puts a model to sleep after five
 * idle minutes, and the next request waits 45 to 80 s for it to load before the first byte. LLM_FIRST_BYTE_SECONDS sets it
 * (default 180, at least 30); the idle limit above still applies when it is longer.
 */
export function firstByteMs(env: NodeJS.ProcessEnv = process.env): number {
  const seconds = Number(env.LLM_FIRST_BYTE_SECONDS);
  return Math.max(30, Number.isFinite(seconds) && seconds > 0 ? seconds : 180) * 1000;
}

export function watchModelStream(options: StreamCallbacks, output: () => void) {
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const partial: TurnResult = { content: "", reasoning: "", toolCalls: [], promptTokens: 0, completionTokens: 0,
    generatedChars: 0, finishReason: "", servedModel: "", telemetry: options.telemetry };
  const argumentsSeen = new Map<number, string>();
  const timeout = options.semanticIdleMs ?? MODEL_SEMANTIC_IDLE_MS;  let retryWaiting = false;
  let queueWaiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined, produced = false;
  const renew = () => {
    clearTimeout(timer);
    if (retryWaiting || queueWaiting) return;
    // Until the first output a model that is still loading gets the longer first-byte allowance (an explicit override keeps its value).
    const limit = produced || options.semanticIdleMs !== undefined ? timeout : Math.max(timeout, firstByteMs());
    timer = setTimeout(() => controller.abort(new DOMException("The model stopped producing output.", "TimeoutError")), limit);
    timer.unref?.();
  };
  const progress = () => { produced = true; renew(); output(); };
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
