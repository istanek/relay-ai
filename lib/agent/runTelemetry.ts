import { createHash } from "node:crypto";
import { log } from "../platform/log";
import { contextLimit, sendsSystemFirst, type Message, type ToolCall, type TurnConfig, type TurnResult } from "../models/provider";
import { harnessSettings } from "../storage/harnessSettings";
import { systemMessagesFirst } from "../models/messageOrder";
import { isWorker } from "../team/workerPolicy";
import { turnLogFields, type TurnTelemetry } from "../models/turnTelemetry";
import { reasoningFor, reasoningLabel, recordedLevelFor, rememberBuild, seenBuild } from "../models/reasoning";
import { echoScope } from "../prompt/reasoningEcho";
import type { PrepareShape } from "../prompt/assembly";
import type { RunSpeed, RunStats } from "../types";

/**
 * Where a run's time goes, per model request. Writes one `run.capacity` line
 * when the window is known (again after a handoff or a reported smaller
 * window), one `run.round` line per request, and the RunStats.speed aggregate.
 * Read-only: it never changes a request, an event or the loop's flow, and every
 * entry point swallows its own errors. Lines carry numbers and ids only; field
 * names avoid a singular "token", "key" or "secret", which lib/platform/log.ts scrubs.
 */
export type RoundKind = "tool" | "answer" | "closing" | "cutoff";
/** A request that did not complete a round. */
export type RoundOutcome = "interrupted" | "stream-recovery" | "context-retry" | "outage" | "stopped" | "error";
type Sample = { t: TurnTelemetry; kind?: RoundKind; outcome?: RoundOutcome; wireChars: number | null; sysChars: number | null; prefixChars: number | null };
export type SpeedLedger = {
  sources: string[]; contextSource: RunSpeed["contextSource"]; outputCeiling: number; maxTokensMin: number | null;
  samples: Sample[]; prepareMs: number; toolsMs: number; reviewMs: number;
  packedMax: number; forcedPacking: number; omittedMax: number; compactions: number;
  /** The previous request as serialized per message; another model or endpoint starts over. */
  wire?: { key: string; parts: string[] };
  build?: string;
  /** The run's own Reasoning level at its first capacity line, before any floor (lib/models/reasoning.ts). */
  reasoningLevel?: string;
  /** The previous request's tool catalog, hashed: a catalog that changes mid-run moves the prompt head. */
  catalog?: string;
};

export const newSpeedLedger = (): SpeedLedger => ({ sources: [], contextSource: "setting", outputCeiling: 0, maxTokensMin: null, samples: [],
  prepareMs: 0, toolsMs: 0, reviewMs: 0, packedMax: 0, forcedPacking: 0, omittedMax: 0, compactions: 0 });

// The build a server reported last in this process: a run's first capacity line is written before any reply.
// The build a server reported lives in one place (lib/models/reasoning.ts): it decides the shape of the next request as
// well as this log line, and two copies of it drifted apart the moment the engine was swapped under a restart.
// A request is logged once, even when a later failure reaches a second catch branch.
const recorded = new WeakSet<TurnTelemetry>();
const compact = (fields: Record<string, unknown>) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== undefined));
const whole = (value: number | null | undefined) => value === null || value === undefined ? null : Math.round(value);

export function addTime(speed: SpeedLedger | undefined, field: "toolsMs" | "reviewMs", started: number): void {
  if (speed) speed[field] += performance.now() - started;
}

