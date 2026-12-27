/**
 * Context accounting for an agent loop: how many tokens a request takes, how much of the model's window the history
 * may use, and when the history should be compacted.
 *
 * Pure module. It has no imports and knows nothing about the database, settings, Electron or the run loop, so another
 * harness can copy it as is. The app adapter is lib/prompt/assembly.ts.
 *
 * Three parts:
 *
 * 1. Counting. Text is counted as the model reads it: the content of each message once, tool-call arguments once, plus
 *    a small per-message framing cost. The old estimate took bytes/3 of JSON.stringify(messages), which escaped tool
 *    results and arguments a second time (a quote became \", a newline \\n): HTML cost 23% more than it was.
 * 2. Calibration. Tokenizers differ, so the raw count is multiplied by a factor learned per model from the prompt size
 *    the provider reports back (an exponential moving average, clamped). Until the first report the factor starts at
 *    a measured default.
 * 3. Budget. The input the history may use is the window minus the tool catalog (only when the request sends tools),
 *    minus an output reserve that depends on who answers, minus a small margin. Compaction starts at TRIGGER of that
 *    input and packs/omits history down to TARGET.
 *
 * The numbers below come from the app's own logs (1,473 rounds, Nov 2026): providers counted a median 0.75 of the old
 * estimate (p10 0.69, p90 0.80); outputs were p50 121 and p90 1,039 tokens, and only 6 of 1,452 rounds at 32k were cut
 * off at their output limit.
 */

// ---------------------------------------------------------------------------------------------------------------------
// 1. Counting
// ---------------------------------------------------------------------------------------------------------------------

/** UTF-8 bytes per token of the raw count. A deliberate overestimate for prose; calibration corrects it per model. */
export const BYTES_PER_TOKEN = 3;
/** Role markers and separators a chat template wraps around each message (`<|im_start|>user\n ... <|im_end|>\n`). */
export const MESSAGE_OVERHEAD_TOKENS = 6;
/** An image whose header gives no size counts as this much, the most any single image is charged. */
export const MAX_IMAGE_TOKENS = 4096;
const MIN_IMAGE_TOKENS = 128;

export type TextPart = { type: "text"; text: string };
export type ImagePart = { type: "image_url"; image_url: { url: string } };
/** The parts of a chat message the model reads. Extra fields (ids, names) are ignored. */
export type CountableMessage = {
  role: string;
  content?: string | readonly (TextPart | ImagePart)[] | null;
  tool_calls?: readonly { function: { name: string; arguments: string } }[];
  /** Reasoning sent back to a template that renders it; counted when present. */
  reasoning_content?: string;
};

/** A request's raw size: text tokens before calibration, and image tokens, which calibration does not touch. */
export type RawCount = { text: number; images: number };

/** UTF-8 length without allocating. Uses Buffer when the runtime has it (Node), which is faster on large strings. */
export function utf8Bytes(text: string): number {
  const buffer = (globalThis as { Buffer?: { byteLength(text: string, encoding: "utf8"): number } }).Buffer;
  if (buffer) return buffer.byteLength(text, "utf8");
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) { bytes += 4; index++; }
    else bytes += 3;
  }
  return bytes;
}

/** Raw tokens of one text. */
export const textTokens = (text: string): number => Math.ceil(utf8Bytes(text) / BYTES_PER_TOKEN);

/** Raw size of a list of messages, counted as the model reads them. */
export function countMessages(messages: readonly CountableMessage[]): RawCount {
  let bytes = 0, images = 0;
  for (const message of messages) {
    if (typeof message.content === "string") bytes += utf8Bytes(message.content);
    else for (const part of message.content ?? []) {
      if (part.type === "text") bytes += utf8Bytes(part.text);
      else if (part.type === "image_url") images += imageTokens(part.image_url.url);
    }
    for (const call of message.tool_calls ?? []) bytes += utf8Bytes(call.function.name) + utf8Bytes(call.function.arguments);
    if (message.reasoning_content) bytes += utf8Bytes(message.reasoning_content);
  }
  return { text: Math.ceil(bytes / BYTES_PER_TOKEN) + messages.length * MESSAGE_OVERHEAD_TOKENS, images };
}

