import type { Endpoint, TurnConfig } from "./provider";
import { hostedProtocol, isOllamaEndpoint } from "./providerProtocol";
import { EFFORT_RANK, type TemplateReasoning } from "./templateReasoning";

/** The per-connection "Reasoning" setting, saved as LLM_<ID>_REASONING; blank means Auto. */
export const REASONING_CHOICES = ["auto", "off", "low", "medium", "high", "max"] as const;
export type ReasoningChoice = typeof REASONING_CHOICES[number];
export const isReasoningChoice = (value: unknown): value is ReasoningChoice => REASONING_CHOICES.includes(value as ReasoningChoice);
/**
 * A model's own choice from the model menu (ui.preferences), which wins over its connection's. "on" is thinking at the
 * model's own depth whatever the connection or LLM_ENABLE_THINKING says: llama.cpp chat templates switch thinking with
 * enable_thinking, and a level means something else per template (Qwen3.8: low, medium, xhigh) or nothing, so the app's
 * llama-server offers On and Off, unless it caps thinking per request: then Low and Medium are thinking budgets and it
 * offers Off, Low, Medium and High (lib/models/reasoningMenu.ts).
 */
export type ModelReasoningChoice = ReasoningChoice | "on";
export const isModelReasoningChoice = (value: unknown): value is ModelReasoningChoice => value === "on" || isReasoningChoice(value);
/** Whose choice a run uses: the model's own, its connection's (which may be Auto), or a level the app laid over the
 * user's choice by itself from the experience book (lib/models/modelReasoning.ts). */
export type ReasoningSource = "model" | "connection" | "experience";
/** A cap for one run or request: "low" for output recovery and closing answers, "off" for titles, summaries and lessons. */
export type ReasoningFloor = "low" | "off";
/** Ollama's /api/show `thinking`: the levels a model accepts (false: it can stop thinking) and its default. */
export type ThinkingLevels = { values: (string | boolean)[]; default?: string | boolean };
export type ReasoningFamily = "ollama" | "ollama-native" | "xai" | "openai" | "hosted" | "llama" | "anthropic";
/** What goes on the wire: nothing, `reasoning_effort`, native Ollama `think`, llama.cpp template fields (with a thinking
 * budget in tokens where the server caps thinking per request), or Anthropic's fixed "disabled". */
export type ReasoningWire =
  | { kind: "default" }
  | { kind: "effort"; value: string }
  | { kind: "think"; value: string | boolean }
  | { kind: "template"; enable: boolean; effort?: string; budget?: number }
  | { kind: "disabled" };

/**
 * The thinking budgets Low and Medium send to a llama.cpp server that caps thinking per request: llama-server ends the
 * thinking after that many tokens and the model answers. High sends none. Measured with scripts/probe-reasoning-budget.mjs
 * on Laguna-XS-2.1 (docs/reports/THINKING-BUDGET-MEASUREMENTS-2026-10-01.md): unbounded it thought 3,798-6,331 tokens and answered after 62-100 s; 4,096
 * capped only the longest of those, so Medium is 2,048 (answer after 30 s) and Low 1,024 (14 s), all answers right.
 */
export const THINKING_BUDGET = { low: 1024, medium: 2048 } as const;
/** What llama-server appends to the thinking when the budget runs out, before it ends it. Without one the thought stops
 * mid-sentence and the answer ran on. On the same cut thoughts of Laguna-XS-2.1 in rounds with a tool it was right as
 * often as the first one, "act on what I have" (14 of 20), with a somewhat shorter reply before the call (median 629
 * against 781 tokens). Neither makes Laguna act at once: it still writes out a solution first, as without a cap
 * (docs/reports/THINKING-BUDGET-MEASUREMENTS-2026-10-01.md). */
export const THINKING_BUDGET_MESSAGE = "\n\nThinking budget reached. My reply is now only the tool call or the final answer, without showing any more work.\n";
/** The first llama-server build known to take `reasoning_budget_tokens` per request (probed on b10360; older builds
 * ignore the field, so they keep On and Off). */
