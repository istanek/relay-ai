/**
 * Speed facts of one model request, filled in place by the provider adapters.
 * The caller owns the record, so the timings of an aborted, interrupted or
 * rejected request survive the throw. Pure and defensive: provider payloads are
 * untrusted, only finite numbers >= 0 are kept, values are assigned (never
 * summed, because some gateways repeat cumulative usage) and nothing throws.
 * Numbers only, plus the llama.cpp build id; never text.
 */
export type TurnSource = "llama.cpp" | "ollama" | "ollama-v1" | "openai" | "anthropic";
export type TurnTelemetry = {
  source: TurnSource | null;
  /** HTTP attempts, including transport retries and compatibility fallbacks. */
  attempts: number;
  /** Admission wait across attempts; absent for older records/remote servers. */
  queueMs?: number;
  queueRequests?: number;
  /** Turn start -> dispatch of the attempt that answered. */
  waitMs: number | null;
  /** Dispatch -> response headers. */
  headersMs: number | null;
  /** Dispatch -> first generated delta of any kind, thinking included. */
  ttftMs: number | null;
  /** Dispatch -> first answer text or tool-call fragment. */
  firstContentMs: number | null;
  /** Dispatch -> end of the stream, also on abort or throw. */
  streamMs: number | null;
  promptTokens: number | null;
  cachedTokens: number | null;
  cacheWriteTokens: number | null;
  prefillTokens: number | null;
  prefillMs: number | null;
  outputTokens: number | null;
  /** Thinking tokens: the provider's count; on llama.cpp the budget when it cut the thought (exact: the server cut it at
   * that many tokens), else the streamed thinking deltas, about one per token (a delta can carry more, so roughly). */
  reasoningTokens: number | null;
  /** The thinking budget the answering attempt sent (llama.cpp reasoning_budget_tokens); null when none. */
  reasoningBudget: number | null;
  decodeMs: number | null;
  loadMs: number | null;
  draftTokens: number | null;
  draftAccepted: number | null;
  build: string | null;
};
/** thoughts: thinking deltas of the attempt that answered; llama-server streams about one per token. closing: the message
 * it ends a thought with when the budget cuts it; tail: the end of the thinking, which shows whether it did. */
type Marks = { now: () => number; created: number; dispatch?: number; headers?: number; thinking?: number; content?: number; thoughts: number;
  closing?: string; tail: string; ended: boolean };
// Raw clock readings stay out of the record, so it serializes to derived numbers only.
const marks = new WeakMap<TurnTelemetry, Marks>();
type Payload = Record<string, unknown>;

const num = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const payload = (value: unknown): Payload | null => value && typeof value === "object" && !Array.isArray(value) ? value as Payload : null;
const ms = (ns: unknown) => { const value = num(ns); return value === null ? null : Math.round(value / 1e6); };
type NumberField = { [K in keyof TurnTelemetry]-?: TurnTelemetry[K] extends number | null ? K : never }[keyof TurnTelemetry];
/** A field the chunk does not carry keeps the value an earlier chunk reported. */
function put(t: TurnTelemetry, field: NumberField, value: unknown) {
  const known = num(value);
  if (known !== null) t[field] = known;
}

export function newTurnTelemetry(now: () => number = () => performance.now()): TurnTelemetry {
  const t: TurnTelemetry = { source: null, attempts: 0, waitMs: null, headersMs: null, ttftMs: null, firstContentMs: null, streamMs: null,
    promptTokens: null, cachedTokens: null, cacheWriteTokens: null, prefillTokens: null, prefillMs: null, outputTokens: null, reasoningTokens: null, reasoningBudget: null,
    decodeMs: null, loadMs: null, draftTokens: null, draftAccepted: null, build: null };
  marks.set(t, { now, created: now(), thoughts: 0, tail: "", ended: false });
  return t;
}