/** coldStart: the run found the app's own local server started since the conversation's last run on it (lib/prompt/reasoningEcho.ts). */
export type CapacityFacts = { outputSetting: number; outputCeiling: number; outputReserve?: number; modelMaxOutput?: number; discoveryMs?: number; reported?: boolean; coldStart?: boolean };
/** ctxSource names the bound that won: the Agent setting, a connection cap, the server's report, or a context rejection. */
export function logCapacity(speed: SpeedLedger | undefined, runId: string | undefined, cfg: TurnConfig, facts: CapacityFacts): void {
  if (!speed) return;
  try {
    const setting = harnessSettings().contextTokens, connection = contextLimit(cfg.endpoint), ctx = cfg.contextTokens ?? connection;
    const ctxSource = facts.reported ? "reported" : ctx < connection ? "server" : connection < setting ? "connection" : "setting";
    speed.contextSource = ctxSource; speed.outputCeiling = facts.outputCeiling;
    // Diagnostics and the Local models card group a model's runs by the level they started with, so Low and High (or
    // Auto and On) are not one median.
    speed.reasoningLevel ??= cfg.ollamaContext && !cfg.supportsThinking ? "default" : recordedLevelFor(cfg);
    log("info", "run.capacity", compact({ runId, endpoint: cfg.endpoint.id, model: cfg.model, setting, cap: connection < setting ? connection : null, ctx, ctxSource,
      outputSetting: facts.outputSetting, outputCeiling: facts.outputCeiling, outputReserve: facts.outputReserve, modelMaxOutput: facts.modelMaxOutput, thinking: cfg.enableThinking,
      effort: cfg.ollamaContext && !cfg.supportsThinking ? "default" : reasoningLabel(reasoningFor(cfg).wire), reasoningSource: cfg.reasoningSource,
      numCtx: cfg.ollamaContext, discoveryMs: whole(facts.discoveryMs), build: seenBuild(cfg.endpoint.baseUrl) ?? undefined, worker: isWorker() || null,
      // Whether the local template renders past reasoning ("run", "all"), and which turns the run sends back with theirs
      // (lib/prompt/reasoningEcho.ts), so the run.round cache figures can be compared with it on and off.
      pastReasoning: cfg.pastReasoning, echo: cfg.pastReasoning ? echoScope(cfg) ?? "none" : undefined, coldStart: facts.coldStart ? 1 : undefined }));
  } catch { /* Telemetry never affects the run. */ }
}

const MAX_WIRE_CHARS = 4 * 1024 * 1024;
const imageless = (key: string, value: unknown) => key === "image_url" ? { url: "[image]" } : value;
function commonPrefix(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  let index = 0;
  while (index + 4096 <= length && a.slice(index, index + 4096) === b.slice(index, index + 4096)) index += 4096;
  while (index < length && a.charCodeAt(index) === b.charCodeAt(index)) index += 1;
  return index;
}
export type WireShape = { wireChars: number; sysChars: number; prefixChars: number | null; parts: string[] };
/**
 * The request in the order the server sees it, images as placeholders, and how
 * much of its start repeats the previous request: a client-side proxy for the
 * prefix a server cache can reuse. null above 4 MB, where it is not worth the time.
 */
export function wireShape(messages: Message[], systemFirst: boolean, previous?: string[]): WireShape | null {
  const wire = systemFirst ? systemMessagesFirst(messages) : messages;
  const parts: string[] = [];
  let wireChars = 0;
  for (const message of wire) {
    const part = Array.isArray(message.content) ? JSON.stringify(message, imageless) : JSON.stringify(message);
    wireChars += part.length;
    if (wireChars > MAX_WIRE_CHARS) return null;
    parts.push(part);
  }
  let prefixChars: number | null = null;
  if (previous) {
    prefixChars = 0;
    for (let index = 0; index < parts.length && index < previous.length; index += 1) {
      if (parts[index] === previous[index]) { prefixChars += parts[index].length; continue; }
      prefixChars += commonPrefix(parts[index], previous[index]);
      break;
    }
  }
  return { wireChars, sysChars: wire[0]?.role === "system" ? parts[0].length : 0, prefixChars, parts };
}

export type RoundFacts = {
  runId?: string; round: number; kind?: RoundKind; outcome?: RoundOutcome; cfg: TurnConfig;
  prepared: { messages: Message[]; estimatedTokens: number; shape?: PrepareShape }; prepareMs: number; tools: number;
  telemetry: TurnTelemetry; content: string; reasoning: string; turn?: TurnResult; cutOff?: { argumentChars: number }[];
  /** The names of the tools offered with this request, in order. */
  catalog?: string[];
};