export const THINKING_BUDGET_BUILD = 10360;
/** Whether a llama-server caps thinking per request, from its /props build_info ("b10360-48d22e295"). */
export function capsThinking(buildInfo: unknown): boolean {
  const build = typeof buildInfo === "string" ? /^b(\d+)\b/.exec(buildInfo.trim())?.[1] : undefined;
  return build !== undefined && Number(build) >= THINKING_BUDGET_BUILD;
}
type Level = "off" | "low" | "medium" | "high" | "max";
const RANK: Record<Level, number> = { off: 0, low: 1, medium: 2, high: 3, max: 4 };
const ranked = (value: unknown): value is Level => typeof value === "string" && Object.hasOwn(RANK, value);

export function parseThinking(value: unknown): ThinkingLevels | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { values, default: preset } = value as { values?: unknown; default?: unknown };
  if (!Array.isArray(values) || !values.length || values.length > 16 || !values.every(item => typeof item === "boolean" || (typeof item === "string" && item.length <= 32))) return undefined;
  return { values, ...(typeof preset === "string" || typeof preset === "boolean" ? { default: preset } : {}) };
}

export function reasoningFamily(endpoint: Pick<Endpoint, "type" | "baseUrl">, model: string, native = false): ReasoningFamily {
  if (endpoint.type === "anthropic") return "anthropic";
  if (isOllamaEndpoint(endpoint)) return native ? "ollama-native" : "ollama";
  const hosted = hostedProtocol(endpoint);
  // Gateways serve grok and GPT under their own model paths, e.g. xai/xai/grok-4.6.
  if (hosted === "xai" || /(^|\/)grok-4\.[5-9]/i.test(model)) return "xai";
  if (/(^|\/)(gpt-[56]|o\d)/i.test(model)) return "openai";
  return hosted ? "hosted" : "llama";
}

/** The listed value nearest to a level; ties go to the lower (faster) one. true means "on at the model's default". */
function listedLevel(level: Level, values: (string | boolean)[]): string | boolean {
  const options = values.flatMap((value): { value: string | boolean; rank: number }[] => value === false ? [{ value, rank: 0 }] : ranked(value) && value !== "off" ? [{ value, rank: RANK[value] }] : []);
  if (level === "off") return values.includes(false) ? false : options.length ? options.reduce((a, b) => b.rank < a.rank ? b : a).value : true;
  if (!options.some(option => option.rank > 0)) return values.includes(true) ? true : options[0]?.value ?? true;
  const target = RANK[level];
  return options.reduce((a, b) => Math.abs(b.rank - target) < Math.abs(a.rank - target) || (Math.abs(b.rank - target) === Math.abs(a.rank - target) && b.rank < a.rank) ? b : a).value;
}

/** template: what the llama.cpp server's chat template does with thinking (lib/models/templateReasoning.ts), when it was read.
 * budget: Low and Medium send this server a thinking budget (TurnConfig.thinkingBudget): the build its /props named now or
 * last caps thinking per request (knownBudget), or it is the app's own llama-server while that is unknown. */
export type ReasoningRequest = { choice?: ModelReasoningChoice; legacyEnable: boolean; floor?: ReasoningFloor; family: ReasoningFamily; model: string; thinking?: ThinkingLevels;
  template?: TemplateReasoning; budget?: boolean };
/** Low, Medium and High are thinking budgets on this model: a llama.cpp server that caps thinking, and a template that thinks. */
export const budgetLevels = (request: Pick<ReasoningRequest, "family" | "budget" | "template">): boolean =>
  request.family === "llama" && Boolean(request.budget) && request.template?.thinks !== false;
export type ResolvedReasoning = { level: Level | "default"; wire: ReasoningWire; note?: string };

/** The choice that applies: Auto under LLM_ENABLE_THINKING=false is Off. */
export const effectiveChoice = (request: Pick<ReasoningRequest, "choice" | "legacyEnable">): ModelReasoningChoice =>
  request.choice && request.choice !== "auto" ? request.choice : request.legacyEnable ? "auto" : "off";

/** The effort a llama.cpp template gets for a level: one it names, the nearest (ties lower), or the level itself when it
 * names none. Qwen3.8 names low, medium and xhigh and fails on anything else. */
function templateEffort(level: Exclude<Level, "off">, template?: TemplateReasoning): string | undefined {
  const named = template?.effort?.values.filter(value => EFFORT_RANK[value] > 0) ?? [];
  if (!named.length) return template?.effort?.values.length ? undefined : level === "max" ? "high" : level;
  return named.reduce((a, b) => Math.abs(EFFORT_RANK[b] - RANK[level]) < Math.abs(EFFORT_RANK[a] - RANK[level]) ? b : a);
}