export function markDispatch(t: TurnTelemetry): void {
  const mark = marks.get(t);
  t.attempts += 1;
  // The first deltas are those of the attempt that answers: one asked again after it began to think starts anew.
  if (mark && !mark.ended) { mark.dispatch = mark.now(); mark.headers = mark.thinking = mark.content = undefined; mark.thoughts = 0; mark.tail = ""; }
}
/** The thinking budget an attempt sends and the message that closes a thought it cuts, set before it is dispatched; a
 * retry without them clears them. */
export function markBudget(t: TurnTelemetry, budget: unknown, closing?: unknown): void {
  t.reasoningBudget = num(budget);
  const mark = marks.get(t);
  if (mark) mark.closing = t.reasoningBudget !== null && typeof closing === "string" && closing ? closing : undefined;
}
export function markHeaders(t: TurnTelemetry): void {
  const mark = marks.get(t);
  if (mark?.dispatch !== undefined && !mark.ended) mark.headers = mark.now();
}
/** Whether the attempt under way has its response headers: the server has taken the request (lib/models/modelStreamWatchdog.ts). */
export const hasHeaders = (t: TurnTelemetry): boolean => marks.get(t)?.headers !== undefined;
/** Only the first delta of each kind is timed; later calls cost one comparison. Thinking deltas are counted, and while a
 * budget can cut the thought, the end of its text is kept to recognise the closing message. */
export function markToken(t: TurnTelemetry, kind: "reasoning" | "content" | "tool", text?: string): void {
  const mark = marks.get(t);
  if (!mark || mark.ended || mark.dispatch === undefined) return;
  if (kind === "reasoning") {
    mark.thinking ??= mark.now(); mark.thoughts += 1;
    if (mark.closing && text) mark.tail = (mark.tail + text).slice(-mark.closing.length);
  }
  else mark.content ??= mark.now();
}
/** Idempotent: the first call fixes the timings. */
export function markEnd(t: TurnTelemetry): void {
  const mark = marks.get(t);
  if (!mark || mark.ended) return;
  mark.ended = true;
  if (mark.dispatch === undefined) return;
  // llama.cpp reports no thinking count. A thought that ends with the closing message was cut by the budget at exactly
  // that many tokens (b10360: /tokenize of every cut thought), and the message is the server's, so it counts as its
  // budget. Otherwise the deltas: about one per token (6,331 deltas for 6,331 tokens by /tokenize), but a delta can carry
  // more (a thought cut at 1,024 tokens came in 1,015). Elsewhere a delta often carries several tokens, so only the
  // provider's count is kept. A request that did not think (Off, a closing answer) stays unreported, so medians describe
  // the requests that thought.
  const own = mark.closing && t.reasoningBudget !== null && mark.tail.endsWith(mark.closing) ? t.reasoningBudget : mark.thoughts;
  if (t.reasoningTokens === null && t.source === "llama.cpp" && own > 0) t.reasoningTokens = own;
  const since = (at?: number) => at === undefined ? null : Math.max(0, Math.round(at - mark.dispatch!));
  const first = Math.min(mark.thinking ?? Infinity, mark.content ?? Infinity);
  t.waitMs = Math.max(0, Math.round(mark.dispatch - mark.created));
  t.headersMs = since(mark.headers);
  t.ttftMs = since(Number.isFinite(first) ? first : undefined);
  t.firstContentMs = since(mark.content);
  t.streamMs = since(mark.now());
}

/** OpenAI-compatible usage (llama.cpp, Ollama /v1, hosted gateways). */
export function readOpenAiUsage(t: TurnTelemetry, usage: unknown): void {
  const data = payload(usage);
  if (!data) return;
  put(t, "promptTokens", data.prompt_tokens);
  put(t, "outputTokens", data.completion_tokens);
  put(t, "cachedTokens", payload(data.prompt_tokens_details)?.cached_tokens);
  put(t, "reasoningTokens", payload(data.completion_tokens_details)?.reasoning_tokens);
}