/**
 * A round's calls by name, repeats folded ("read_file*3,edit_file"). The owner debugs from this log, and a run whose
 * rounds 7-11 were near-identical (2026-10-20) could not say which tool repeated. Names only, never arguments.
 */
function callNames(calls: ToolCall[]): string | null {
  const parts: string[] = [];
  let last = "", count = 0;
  const flush = () => { if (count) parts.push(count > 1 ? `${last}*${count}` : last); };
  for (const call of calls) {
    const name = call.function.name.replace(/[^\w.-]/g, "?").slice(0, 40);
    if (name === last) { count += 1; continue; }
    flush(); last = name; count = 1;
  }
  flush();
  return parts.length ? parts.join(",").slice(0, 160) : null;
}
/** Eight hex characters: enough to tell catalogs apart in a log, which is all it is for. */
const catalogHash = (names: string[]) => createHash("sha256").update(names.join("\n")).digest("hex").slice(0, 8);
/** Adds one request to the ledger and writes its `run.round` line (about 450-600 bytes). */
export function recordRound(speed: SpeedLedger | undefined, facts: RoundFacts): void {
  if (!speed || recorded.has(facts.telemetry)) return;
  recorded.add(facts.telemetry);
  try {
    const { cfg, prepared, telemetry: t } = facts, shape = prepared.shape;
    let wire: WireShape | null = null;
    // A request that never reached the server is no cache baseline for the next one.
    if (t.attempts > 0) {
      const key = `${cfg.endpoint.id}\n${cfg.model}`;
      wire = wireShape(prepared.messages, sendsSystemFirst(cfg), speed.wire?.key === key ? speed.wire.parts : undefined);
      speed.wire = wire ? { key, parts: wire.parts } : undefined;
    }
    // Only a completed round names its protocol: one that failed before its first chunk keeps the generic source it was
    // sent with. b10360 names its build in every chunk, so even a round cut short is llama.cpp's; a server that does not
    // is known as llama.cpp only from its final timings.
    if (t.source && facts.kind && !speed.sources.includes(t.source)) speed.sources.push(t.source);
    speed.samples.push({ t, kind: facts.kind, outcome: facts.outcome, wireChars: wire?.wireChars ?? null, sysChars: wire?.sysChars ?? null, prefixChars: wire?.prefixChars ?? null });
    speed.prepareMs += facts.prepareMs;
    // Closing-only responses do not measure room available to action turns.
    if (facts.kind !== "closing") speed.maxTokensMin = Math.min(speed.maxTokensMin ?? Infinity, cfg.maxTokens);
    if (shape) {
      speed.packedMax = Math.max(speed.packedMax, shape.packed); speed.omittedMax = Math.max(speed.omittedMax, shape.omittedUnits);
      if (shape.forced) speed.forcedPacking += 1;
      if (shape.compacted) speed.compactions += 1;
    }
    const build = t.build && t.build !== speed.build ? t.build : undefined;
    if (t.build) { speed.build = t.build; rememberBuild(cfg.endpoint.baseUrl, t.build); }
    const { src, ...timing } = turnLogFields(t);
    const argChars = (facts.turn?.toolCalls ?? []).reduce((sum, call) => sum + call.function.arguments.length, 0) + (facts.cutOff ?? []).reduce((sum, call) => sum + call.argumentChars, 0);
    // Which catalog went with the request, and whether it differs from the previous request's: in 16 of 44 multi-round
    // runs the tool count moved mid-run (lib/tools/tools.ts availableTools), and each move rewrites the prompt head.
    const catalog = facts.catalog ? catalogHash(facts.catalog) : undefined;
    const catalogChanged = catalog !== undefined && speed.catalog !== undefined && catalog !== speed.catalog ? 1 : null;
    if (catalog !== undefined) speed.catalog = catalog;
    log("info", "run.round", fitLine(compact({ runId: facts.runId, round: facts.round, kind: facts.kind, outcome: facts.outcome, model: cfg.model.slice(0, 64), src,
      ctx: cfg.contextTokens, maxTokens: cfg.maxTokens, estTokens: prepared.estimatedTokens, tools: facts.tools, prepareMs: whole(facts.prepareMs),
      omitted: shape?.omittedUnits || null, packed: shape?.packed || null, forced: shape?.forced || null, compacted: shape?.compacted || null, memory: shape && shape.memory !== "none" ? shape.memory : null,
      wireChars: wire?.wireChars, sysChars: wire?.sysChars, prefixChars: wire?.prefixChars, ...timing,
      thinkChars: facts.reasoning.length || null, textChars: facts.content.length || null, argChars: argChars || null,
      finish: facts.turn?.finishReason || null, calls: facts.turn?.toolCalls.length || null, build, catalog, catalogChanged, names: callNames(facts.turn?.toolCalls ?? []) })));
  } catch { /* Telemetry never affects the run. */ }
}