/**
 * Auto keeps each model's own depth, except that an Ollama model whose default is
 * "max" runs at "high": glm and kimi otherwise spend whole responses thinking.
 * On llama.cpp, Auto keeps the chat template's own default: a template that thinks
 * only when asked (Laguna) gets enable_thinking false, since llama-server would
 * otherwise switch it on. Off never sends "none" or false to a model that cannot
 * stop thinking; it gets its lowest level. Without metadata, Auto sends exactly
 * what it sent before this setting existed. On is the model's own depth, never
 * switched off by the legacy flag, and thinks on a template that does not by
 * default. A floor only lowers: Off stays Off.
 */
export function resolveReasoning(request: ReasoningRequest): ResolvedReasoning {
  const { family, model, thinking, template } = request;
  if (family === "anthropic") return { level: "off", wire: { kind: "disabled" } };
  const choice = effectiveChoice(request);
  // A hosted API with no known reasoning parameter only gets a level the user picked.
  if (family === "hosted" && (choice === "auto" || choice === "off")) return { level: "default", wire: { kind: "default" } };
  const ollama = family === "ollama" || family === "ollama-native";
  let level: Level | "default" = choice === "auto" ? ollama && thinking?.default === "max" ? "high" : "default" : choice === "on" ? "default" : choice;
  if (request.floor) {
    // llama.cpp templates only know on and off; recovery has always switched thinking off there.
    if (request.floor === "off" || family === "llama" || level === "off" || (level === "default" && thinking?.default === false)) level = "off";
    else if (level === "default" || RANK[level] > RANK.low) level = "low";
  }
  const gptOss = /gpt-oss/i.test(model);
  const effort = (value: string): ReasoningWire => ({ kind: "effort", value });
  if (family === "ollama" || family === "ollama-native") {
    const send = (value: string | boolean): ReasoningWire => family === "ollama-native" ? { kind: "think", value } : value === true ? { kind: "default" } : effort(value === false ? "none" : value);
    if (level === "default") return { level, wire: family === "ollama-native" ? { kind: "think", value: gptOss ? "medium" : true } : { kind: "default" } };
    if (!thinking) return { level, wire: level === "off" ? send(gptOss ? "low" : false) : send(level) };
    const listed = listedLevel(level, thinking.values);
    const note = listed === level || (listed === false && level === "off") ? undefined : `${level} -> ${String(listed)} on ${model}`;
    return { level, wire: send(listed), ...(note ? { note } : {}) };
  }
  if (level === "default") return { level, wire: family === "llama" ? { kind: "template", enable: choice === "on" || template?.switch !== "off" } : { kind: "default" } };
  if (family === "xai") return { level, wire: effort(level === "off" ? "low" : level === "max" ? /grok-4\.[6-9]/i.test(model) ? "xhigh" : "high" : level) };
  if (family === "openai") return { level, wire: effort(level === "off" ? "none" : level === "max" ? "xhigh" : level) };
  if (family === "hosted") return { level, wire: level === "off" ? { kind: "default" } : effort(level === "max" ? "high" : level) };
  // A template without a switch that reads an effort (gpt-oss) cannot stop thinking: Off is its lowest effort. Not "none",
  // which llama-server takes for enable_thinking false and never passes on, leaving such a template at its default.
  if (level === "off") return { level, wire: template && !template.switch && template.effort
    ? { kind: "template", enable: false, effort: template.effort.values.find(value => EFFORT_RANK[value] > 0) ?? "low" } : { kind: "template", enable: false } };
  // With a thinking budget the levels are real on any template that thinks: Low and Medium cap the thinking, High is the
  // model's own depth without a cap. An effort goes only to a template that reads one: Low and Medium as without a budget,
  // High only where the template names "high" (or takes any value), so Qwen3.8 keeps its default xhigh.
  if (budgetLevels(request) && level !== "max") {
    const effort = template && !template.effort ? undefined : level !== "high" ? templateEffort(level, template)
      : !template || !template.effort?.values.length || template.effort.values.includes("high") ? "high" : undefined;
    const budget = level === "high" ? undefined : THINKING_BUDGET[level];
    return { level, wire: { kind: "template", enable: true, ...(effort ? { effort } : {}), ...(budget ? { budget } : {}) } };
  }
  const named = templateEffort(level, template), note = template?.effort?.values.length && named !== level ? `${level} -> ${named ?? "default"} on ${model}` : undefined;
  return { level, wire: { kind: "template", enable: true, ...(named ? { effort: named } : {}) }, ...(note ? { note } : {}) };
}