/** llama.cpp `timings`: prompt_n counts only newly processed tokens; usage.prompt_tokens is the whole prompt. */
export function readLlamaTimings(t: TurnTelemetry, timings: unknown): void {
  const data = payload(timings);
  if (!data) return;
  t.source = "llama.cpp";
  put(t, "prefillTokens", data.prompt_n);
  put(t, "prefillMs", data.prompt_ms);
  put(t, "decodeMs", data.predicted_ms);
  put(t, "draftTokens", data.draft_n);
  put(t, "draftAccepted", data.draft_n_accepted);
  if (t.outputTokens === null) put(t, "outputTokens", data.predicted_n);
  const cached = num(data.cache_n), processed = num(data.prompt_n);
  if (cached !== null) t.cachedTokens = cached;
  // Older builds report no cache_n; the whole prompt minus the processed part is what was reused.
  else if (t.cachedTokens === null && t.promptTokens !== null && processed !== null) t.cachedTokens = Math.max(0, t.promptTokens - processed);
}

/** llama.cpp's system_fingerprint names its build ("b10360-48d22e295"); kept as a short id. b10360 sends it in every
 * chunk, so it names the server before the final timings do: a stream cut short still counts its thinking (markEnd). */
export function readBuild(t: TurnTelemetry, fingerprint: unknown): void {
  if (typeof fingerprint !== "string") return;
  const build = fingerprint.replace(/[^\w.+-]/g, "").slice(0, 40);
  if (build) t.build = build;
  if (/^b\d+-\w+$/.test(build)) t.source = "llama.cpp";
}

/** Native Ollama done frame; durations are nanoseconds, prompt_eval_duration covers only uncached tokens. */
export function readOllamaDone(t: TurnTelemetry, frame: unknown): void {
  const data = payload(frame);
  if (!data) return;
  put(t, "promptTokens", data.prompt_eval_count);
  put(t, "outputTokens", data.eval_count);
  put(t, "prefillMs", ms(data.prompt_eval_duration));
  put(t, "decodeMs", ms(data.eval_duration));
  put(t, "loadMs", ms(data.load_duration));
  // Older Ollama has no cached count; then the processed share is unknown rather than guessed.
  const cached = num(data.prompt_eval_cached_count);
  if (cached !== null) {
    t.cachedTokens = cached;
    if (t.promptTokens !== null) t.prefillTokens = Math.max(0, t.promptTokens - cached);
  }
}

/** Anthropic reports the uncached input, cache reads and cache writes separately; the prompt is their sum. */
export function readAnthropicUsage(t: TurnTelemetry, usage: unknown): void {
  const data = payload(usage);
  if (!data) return;
  const input = num(data.input_tokens), read = num(data.cache_read_input_tokens), write = num(data.cache_creation_input_tokens);
  if (input !== null) t.promptTokens = input + (read ?? 0) + (write ?? 0);
  if (read !== null) t.cachedTokens = read;
  if (write !== null) t.cacheWriteTokens = write;
  put(t, "outputTokens", data.output_tokens);
}

/** Compact log fields: integers, no nulls, no defaults (one attempt, no wait). */
export function turnLogFields(t: TurnTelemetry): Record<string, number | string> {
  const fields: Record<string, number | string> = {};
  if (t.source) fields.src = t.source;
  if (t.attempts !== 1) fields.attempts = t.attempts;
  if (t.queueMs) fields.queueMs = Math.round(t.queueMs);
  if (t.queueRequests) fields.queueRequests = t.queueRequests;
  for (const key of ["waitMs", "headersMs", "ttftMs", "firstContentMs", "streamMs", "promptTokens", "cachedTokens", "cacheWriteTokens", "prefillTokens", "prefillMs",
    "outputTokens", "reasoningTokens", "reasoningBudget", "decodeMs", "loadMs", "draftTokens", "draftAccepted"] as const) {
    const value = t[key];
    if (value === null || (key === "waitMs" && value === 0)) continue;
    fields[key] = Math.round(value);
  }
  return fields;
}