// ts, level, event and pid take about 80 of a line's 650 bytes. A typical line fits
// whole; with rare extras (retries, drafts, compaction) the least useful fields give way.
const ROUND_FIELD_BYTES = 560;
// The catalog hash goes first (catalogChanged keeps its signal); the call names last, because they are what a loop
// is debugged from.
const SHED = ["catalog", "headersMs", "calls", "tools", "build", "draftTokens", "draftAccepted", "estTokens", "forced", "memory", "omitted", "packed", "compacted", "loadMs", "cacheWriteTokens", "catalogChanged", "names"];
function fitLine(fields: Record<string, unknown>) {
  for (const key of SHED) {
    if (Buffer.byteLength(JSON.stringify(fields)) <= ROUND_FIELD_BYTES) break;
    delete fields[key];
  }
  return fields;
}

const known = (values: (number | null)[]) => values.filter((value): value is number => value !== null);
const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
const median = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : null;
const rate = (units: number, ms: number) => ms > 0 ? Number((units / ms * 1000).toFixed(1)) : null;
const percent = (part: number, of: number) => of > 0 ? Math.round(100 * part / of) : null;

/** The run aggregate stored in RunStats.speed (under 1 KB of JSON). */
export function speedStats(speed: SpeedLedger): RunSpeed {
  const sent = speed.samples.filter(sample => sample.t.attempts > 0), all = speed.samples;
  const cache = sent.filter(sample => sample.t.cachedTokens !== null && sample.t.promptTokens !== null);
  const prefixed = sent.filter(sample => sample.prefixChars !== null && sample.wireChars !== null);
  const prefill = sent.filter(sample => sample.t.prefillTokens !== null && sample.t.prefillMs !== null);
  // Server-measured decode where the provider reports it; otherwise the app's clock from the first delta,
  // only over outputs long enough for the rate to mean something.
  const serverDecode = sent.filter(sample => sample.t.outputTokens !== null && sample.t.decodeMs !== null);
  const clientDecode = sent.filter(sample => (sample.t.outputTokens ?? 0) >= 16 && sample.t.streamMs !== null && sample.t.ttftMs !== null && sample.t.streamMs - sample.t.ttftMs >= 200);
  const decodeSource = serverDecode.length ? "server" : clientDecode.length ? "client" : null;
  const decodeTps = decodeSource === "server" ? rate(total(serverDecode.map(sample => sample.t.outputTokens!)), total(serverDecode.map(sample => sample.t.decodeMs!)))
    : decodeSource === "client" ? rate(total(clientDecode.map(sample => sample.t.outputTokens!)), total(clientDecode.map(sample => sample.t.streamMs! - sample.t.ttftMs!))) : null;
  const ttft = known(sent.map(sample => sample.t.ttftMs)), prompts = known(sent.map(sample => sample.t.promptTokens));
  const prefillTokens = known(sent.map(sample => sample.t.prefillTokens)), prefillMs = known(sent.map(sample => sample.t.prefillMs));
  const reasoning = known(sent.map(sample => sample.t.reasoningTokens)), budgets = known(sent.map(sample => sample.t.reasoningBudget));
  return {
    ...(speed.reasoningLevel ? { reasoningLevel: speed.reasoningLevel } : {}), reasoningBudget: budgets.length ? Math.max(...budgets) : null,
    reasoningPerRequest: median(reasoning), reasoningMax: reasoning.length ? Math.max(...reasoning) : null,
    source: speed.sources.join(" -> ") || (all.at(-1)?.t.source ?? ""), contextSource: speed.contextSource, outputCeiling: speed.outputCeiling, maxTokensMin: speed.maxTokensMin, measured: sent.length,
    promptTokensMax: prompts.length ? Math.max(...prompts) : null,
    cachedTokens: cache.length ? total(cache.map(sample => sample.t.cachedTokens!)) : null,
    cacheHitPct: cache.length ? percent(total(cache.map(sample => sample.t.cachedTokens!)), total(cache.map(sample => sample.t.promptTokens!))) : null,
    prefixPct: prefixed.length ? percent(total(prefixed.map(sample => sample.prefixChars!)), total(prefixed.map(sample => sample.wireChars!))) : null,
    frontChanges: prefixed.filter(sample => sample.sysChars !== null && sample.prefixChars! < sample.sysChars).length,
    prefillTokens: prefillTokens.length ? total(prefillTokens) : null, prefillMs: prefillMs.length ? Math.round(total(prefillMs)) : null,
    prefillTps: prefill.length ? rate(total(prefill.map(sample => sample.t.prefillTokens!)), total(prefill.map(sample => sample.t.prefillMs!))) : null,
    decodeTps, decodeSource, reasoningTokens: reasoning.length ? total(reasoning) : null,
    ttftMs: median(ttft), ttftMaxMs: ttft.length ? Math.max(...ttft) : null, firstContentMs: median(known(sent.map(sample => sample.t.firstContentMs))),
    prepareMs: Math.round(speed.prepareMs), waitMs: total(known(all.map(sample => sample.t.waitMs))),
    queueMs: total(all.map(sample => sample.t.queueMs ?? 0)), queueRequests: total(all.map(sample => sample.t.queueRequests ?? 0)),
    modelMs: total(known(all.map(sample => sample.t.waitMs))) + total(known(all.map(sample => sample.t.streamMs))),
    toolsMs: Math.round(speed.toolsMs), reviewMs: Math.round(speed.reviewMs),
    retries: total(all.map(sample => Math.max(0, sample.t.attempts - 1))) + all.filter(sample => sample.outcome === "context-retry" || sample.outcome === "stream-recovery" || sample.outcome === "outage").length,
    cutoffs: all.filter(sample => sample.kind === "cutoff").length,
    packedMax: speed.packedMax, forcedPacking: speed.forcedPacking, omittedMax: speed.omittedMax, compactions: speed.compactions,
  };
}

/** The flat subset `run.finished` carries; stats from older runs simply lack it. */
export function runFinishedFields(stats: Partial<RunStats> | null): Record<string, unknown> {
  if (!stats || typeof stats !== "object") return {};
  const speed = stats.speed && typeof stats.speed === "object" ? stats.speed : undefined;
  return compact({ contextLimit: stats.contextLimit, ...(speed ? { ctxSource: speed.contextSource, outputCeiling: speed.outputCeiling, cacheHitPct: speed.cacheHitPct,
    prefixPct: speed.prefixPct, frontChanges: speed.frontChanges, prefillMs: speed.prefillMs, ttftMs: speed.ttftMs, decodeTps: speed.decodeTps,
    modelMs: speed.modelMs, toolsMs: speed.toolsMs, prepareMs: speed.prepareMs, reviewMs: speed.reviewMs, packed: speed.packedMax, omitted: speed.omittedMax,
    compactions: speed.compactions, retries: speed.retries, cutoffs: speed.cutoffs } : {}) });
}