// The levels each model last reported, so titles and summaries outside a run can use its lowest one, and the chat template
// each llama.cpp model last served, which they and the model menu resolve against too. On globalThis, so the model menu's
// route sees what a run's discovery read.
const seen = globalThis as typeof globalThis & { sparkThinkingSeen?: Map<string, ThinkingLevels>; sparkTemplateSeen?: Map<string, TemplateReasoning>;
  sparkBuildSeen?: Map<string, string | null> };
const thinkingSeen = seen.sparkThinkingSeen ??= new Map<string, ThinkingLevels>();
export function rememberThinking(endpoint: Endpoint, model: string, thinking: ThinkingLevels | undefined): void {
  if (thinking) thinkingSeen.set(`${endpoint.baseUrl}|${model}`, thinking); else thinkingSeen.delete(`${endpoint.baseUrl}|${model}`);
}
export const knownThinking = (endpoint: Endpoint, model: string): ThinkingLevels | undefined => thinkingSeen.get(`${endpoint.baseUrl}|${model}`);
const templateSeen = seen.sparkTemplateSeen ??= new Map<string, TemplateReasoning>();
export function rememberTemplate(endpoint: Pick<Endpoint, "baseUrl">, model: string, template: TemplateReasoning | undefined): void {
  if (template) templateSeen.set(`${endpoint.baseUrl}|${model}`, template); else templateSeen.delete(`${endpoint.baseUrl}|${model}`);
}
export const knownTemplate = (endpoint: Pick<Endpoint, "baseUrl">, model: string): TemplateReasoning | undefined => templateSeen.get(`${endpoint.baseUrl}|${model}`);
// The build each llama-server's /props last named (null: none), by address; whether it caps thinking follows from it. A
// probe without an answer in time uses the last one known instead of running Low and Medium without a cap
// (lib/models/modelContext.ts), and loading a model reads it again for the app's own server (lib/models/localModels.ts).
const buildSeen = seen.sparkBuildSeen ??= new Map<string, string | null>();
/** A server by the address its /props is read from: no "/v1" or trailing slash, localhost as 127.0.0.1. */
function serverKey(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    return `${url.origin}${url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")}`;
  } catch { return baseUrl; }
}
/** What a server's /props said for certain: its build_info, or none (a build without it, or a server without /props). */
export function rememberBuild(baseUrl: string, buildInfo: unknown): void {
  buildSeen.set(serverKey(baseUrl), typeof buildInfo === "string" && buildInfo.trim() ? buildInfo.trim().slice(0, 64) : null);
}
/**
 * Forget what a server said about itself, because it may not be the same program any more.
 *
 * The build is remembered per endpoint URL, and the local server keeps its URL across a restart - so after the
 * engine was swapped for a newer one, the app went on believing the old build. That is not only a wrong line in
 * the log: knownBudget() decides from it whether the server takes a per-request thinking budget, so a stale answer
 * sends the wrong request shape until something happens to refresh it.
 */
export function forgetBuild(baseUrl: string): void {
  buildSeen.delete(serverKey(baseUrl));
}
/** The build a server last named in /props ("b10360-48d22e295"), null if it named none, undefined before it answered. */
export function seenBuild(baseUrl: string): string | null | undefined {
  return buildSeen.get(serverKey(baseUrl));
}
/** Whether a llama-server caps thinking per request, from the build it last named; undefined before it ever answered. */
export function knownBudget(baseUrl: string): boolean | undefined {
  const key = serverKey(baseUrl);
  return buildSeen.has(key) ? capsThinking(buildSeen.get(key)) : undefined;
}

