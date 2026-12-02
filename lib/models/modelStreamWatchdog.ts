import { InterruptedModelStreamError } from "./interruptedStream";
import type { Message, StreamCallbacks, TurnResult } from "./provider";
import { hasHeaders } from "./turnTelemetry";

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

/** The slowest reading of a prompt that is still waited for, in characters a second: about 45 tokens a second. */
export const SLOWEST_PROMPT_READING = 150;
/** No request is waited for longer than this without any output, whatever its prompt. */
export const LONGEST_PROMPT_READING_MS = 30 * 60_000;

/**
 * How long a request the server has taken may stay silent while the model reads its prompt. A model reads the whole
 * prompt before it writes anything, and the limits above do not know how long the prompt is: a worker's prompt of
 * 39,500 tokens (135,000 characters, two web searches' results) on a model that read 45 tokens a second that evening
 * was cut off after exactly 300 s and sent again, to wait as long once more (2026-12-01 18:28, streamMs=300017). At
 * its usual 3,000 tokens a second the same prompt takes 13 s, so this is a floor for slow hardware and bad moments, not
 * an estimate. The run's own time limit and Stop still end the wait earlier.
 */
export function promptReadingMs(promptChars: number): number {
  return Math.min(LONGEST_PROMPT_READING_MS, Math.ceil(Math.max(0, promptChars) / SLOWEST_PROMPT_READING) * 1000);
}

/** The text of a request as the model has to read it: the messages' text, their tool calls and the tool catalog. Images are not text. */
export function promptChars(messages: Message[], tools?: unknown[]): number {
  let total = tools?.length ? JSON.stringify(tools).length : 0;
  for (const message of messages) {
    if (typeof message.content === "string") total += message.content.length;
    else for (const part of message.content ?? []) if (part.type === "text") total += part.text.length;
    for (const call of message.tool_calls ?? []) total += call.function.name.length + call.function.arguments.length;
    total += message.reasoning_content?.length ?? 0;
  }
  return total;
}

/** `readChars`: the size of the request's prompt (promptChars), which sets how long its reading is waited for. */
export function watchModelStream(options: StreamCallbacks, output: () => void, readChars = 0) {
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const partial: TurnResult = { content: "", reasoning: "", toolCalls: [], promptTokens: 0, completionTokens: 0,
    generatedChars: 0, finishReason: "", servedModel: "", telemetry: options.telemetry };
  const argumentsSeen = new Map<number, string>();
  const timeout = options.semanticIdleMs ?? MODEL_SEMANTIC_IDLE_MS;  let retryWaiting = false;
  let queueWaiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined, produced = false, reading = false;
  const arm = (work: () => void, ms: number) => { timer = setTimeout(work, ms); timer.unref?.(); };
  const abort = () => controller.abort(new DOMException("The model stopped producing output.", "TimeoutError"));
  const said = (value: boolean) => {
    if (reading === value) return;
    reading = value;
    try { options.onPromptReading?.(value); } catch { /* Optional presentation. */ }
  };
  const renew = () => {
    clearTimeout(timer);
    if (retryWaiting || queueWaiting) return;
    // Until the first output a model that is still loading gets the longer first-byte allowance (an explicit override keeps its value).
    const limit = produced || options.semanticIdleMs !== undefined ? timeout : Math.max(timeout, firstByteMs());
    arm(() => {
      // Silent so far, but the server answered with headers: it has taken the request and the model is reading the
      // prompt. That gets the time a prompt of this size needs at the slowest reading still waited for. A server that
      // sent no headers has not started, and one that has produced output and stopped is stuck: neither gets more.
      const taken = !produced && options.semanticIdleMs === undefined && Boolean(options.telemetry && hasHeaders(options.telemetry));
      const more = taken ? promptReadingMs(readChars) - limit : 0;
      if (more <= 0) return abort();
      said(true);
      arm(abort, more);
    }, limit);
  };
  const progress = () => { produced = true; said(false); renew(); output(); };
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
    dispose() { clearTimeout(timer); said(false); },
  };
}