/** Raw tokens of a tool catalog. Templates render the schemas as JSON, so their JSON text is what the model reads. */
export const countTools = (tools: readonly unknown[]): number => tools.length ? textTokens(JSON.stringify(tools)) : 0;

/**
 * One image's tokens, from the size in its own header: about one per 750 pixels (Qwen-VL's 28-pixel patches and
 * Claude's published rate agree) plus some framing, never above MAX_IMAGE_TOKENS. A 1536-px WebP frame is about 1,800.
 * An image whose header says nothing usable is charged the maximum.
 */
export function imageTokens(url: string): number {
  const size = imageSize(url);
  return size ? Math.min(MAX_IMAGE_TOKENS, Math.max(MIN_IMAGE_TOKENS, Math.ceil(size.width * size.height / 750) + 64)) : MAX_IMAGE_TOKENS;
}

/** Width and height from the first bytes of a base64 PNG or WebP data URL; null for anything else. */
export function imageSize(url: string): { width: number; height: number } | null {
  const comma = url.indexOf(",");
  if (!url.startsWith("data:") || comma < 0 || !url.slice(0, comma).endsWith(";base64")) return null;
  const head = base64Head(url.slice(comma + 1, comma + 65));
  if (!head) return null;
  const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  const u32be = (at: number) => ((head[at] << 24) >>> 0) + (head[at + 1] << 16) + (head[at + 2] << 8) + head[at + 3];
  const u16le = (at: number) => head[at] + (head[at + 1] << 8);
  const u24le = (at: number) => head[at] + (head[at + 1] << 8) + (head[at + 2] << 16);
  let size: { width: number; height: number } | null = null;
  if (head.length >= 24 && u32be(0) === 0x89504e47 && ascii(12, 16) === "IHDR") size = { width: u32be(16), height: u32be(20) };
  else if (head.length >= 30 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") {
    const chunk = ascii(12, 16);
    if (chunk === "VP8X") size = { width: 1 + u24le(24), height: 1 + u24le(27) };
    else if (chunk === "VP8 " && head[23] === 0x9d && head[24] === 0x01 && head[25] === 0x2a) {
      size = { width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff };
    } else if (chunk === "VP8L" && head[20] === 0x2f) {
      const bits = (u16le(21) + (u16le(23) << 16)) >>> 0;
      size = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
  }
  return size && size.width > 0 && size.height > 0 && size.width <= 65535 && size.height <= 65535 ? size : null;
}

function base64Head(text: string): Uint8Array | null {
  try {
    const binary = atob(text.slice(0, text.length - (text.length % 4)));
    return Uint8Array.from(binary, char => char.charCodeAt(0));
  } catch { return null; }
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. Calibration
// ---------------------------------------------------------------------------------------------------------------------

export const CALIBRATION = {
  /**
   * Provider tokens per raw token before any report. Measured: providers counted 0.75 of the old estimate, and the
   * old estimate was 1/0.89 of this raw count (JSON framing and double escaping), so about 0.84.
   */
  initialRatio: 0.84,
  /** Planning uses the learned ratio times this, so a round at the p90 of the spread still fits. */
  headroom: 1.05,
  /** Weight of a new report in the moving average. The first report replaces the initial ratio outright. */
  weight: 0.3,
  /** The planning factor never leaves this range, whatever the reports say. */
  min: 0.5,
  max: 1.5,
  /**
   * A report outside this ratio is not a measurement of this prompt (a proxy's fixed usage, a count of only the
   * uncached part): ignored. Measured models fall between about 0.7 (GPT) and 1.3 (Claude).
   */
  plausible: [0.5, 2] as const,
  /** Requests smaller than this many raw text tokens say too little about the tokenizer to learn from. */
  minSampleTokens: 1000,
} as const;

export type CalibrationState = { ratio: number; samples: number };
/** Where learned ratios live. A Map works; the app may persist them instead. Keys are opaque (e.g. endpoint + model). */
export type CalibrationStore = {
  get(key: string): CalibrationState | undefined;
  set(key: string, state: CalibrationState): void;
};

/** Learns, per model, how the provider's prompt size relates to the raw count. */
export class TokenCalibration {
  readonly store: CalibrationStore;
  constructor(store: CalibrationStore = new Map<string, CalibrationState>()) { this.store = store; }

  /** The learned ratio, before headroom. */
  ratio(key: string): number { return this.store.get(key)?.ratio ?? CALIBRATION.initialRatio; }

  /** The factor raw text tokens are multiplied by when planning a request for this model. */
  factor(key: string): number {
    return Math.min(CALIBRATION.max, Math.max(CALIBRATION.min, this.ratio(key) * CALIBRATION.headroom));
  }

  /** Planned tokens of a raw count for this model. */
  estimate(key: string, raw: RawCount): number { return Math.ceil(raw.text * this.factor(key)) + raw.images; }

  /**
   * Learns from one sent request: `raw` is what was sent (messages and tools), `promptTokens` what the provider
   * reported for it. Image tokens are taken out first, since their estimate does not go through the text ratio.
   * Returns whether the report was used.
   */
  observe(key: string, raw: RawCount, promptTokens: number): boolean {
    if (!Number.isFinite(promptTokens) || raw.text < CALIBRATION.minSampleTokens) return false;
    const ratio = (promptTokens - raw.images) / raw.text;
    if (!(ratio >= CALIBRATION.plausible[0] && ratio <= CALIBRATION.plausible[1])) return false;
    const known = this.store.get(key);
    const next = known ? known.ratio + CALIBRATION.weight * (ratio - known.ratio) : ratio;
    this.store.set(key, { ratio: next, samples: (known?.samples ?? 0) + 1 });
    return true;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. Budget and compaction thresholds
// ---------------------------------------------------------------------------------------------------------------------

/** Who answers the request. The output reserve follows from it. */
export type ResponseRole = "coordinator" | "worker" | "consultant" | "closing";

/**
 * Output reserve per role at a window of FULL_RESERVE_WINDOW tokens or more. The reserve is what compaction keeps free
 * for the response; the response itself may use whatever the actual prompt leaves (up to the model's ceiling), so a
 * long write still gets room when the history is short, and output-limit recovery remains the safety net.
 *
 * - coordinator 4,096: plans, delegates and answers. Logged outputs: p90 about 1k.
 * - worker 6,144: a coding worker writes files through tool arguments, the longest outputs in a run.
 * - consultant 4,096: a read-only report.
 * - closing 3,072: a summary of recorded work, sent without tools.
 */
export const OUTPUT_RESERVE_TOKENS: Readonly<Record<ResponseRole, number>> = {
  coordinator: 4096,
  worker: 6144,
  consultant: 4096,
  closing: 3072,
};
/** Below this window the reserve shrinks in proportion: 16k gets half, so the history keeps a usable share. */
const FULL_RESERVE_WINDOW = 32768;
/** The smallest reserve worth planning for. */
const MIN_OUTPUT_RESERVE = 1024;
/** Kept free for estimate error and the app's own framing. */
export const CONTEXT_MARGIN_TOKENS = 512;

/** Compaction hysteresis, as shares of the input budget: start a step above `trigger`, take it down to `target`. */
export const COMPACTION = {
  trigger: 0.85, target: 0.55,
  /** Two budgets closer than this share are the same window: the catalog's planned tokens move with calibration. */
  sameBudget: 0.02,
} as const;

export type BudgetRequest = {
  /** The model's window in tokens. */
  contextLimit: number;
  /** Planned tokens of the tool catalog. */
  toolTokens: number;
  /** Whether this request sends the catalog. A closing answer sends none, so its catalog is not subtracted. */
  toolsSent: boolean;
  role: ResponseRole;
  /** The most the model may write in one response (the run's ceiling). The reserve never exceeds it. */
  maxOutputTokens: number;
  margin?: number;
};

export type ContextBudget = {
  contextLimit: number;
  /** Catalog tokens charged to this request: 0 when it sends no tools. */
  tools: number;
  /** Output reserve. */
  reserve: number;
  margin: number;
  /** Tokens the messages (head, history, tail) may use. */
  input: number;
};

/** The output reserve for a role and window. Never more than the ceiling, nor than a third of what tools leave. */
export function outputReserve(request: BudgetRequest): number {
  const margin = request.margin ?? CONTEXT_MARGIN_TOKENS;
  const tools = request.toolsSent ? request.toolTokens : 0;
  const scale = Math.min(1, request.contextLimit / FULL_RESERVE_WINDOW);
  const scaled = Math.max(MIN_OUTPUT_RESERVE, Math.floor(OUTPUT_RESERVE_TOKENS[request.role] * scale));
  const third = Math.floor((request.contextLimit - tools - margin) / 3);
  return Math.max(0, Math.min(scaled, request.maxOutputTokens, third));
}

/** The input budget of one request: window − catalog (when sent) − output reserve − margin. */
export function contextBudget(request: BudgetRequest): ContextBudget {
  const margin = request.margin ?? CONTEXT_MARGIN_TOKENS;
  const tools = request.toolsSent ? request.toolTokens : 0;
  const reserve = outputReserve(request);
  return { contextLimit: request.contextLimit, tools, reserve, margin, input: Math.max(0, request.contextLimit - tools - reserve - margin) };
}

/** What the window leaves for messages when the response must keep `reply` tokens: the physical limit, not the plan. */
export const inputRoom = (budget: ContextBudget, reply: number): number => budget.contextLimit - budget.tools - budget.margin - reply;

/** The previous compaction step, as far as the next decision needs it. */
export type CompactionRecord = { budget: number; afterTokens: number };

/**
 * Whether a request of `tokens` input should take a compaction step against `budget` (its input budget).
 *
 * Normally above COMPACTION.trigger. After a step that could not get down to its target (on a small window the head,
 * the tools and the newest exchange can take most of the budget), the next step waits until the budget itself is
 * full; otherwise nearly every request after it would compact again and rewrite the cached prefix each time.
 *
 * "The same budget" allows for drift: the budget subtracts the catalog's planned tokens, and those follow the token
 * calibration, which learns from every request. Compared exactly, the budget differed by a few tokens each round, the
 * wait never applied, and a 32k worker compacted on 16 of 17 requests, freeing under 3% each time (live run, 2026-11-10).
 */
export function shouldCompact(tokens: number, budget: number, previous?: CompactionRecord | null): boolean {
  const sameWindow = Boolean(previous && Math.abs(previous.budget - budget) <= COMPACTION.sameBudget * budget);
  const tight = sameWindow && previous!.afterTokens > COMPACTION.target * budget;
  return tokens > (tight ? budget : COMPACTION.trigger * budget);
}

/** If the last step left the window near full, reserve append space on the next overflow.
 * Only optional older sources yield. A coherent batch may still borrow unused output space
 * until it actually overflows the input budget. */
export function sourceRetentionCeiling(tokens: number, budget: number, previous: CompactionRecord | null, memoryReserve = 0): number {
  const trigger = Math.floor(COMPACTION.trigger * budget);
  // Include space for the rebuilt memory. Otherwise its arrival immediately consumes
  // the headroom just freed by eviction and the next step reprocesses the prefix.
  const ceiling = Math.max(compactionTarget(budget), trigger - memoryReserve);
  return tokens > budget && previous && Math.abs(previous.budget - budget) <= COMPACTION.sameBudget * budget
    && previous.afterTokens > ceiling ? ceiling : Infinity;
}

/** The token level a compaction step aims for. */
export const compactionTarget = (budget: number): number => Math.floor(COMPACTION.target * budget);