// Ollama's /api/show for these models (2026-09-24), for when it gave no answer in time: glm-5.3-flash then ran a
// whole run at its default "max". Metadata the server reports always wins.
const MAX_BY_DEFAULT: Record<string, ThinkingLevels> = {
  "glm-5.3-flash": { values: ["low", "high", "max"], default: "max" },
  "glm-5.3": { values: ["low", "high", "max"], default: "max" },
  "kimi-k3": { values: [false, "low", "high", "max"], default: "max" },
};
/** Built-in levels of a few Ollama models that think at "max" by default; a tag such as ":cloud" is ignored. */
export const fallbackThinking = (model: string): ThinkingLevels | undefined => MAX_BY_DEFAULT[model.toLowerCase().replace(/:[^/]*$/, "")];

/** The run's Reasoning choice (the model's own, else its connection's: lib/models/modelReasoning.ts), capped by the run's floor,
 * for the model's listed levels. A config no run resolved (titles, summaries, lessons) uses the connection's choice. */
export function reasoningFor(cfg: TurnConfig): ResolvedReasoning {
  return resolveReasoning(reasoningRequest(cfg));
}
function reasoningRequest(cfg: TurnConfig): ReasoningRequest {
  const family = reasoningFamily(cfg.endpoint, cfg.model, Boolean(cfg.ollamaContext));
  const thinking = cfg.thinking ?? knownThinking(cfg.endpoint, cfg.model) ?? (family === "ollama" || family === "ollama-native" ? fallbackThinking(cfg.model) : undefined);
  const choice = cfg.reasoningSource ? cfg.reasoningChoice : cfg.endpoint.reasoning;
  const template = family === "llama" ? cfg.template ?? knownTemplate(cfg.endpoint, cfg.model) : undefined;
  return { choice, legacyEnable: cfg.enableThinking, floor: cfg.reasoningEffort, family, model: cfg.model, thinking, template, budget: cfg.thinkingBudget };
}

/** Characters of streamed thinking counted as one token by the limit below. A server reports its token count only when
 * the response ends, and its stream need not carry one token a piece (TensorFold sent about nine characters a piece), so
 * the limit counts characters. Thinking in prose ran close to four characters a token, so a thought within its budget is
 * not cut; thinking dense with names, lists and symbols ran near 2.7, and so runs up to about half over before it ends
 * (GLM-5.3-Flash-EXL3, 2026-12-06). The limit is there for the thought that runs many times over. */
export const THINKING_CHARS_PER_TOKEN = 4;
/**
 * The thinking limit the app enforces itself, in tokens: Low and Medium on a llama.cpp-style connection whose server
 * takes no thinking budget, which is every OpenAI-compatible server but a llama-server that caps thinking per request.
 * Such a server thinks until the response limit: an owner deciding whom to give five small tasks thought 16,384 tokens,
 * 386 s, before the app could ask again (GLM-5.3-Flash-EXL3, 2026-12-05). With a limit the request is ended when the
 * streamed thinking passes it with nothing said or called yet, and the run asks again without thinking, through the
 * recovery of a response cut off at its limit (streamCompatible in provider.ts; recordOutputRecovery in
 * lib/agent/runLoopTurn.ts). The cut thought is not sent back: THINKING_LIMIT_HINT in lib/agent/outputBudget.ts says
 * why. The limit bounds time, not difficulty: on a puzzle that model could not finish thinking about in 240 s, Low
 * answered in about a minute, and wrongly.
 * None under a floor, where thinking is switched off (OFF_THINKING_LIMIT is for a server that thinks all the same), and
 * none for Auto, On, High or Max: those think as before.
 */
export function enforcedThinkingLimit(request: ReasoningRequest): number | undefined {
  if (request.family !== "llama" || request.floor || budgetLevels(request) || request.template?.thinks === false) return undefined;
  const choice = effectiveChoice(request);
  return choice === "low" || choice === "medium" ? THINKING_BUDGET[choice] : undefined;
}
export const thinkingLimitFor = (cfg: TurnConfig): number | undefined => enforcedThinkingLimit(reasoningRequest(cfg));

/**
 * The limit, in tokens, on a thought that goes on although the request switched thinking off. A server that honours the
 * switch never gets here: thinking past it is the proof that this one does not, so nothing has to be known of the server
 * before. GLM-5.3-Flash behind vLLM ignored the switch, and the lowest effort beside it shortened its thinking without
 * bounding it: two recovered requests thought 16,379 and 16,381 tokens, to the response limit, and ended their runs
 * (Terminal-Bench, 2026-12-23, docs/reports). Medium's limit: a model that was asked for no thought gets no more than one
 * that was asked for a moderate one. The caller says whether it has another step to take (StreamCallbacks.mayEndThought).
 */
export const OFF_THINKING_LIMIT = THINKING_BUDGET.medium;
/** Whether a request goes out with thinking switched off on a connection that has a switch. Not for a template without one
 * that reads an effort (gpt-oss): Off is its lowest effort, and its thinking is what was asked for. */
export function thinkingSwitchedOff(cfg: TurnConfig): boolean {
  const { wire } = reasoningFor(cfg);
  return wire.kind === "template" && !wire.enable && !wire.effort;
}

/**
 * The level a run is recorded at (RunSpeed.reasoningLevel), which Diagnostics > Speed and the Local models card group its
 * speed by: the resolved level before any floor, with On apart from Auto. Both are the model's own depth ("default"), but
 * on a template that thinks only when asked (Laguna) Auto does not think and On does.
 */
export function recordedLevel(request: ReasoningRequest): string {
  const { level } = resolveReasoning({ ...request, floor: undefined });
  return level === "default" && effectiveChoice(request) === "on" ? "on" : level;
}
/** recordedLevel for a run's config. */
export const recordedLevelFor = (cfg: TurnConfig): string => recordedLevel(reasoningRequest(cfg));

/** A server that rejected reasoning_effort for this model gets the same request without it. */
/**
 * Off for a template that fails when thinking is switched off and no effort is named. Inkling 2's template then looks up
 * an empty effort, and llama-server answers HTTP 500 "Unexpected reasoning effort . Supported types are ." (NVIDIA PAIR,
 * 2026-12-02: every title, lesson and task-routing question to that model). The switch stays off, and the lowest effort
 * the template names goes with it: "low" when its template was not read, the word such templates share.
 */
export function offWithEffort(wire: ReasoningWire, cfg: Pick<TurnConfig, "endpoint" | "model" | "template">): ReasoningWire {
  if (wire.kind !== "template" || wire.enable || wire.effort) return wire;
  const template = cfg.template ?? knownTemplate(cfg.endpoint, cfg.model);
  return { ...wire, effort: template?.effort?.values.find(value => EFFORT_RANK[value] > 0) ?? "low" };
}

export function withoutEffort(wire: ReasoningWire): ReasoningWire {
  if (wire.kind === "effort") return { kind: "default" };
  if (wire.kind === "template" && wire.effort) return { kind: "template", enable: wire.enable, ...(wire.budget !== undefined ? { budget: wire.budget } : {}) };
  return wire;
}

/** The request fields for an OpenAI-compatible body; each template field respects its endpoint's fallback. llama-server
 * reads `reasoning_budget_tokens` (alias thinking_budget_tokens) per request and ends the thinking after that many tokens. */
export function reasoningFields(wire: ReasoningWire, allowed: { chatTemplateKwargs: boolean; thinkField: boolean; thinkingBudget?: boolean }): Record<string, unknown> {
  if (wire.kind === "effort") return { reasoning_effort: wire.value };
  if (wire.kind !== "template") return {};
  return { ...(allowed.chatTemplateKwargs ? { chat_template_kwargs: { enable_thinking: wire.enable } } : {}), ...(allowed.thinkField ? { think: wire.enable } : {}),
    ...(wire.effort ? { reasoning_effort: wire.effort } : {}),
    ...(wire.budget !== undefined && allowed.thinkingBudget !== false ? { reasoning_budget_tokens: wire.budget, reasoning_budget_message: THINKING_BUDGET_MESSAGE } : {}) };
}

/** For logs: default, effort=high, think=false, template=off, template=on+effort=low+budget=1024, disabled. */
export function reasoningLabel(wire: ReasoningWire): string {
  if (wire.kind === "effort") return `effort=${wire.value}`;
  if (wire.kind === "think") return `think=${String(wire.value)}`;
  if (wire.kind === "template") return `template=${wire.enable ? "on" : "off"}${wire.effort ? `+effort=${wire.effort}` : ""}${wire.budget !== undefined ? `+budget=${wire.budget}` : ""}`;
  return wire.kind;
}
