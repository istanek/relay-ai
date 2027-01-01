import { boundedNumber, wait } from "../platform/limits";
import { sseData } from "../platform/sse";
import type { ToolDefinition } from "../tools/toolTypes";
import type { RunContextRef } from "../prompt/runContext";
import { log, describeError } from "../platform/log";
import { harnessSettings } from "../storage/harnessSettings";
import { discoveredEndpoint } from "./ollamaDiscovery";
import { streamOllama } from "./ollamaChat";
import { OutputLimitError } from "../agent/outputBudget";
import { streamAnthropic, completeAnthropic } from "./anthropicChat";
import { hostedProtocol, isOllamaEndpoint, providerHeaders } from "./providerProtocol";
import { systemMessagesFirst } from "./messageOrder";
import { taskModelFetch, reportTaskResponseUsage, taskUsageRunId } from "../team/taskUsageContext";
import { noteSentRequest } from "./sentRequest";
import { runActivity } from "../agent/runActivity";
import { isPortableFixer, portableEndpoint } from "../integrations/portableFixer";
import { isTaskBudgetError, usableRequests } from "../team/taskCoordinator";
import { assertImageInputSupported, hasImageInput, ImageInputUnsupportedError, isImageInputRejection } from "./imageInput";
import { llamaToolSchema } from "./llamaToolSchema";
import { InterruptedModelStreamError, readUntilDisconnected } from "./interruptedStream";
import { firstByteMs, promptChars, watchModelStream } from "./modelStreamWatchdog";
import { modelDeadline, withInferenceObserver } from "./inferenceAdmission";
import { providerRetry, resend, statusOutage, waitForProviderRetry, type ProviderRetryObserver } from "./providerRetry";
import { unreachable } from "./modelOutage";
import { ModelEndpointError, modelNotOffered, rejectionWords, requestNotReceived } from "./modelEndpointError";
import { listedAsleep, markModelAwake, notOfferedFrom, routedEndpoint } from "./modelAvailability";
import { OFF_THINKING_LIMIT, THINKING_CHARS_PER_TOKEN, thinkingLimitFor, thinkingSwitchedOff } from "./reasoning";
import { markBudget, markDispatch, markEnd, markHeaders, markToken, newTurnTelemetry, readBuild, readLlamaTimings, readOpenAiUsage, type TurnTelemetry } from "./turnTelemetry";
import type { PastReasoning } from "./modelContext";
import type { TemplateReasoning } from "./templateReasoning";
import { isReasoningChoice, reasoningFields, reasoningFor, reasoningLabel, offWithEffort, withoutEffort, type ModelReasoningChoice, type ReasoningChoice, type ReasoningFloor, type ReasoningSource, type ThinkingLevels } from "./reasoning";

export type EndpointType = "ollama" | "openai" | "anthropic";
/**
 * extraUrls: the further addresses of a router with its models on several ports; a request goes to the one that lists
 * its model (lib/models/modelAvailability.ts routedEndpoint).
 */
export type Endpoint = { id: string; label: string; baseUrl: string; extraUrls?: string[]; type: EndpointType; apiKey: string; model?: string;
  reasoning?: ReasoningChoice };
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
/**
 * reasoning_content: an assistant turn's own reasoning, sent back only to local llama.cpp thinking templates and only
 * when forced (lib/prompt/reasoningEcho.ts).
 */
export type Message = { role: "system" | "user" | "assistant" | "tool"; content?: string | ContentPart[] | null; tool_calls?: ToolCall[]; tool_call_id?: string; name?: string; reasoning_content?: string };
export type TurnConfig = {
  /** Request a named, already offered tool on one correction turn. */
  repairTool?: string;
  /** A request sent without a tool catalog (the closing answer); its budget gets the catalog's room back (lib/prompt/contextPolicy.ts). */
  withoutTools?: boolean;
  endpoint: Endpoint; model: string; enableThinking: boolean; temperature: number; maxTokens: number; contextTokens?: number; ollamaContext?: number; supportsThinking?: boolean; supportsImages?: boolean; systemMessagesFirst?: boolean; agentIdentity?: string; agentMemory?: string; skipAuxiliaryReduction?: boolean;
  /** The language to answer in, read from the user's own messages at run start (lib/prompt/responseLanguage.ts). Fixed for
   *  the run: it is part of the prompt head on a server that merges system messages, and a head that moves between a
   *  run's requests costs the whole prompt cache. A new user turn is a new run, which is where it is read again. */
  responseLanguage?: { code: string; name: string } | null;
  /** The run whose context block the history renders, and marks as indispensable (lib/prompt/runContext.ts). */
  runContext?: RunContextRef;
  /** Historical evidence shared only by one unsent request's budget passes.
   * Discarded before inference; completion always checks current files afresh. */
  planningEvidence?: { conversationId: string; runId?: string; read: () => { text: string; briefText: string } };
  /** Tokens the head spends stating the run's ceiling instead of this request's own limit (lib/agent/llm.ts). Like the run
   * block's and notes' labels and limit lines, they may use the context margin (lib/prompt/assembly.ts). */
  limitOverhead?: number;
  /** The run's output ceiling, which the compaction budget reserves (lib/prompt/contextPolicy.ts): unlike maxTokens it stays
   * the same for a closing answer and for one request's smaller limit. Absent: this request's maxTokens. */
  outputReserve?: number;
  /** A run's first request: history compacted for a smaller window than this one is restored when it fits. */
  restoreHistory?: boolean;
  /** A cap below the connection's Reasoning choice: output recovery and closing answers ("low"), auxiliary text ("off"). */
  reasoningEffort?: ReasoningFloor;
  /** The run's Reasoning choice, resolved when it starts and again for a handoff recipient (lib/models/modelReasoning.ts);
   * undefined with a source means the connection's Auto. Without a source the connection's choice applies. */
  reasoningChoice?: ModelReasoningChoice;
  reasoningSource?: ReasoningSource;
  /** The levels the model lists (Ollama /api/show), when it reports them. */
  thinking?: ThinkingLevels;
  /** The local llama.cpp server's chat template renders past reasoning, so the model's own turns can carry it (lib/prompt/reasoningEcho.ts). */
  pastReasoning?: PastReasoning;
  /** What a llama.cpp server's chat template does with thinking, from /props (lib/models/templateReasoning.ts). */
  template?: TemplateReasoning;
  /** Low and Medium send a thinking budget: the llama.cpp server caps thinking per request by the build its /props named now
   * or last (lib/models/reasoning.ts knownBudget), or it is the app's own server while that is unknown (lib/models/modelContext.ts). */
  thinkingBudget?: boolean };
export const envKey = (id: string, suffix: string) => `LLM_${id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_${suffix}`;

// Blank, unknown or Auto leaves the field out; readers treat a missing choice as Auto.
const reasoningChoice = (value?: string): { reasoning?: ReasoningChoice } => isReasoningChoice(value) && value !== "auto" ? { reasoning: value } : {};
// LLM_<ID>_EXTRA_URLS: the further addresses, separated by spaces (lib/models/connections.ts writes them).
function extraUrls(value?: string): { extraUrls?: string[] } {
  const urls = (value ?? "").split(/\s+/).map(url => url.replace(/\/$/, "")).filter(Boolean);
  return urls.length ? { extraUrls: urls } : {};
}
export function readConfig() {
  const settings = harnessSettings();
  if (isPortableFixer()) {
    const endpoint = portableEndpoint();
    return { endpoints: [endpoint], defaultModel: endpoint.model || "", enableThinking: true,
      temperature: 0.3, maxTokens: settings.maxOutputTokens, maxRounds: settings.maxRounds };
  }
  const ids = (process.env.LLM_ENDPOINTS ?? "").split(",").map(id => id.trim()).filter(Boolean);
  const endpoints: Endpoint[] = ids.length ? ids.map(id => ({
    id, label: process.env[envKey(id, "LABEL")] ?? id,
    baseUrl: (process.env[envKey(id, "URL")] ?? "").replace(/\/$/, ""),
    type: (process.env[envKey(id, "TYPE")] as EndpointType) ?? "openai",
    apiKey: process.env[envKey(id, "KEY")] || "not-needed",
    model: process.env[envKey(id, "MODEL")] || "",
    ...reasoningChoice(process.env[envKey(id, "REASONING")]), ...extraUrls(process.env[envKey(id, "EXTRA_URLS")]),
  })).filter(endpoint => endpoint.baseUrl) : [{
    id: "default", label: "Model", baseUrl: (process.env.LLM_BASE_URL ?? "http://127.0.0.1:11434/v1").replace(/\/$/, ""),
    type: (process.env.LLM_TYPE as EndpointType) ?? "ollama", apiKey: process.env.LLM_API_KEY || "not-needed",
  }];
  for (const endpoint of endpoints) {
    if (/^NVIDIA(?: ·)? Grok$/i.test(endpoint.label) && /^https:\/\/inference-api\.nvidia\.com\/v1$/i.test(endpoint.baseUrl)) endpoint.label = "NVIDIA Inference";
  }
  return { endpoints, defaultModel: process.env.LLM_MODEL ?? "", enableThinking: process.env.LLM_ENABLE_THINKING !== "false",
    temperature: Number.isFinite(Number(process.env.LLM_TEMPERATURE)) ? Number(process.env.LLM_TEMPERATURE) : 0.3,
    maxTokens: settings.maxOutputTokens,
    maxRounds: settings.maxRounds };
}

export type LlmConfig = ReturnType<typeof readConfig>;
export function resolveEndpoint(id?: string): Endpoint {
  if (isPortableFixer()) {
    if (id && id !== "portable") throw new Error("Use the portable connection configured in Connection & access.");
    return portableEndpoint();
  }
  const endpoints = readConfig().endpoints;
  const endpoint = id ? endpoints.find(item => item.id === id) ?? discoveredEndpoint(id) : endpoints[0];
  if (!endpoint) throw new Error(id ? `Endpoint "${id}" is no longer configured. Choose another endpoint.` : "No endpoint is configured.");
  return endpoint;
}

export function contextLimit(endpoint: Endpoint): number {
  const requested = harnessSettings().contextTokens;
  return Math.min(requested, boundedNumber(process.env[envKey(endpoint.id, "CONTEXT_TOKENS")], requested, 4096, 1000000));
}

type Quirks = { chatTemplateKwargs: boolean; thinkField: boolean; thinkingBudget: boolean };
const quirks = new Map<string, Quirks>();
const leadingSystemModels = new Set<string>();
const llamaGrammarEndpoints = new Set<string>();
// An error naming the thinking budget is about it, even when it also echoes the template fields; it is checked only when sent.
const optional = [
  { key: "thinkingBudget" as const, rejected: /reasoning_budget/, sent: "reasoning_budget_tokens" },
  // vLLM names chat_template when its Mistral tokenizer refuses the optional kwargs.
  { key: "chatTemplateKwargs" as const, rejected: /\bchat_template is not supported for mistral tokenizers\b/, sent: "chat_template_kwargs" },
  { key: "chatTemplateKwargs" as const, rejected: /chat_template_kwargs|enable_thinking/ },
  { key: "thinkField" as const, rejected: /\bthink\b/ },
];
// One gateway serves models that accept an effort level and models that reject it, so this fallback is per model.
const effortRejected = new Set<string>();
const EFFORT_REJECTED = /reasoning[_ .-]?effort/;
// Models whose template rejected thinking switched off without an effort, and models that went on thinking with the
// switch off (streamCompatible and completion below): Off goes out with the lowest effort (offWithEffort).
const offNeedsEffort = new Set<string>();
/** Thinking tokens in an answer to a request with thinking switched off, from which the switch counts as not honoured. */
const OFF_IGNORED_TOKENS = 16;
/** Requests a task must still have for a request that thinks with the switch off to be ended and asked again: the one
 * with the effort, one with the switch alone should the server refuse the effort, and the one its closing turn needs. */
const OFF_AGAIN_REQUESTS = 3;
/** Whether the server refused a request for its shape: a field it does not take, or a template that fails on it
 * (learnedShape). The status is the first one the message names, as notOfferedFrom reads it; the server's words follow it. */
const shapeRefused = (error: unknown) => error instanceof ModelEndpointError
  && ["400", "422", "500"].includes(/ returned (\d{3})\. /.exec(error.message)?.[1] ?? "");
const modelKey = (url: string, model: string) => `${url}|${model}`;
const effortKey = (cfg: TurnConfig) => modelKey(cfg.endpoint.baseUrl, cfg.model);
/** Whether this model's requests go out with thinking switched off and nothing beside the switch: the shape whose
 * answer shows whether the server honours the switch. Not once the model is known to need an effort or to reject one. */
const offAlone = (cfg: TurnConfig): boolean =>
  thinkingSwitchedOff(cfg) && !offNeedsEffort.has(effortKey(cfg)) && !effortRejected.has(effortKey(cfg));
// Newer Anthropic models behind the NVIDIA litellm gateway answer 400 "`temperature` is deprecated for this model"
// (2026-10-07 and 10-08: both Claude Opus 5.5 runs failed before their first token). Per model, like the effort
// level: the other models on that gateway still get the run's temperature.
const temperatureRejected = new Set<string>();
const TEMPERATURE_REJECTED = /\btemperature\b[^\n]{0,80}\b(?:deprecated|not supported|unsupported|does not support|only the default)|\b(?:deprecated|not supported|unsupported|does not support)\b[^\n]{0,80}\btemperature\b/;
// Per model as well. Keyed by URL, the same Claude run that learned "no chat_template_kwargs, no think" took both
// away from every other model on that gateway for the rest of the process, so Reasoning off quietly stopped reaching
// the models that switch thinking off through the template field.
function quirksFor(url: string, model: string): Quirks {
  const key = modelKey(url, model);
  let value = quirks.get(key);
  if (!value) { value = { chatTemplateKwargs: process.env.LLM_CHAT_TEMPLATE_KWARGS !== "0", thinkField: process.env.LLM_THINK_FIELD !== "0", thinkingBudget: true }; quirks.set(key, value); }
  return value;
}
export const backendQuirks = (url: string, model: string) => ({ ...quirksFor(url, model) });

/** What a rejection said, as `request` read it; `grammar`: the tool grammar, with a reduced schema still to try. */
type Rejection = { status: number; grammar: boolean; systemFirst: boolean; effort: boolean; thinkingOff: boolean; temperature: boolean; optional?: keyof Quirks };
/**
 * Remembers what a rejection teaches about the request shape this model or server takes, and names the fallback when
 * the request is worth sending again in that shape. Only before a stream or an action starts, and never for a generic
 * 500: each case is the server's explicit word about one field.
 */
function learnedShape(cfg: TurnConfig, known: Quirks, rejection: Rejection): string | undefined {
  const template = [400, 422, 500].includes(rejection.status), field = rejection.status === 400 || rejection.status === 422;
  // An explicit sampler-init rejection has generated no text/tool call. Retry once with representable schema bounds;
  // never disable tools or validation.
  if (rejection.status === 400 && rejection.grammar) { llamaGrammarEndpoints.add(cfg.endpoint.baseUrl); return "llama-grammar"; }
  // Some gateways hide llama.cpp metadata. Retry only its explicit template rejection.
  if (template && rejection.systemFirst && !cfg.systemMessagesFirst && !leadingSystemModels.has(effortKey(cfg))) {
    leadingSystemModels.add(effortKey(cfg));
    return "system-first";
  }
  // A chat template that fails on an effort it does not name (Qwen3.8) makes llama-server answer 500.
  if (template && rejection.effort) { effortRejected.add(effortKey(cfg)); return "reasoningEffort"; }
  // A template that takes Off only together with an effort it names (Inkling 2) fails on the switch alone: once more with
  // the lowest effort. Should that be rejected too, the case above takes the effort away again and the error stands.
  if (template && rejection.thinkingOff) { offNeedsEffort.add(effortKey(cfg)); return "thinkingOff"; }
  if (field && rejection.temperature) { temperatureRejected.add(effortKey(cfg)); return "temperature"; }
  if (field && rejection.optional) { known[rejection.optional] = false; return rejection.optional; }
  return undefined;
}

/** Retry only before a response stream starts, so completed actions are never replayed: a busy or failing gateway
 * twice, and once a request the server says it did not receive whole, of which it processed nothing (providerRetry.ts).
 * The caller supplies the tool catalog; this module never reaches into it. */
async function request(cfg: TurnConfig, messages: Message[], stream: boolean, signal?: AbortSignal, tools?: ToolDefinition[], telemetry?: TurnTelemetry, retryObserver?: ProviderRetryObserver): Promise<Response> {
  const known = quirksFor(cfg.endpoint.baseUrl, cfg.model);
  const hosted = hostedProtocol(cfg.endpoint);
  const ollama = isOllamaEndpoint(cfg.endpoint);
  const toolDefinitions = tools?.length ? tools : undefined;
  const compatibleTools = toolDefinitions ? llamaToolSchema(toolDefinitions) : undefined;
  // llama.cpp announces itself through /props (cfg.systemMessagesFirst). It gets
  // the grammar-friendly projection from the first request instead of learning
  // it from a rejection; a gateway hiding that metadata still gets one retry.
  const llamaServer = () => !hosted && !ollama && (Boolean(cfg.systemMessagesFirst) || llamaGrammarEndpoints.has(cfg.endpoint.baseUrl));
  let choice = stream && !hosted && !ollama && cfg.repairTool && toolDefinitions?.some(tool => tool.function.name === cfg.repairTool)
    ? cfg.repairTool : undefined;
  const resolved = reasoningFor(cfg).wire;
  let retries = 0, resent = false;
  for (let attempt = 0; attempt < optional.length + 7; attempt += 1) {
    signal?.throwIfAborted();
    const projected = Boolean(compatibleTools?.changed) && llamaServer();
    const effortless = effortRejected.has(effortKey(cfg)) ? withoutEffort(resolved)
      : offNeedsEffort.has(effortKey(cfg)) ? offWithEffort(resolved, cfg) : resolved;
    // A server that rejected the thinking budget gets the request without it, and the log says so.
    const reasoning = known.thinkingBudget || effortless.kind !== "template" ? effortless : { ...effortless, budget: undefined };
    const body: Record<string, unknown> = {
      model: cfg.model, messages: cfg.systemMessagesFirst || leadingSystemModels.has(effortKey(cfg)) ? systemMessagesFirst(messages) : messages, stream,
      ...(hosted === "openai" ? { max_completion_tokens: cfg.maxTokens } : { max_tokens: cfg.maxTokens, ...(temperatureRejected.has(effortKey(cfg)) ? {} : { temperature: cfg.temperature }) }),
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      ...(toolDefinitions ? { tools: projected ? compatibleTools!.tools : toolDefinitions } : {}),
      ...(choice ? { tool_choice: { type: "function", function: { name: choice } } } : {}),
      ...reasoningFields(reasoning, known),
    };
    // The body as it goes over the wire, said once: a run's chat request is also held for the record of a moment a
    // guard acts on (./sentRequest), while the user lets Relay keep such requests. Their choice is the one in force as
    // the request goes out: one sent while the switch is off is not held, whatever the switch says afterwards. It is
    // held under the caller's telemetry record, which is of this one call, so a guard finds it only by that call.
    const url = `${cfg.endpoint.baseUrl}/chat/completions`, wire = JSON.stringify(body);
    let response: Response;
    log("debug", "provider.request", { endpoint: cfg.endpoint.id, model: cfg.model, stream, attempt, tools: toolDefinitions?.length ?? 0, projected, messages: messages.length, reasoning: reasoningLabel(reasoning), reasoningSource: cfg.reasoningSource, maxTokens: cfg.maxTokens });
    try {
      response = await taskModelFetch({ purpose: stream ? "chat" : "auxiliary", endpoint: cfg.endpoint.id, model: cfg.model }, url, {
        method: "POST", redirect: "error", headers: { "content-type": "application/json", ...providerHeaders(cfg.endpoint) },
        body: wire, signal,
      }, () => {
        if (stream && harnessSettings().adjustFromExperience) noteSentRequest(taskUsageRunId(), url, wire, Date.now(), telemetry);
        if (telemetry) { markDispatch(telemetry); markBudget(telemetry, body.reasoning_budget_tokens, body.reasoning_budget_message); }
      });
    } catch (error) {
      if (isTaskBudgetError(error)) throw error;
      signal?.throwIfAborted();
      log("warn", "provider.fetch_failed", { endpoint: cfg.endpoint.id, attempt: retries + 1, ...describeError(error) });
      if (retries++ < 2) { await wait(300 * retries, signal); continue; }
      // A bare "fetch failed" named neither the connection nor the reason (2026-10-17: three connect timeouts on the
      // Tailscale server). The run's banner reads both from here (lib/review/reviewPresentation.ts failureNotice). Only fetch's
      // own TypeError is the network; the task ledger's refusals keep their words.
      if (!(error instanceof TypeError)) throw error;
      throw unreachable(error, cfg.endpoint);
    }
    if (response.ok && response.body) { if (telemetry) markHeaders(telemetry); return response; }
    const text = await response.text().catch(() => "");
    // A placeholder key such as "local" would mangle the message; only a plausible credential is masked.
    const detail = cfg.endpoint.apiKey.length >= 8 && cfg.endpoint.apiKey !== "not-needed" ? text.replaceAll(cfg.endpoint.apiKey, "[redacted]") : text;
    const grammarRejected = /failed to (?:initialize samplers|parse grammar)/i.test(text);
    if (choice && (response.status === 400 || response.status === 422) && (/tool[_ ]choice/i.test(text) || grammarRejected)) {
      choice = undefined;
      continue;
    }
    const systemFirstRejected = /system message must be at the beginning/i.test(text)
      || /unexpected role 'system' after role '(?:tool|assistant|user|system)'/i.test(text) && messages.some((m,i)=>i>0 && m.role==="system");
    // An error naming reasoning_effort is about that field, even when it also echoes the template fields.
    const effortOffender = body.reasoning_effort !== undefined && EFFORT_REJECTED.test(text.toLowerCase());
    // The same complaint when no effort was sent and thinking was switched off: the template wants one with Off.
    const offOffender = body.reasoning_effort === undefined && EFFORT_REJECTED.test(text.toLowerCase()) && !offNeedsEffort.has(effortKey(cfg))
      && (body.chat_template_kwargs as { enable_thinking?: unknown } | undefined)?.enable_thinking === false;
    // Before the optional fields for the same reason: a gateway that echoes the request names them as well.
    const temperatureOffender = !effortOffender && !offOffender && body.temperature !== undefined && TEMPERATURE_REJECTED.test(text.toLowerCase());
    const offender = effortOffender || offOffender || temperatureOffender ? undefined
      : optional.find(field => known[field.key] && (!field.sent || body[field.sent] !== undefined) && field.rejected.test(text.toLowerCase()));
    // The body can echo request fields: the log keeps a classification and the server's own message cut short, never the body.
    log("warn", "provider.rejected", { endpoint: cfg.endpoint.id, model: cfg.model, status: response.status, bytes: text.length,
      said: rejectionWords(detail), kind: modelNotOffered(response.status, text) ? "model-not-offered" : grammarRejected ? "llama-grammar" : systemFirstRejected ? "system-first" : effortOffender ? "reasoningEffort" : offOffender ? "thinkingOff" : temperatureOffender ? "temperature" : offender?.key ?? (hasImageInput(messages) && isImageInputRejection(text) ? "image-input" : requestNotReceived(response.status, text) ? "request-not-received" : "other") });
    if (hasImageInput(messages) && isImageInputRejection(text)) throw new ImageInputUnsupportedError(cfg);
    const fallback = learnedShape(cfg, known, { status: response.status, systemFirst: systemFirstRejected, effort: effortOffender, thinkingOff: offOffender,
      grammar: grammarRejected && !hosted && !ollama && Boolean(compatibleTools?.changed) && !projected,
      temperature: temperatureOffender, optional: offender?.key });
    if (fallback) { log("info", "provider.fallback", { endpoint: cfg.endpoint.id, model: cfg.model, kind: fallback }); continue; }
    const again = !resent && requestNotReceived(response.status, text);
    const retry = again ? resend(response.status) : [429, 502, 503, 504].includes(response.status) && retries < 2
      ? providerRetry(response.status, retries + 1, response.headers.get("retry-after"), text) : undefined;
    if (retry) { if (again) resent = true; else retries++; await waitForProviderRetry(retry, cfg.endpoint.id, cfg.model, signal, retryObserver); continue; }
    const hint = grammarRejected && projected
      ? " The tool schema was already reduced for llama.cpp, so this server build or model template rejects the tool grammar itself. From a source checkout, `node scripts/llama-grammar-check.mjs <base-url>` finds the offending tool against the loaded model."
      : "";
    throw new ModelEndpointError(`Model endpoint "${cfg.endpoint.label}" returned ${response.status}. ${detail.slice(0, 500)}${hint}`, detail.slice(0, 500),
      { outage: grammarRejected ? undefined : statusOutage(response.status, text) });
  }
  throw new Error("Model endpoint accepted no supported request shape.");
}

export type TurnResult = {
  content: string; reasoning: string; toolCalls: ToolCall[]; promptTokens: number; completionTokens: number;
  generatedChars: number; finishReason: string; servedModel: string; telemetry?: TurnTelemetry;
  /** The app ended the request here: the thinking passed this many tokens before anything was said or called
   * (enforcedThinkingLimit in ./reasoning). finishReason is then "length", as for a response cut off at its limit. */
  thinkingLimit?: number;
  /** That request had thinking switched off and the server thought all the same (OFF_THINKING_LIMIT in ./reasoning). */
  thinkingOff?: boolean;
};

/** `tools` is the catalog offered for this turn; `useTools: false` withholds it (closing summaries).
 * `telemetry` is caller-owned and filled in place, so the timings of a request that throws survive. Being the caller's
 * record of this one call, it is also what names the call: the request is held under it for a recorded moment, and a
 * guard that acts on the response names it to find that request (./sentRequest ModelCall). */
export type StreamCallbacks = { onDelta: (text: string) => void; onThinking: (text: string) => void; onToolArguments?: (index: number, name: string, raw: string, force?: boolean) => void; signal?: AbortSignal; useTools?: boolean; tools?: ToolDefinition[]; telemetry?: TurnTelemetry;
  /** Deliberate pre-stream cooldown; not output or evidence of task progress. */
  onRetryWait?: ProviderRetryObserver;
  /** Waiting for local inference capacity is not a stalled model stream. */
  onQueueWait?: (waiting: boolean) => void;
  /** The connection lists the model as asleep: its first byte comes after it has loaded. Not a failure and not a retry. */
  onModelLoading?: (loading: boolean) => void;
  /** The server took the request and has been silent past the usual limit: the model is still reading a long prompt, and
   * is waited for as long as a prompt of that size may take (lib/models/modelStreamWatchdog.ts promptReadingMs). */
  onPromptReading?: (reading: boolean) => void;
  /** Asked once, when a request with thinking switched off has thought past OFF_THINKING_LIMIT with nothing said or
   * called: whether the caller takes another step if the request is ended there. Left out, it is read to its end. */
  mayEndThought?: () => boolean;
  /** Internal transport policy override for controlled runtime probes. Not a task budget. */
  semanticIdleMs?: number };
export const offeredTools = (options: StreamCallbacks): ToolDefinition[] | undefined => options.useTools === false ? undefined : options.tools;
/** The order the server sees: template servers and Anthropic take every system message up front. */
export const sendsSystemFirst = (cfg: TurnConfig): boolean => cfg.endpoint.type === "anthropic"
  || (!cfg.ollamaContext && (Boolean(cfg.systemMessagesFirst) || leadingSystemModels.has(effortKey(cfg))));
export async function streamTurn(messages: Message[], cfg: TurnConfig, options: StreamCallbacks): Promise<TurnResult> {
  assertImageInputSupported(messages, cfg);
  const activity = runActivity(taskUsageRunId())?.model();
  const telemetry = options.telemetry ?? newTurnTelemetry();
  const watchdog = watchModelStream({ ...options, telemetry }, () => activity?.output(), promptChars(messages, offeredTools(options)));
  const watched = watchdog.callbacks;
  try {
    return await withInferenceObserver({ telemetry, onQueueWait: watched.onQueueWait }, async () => {
      if (cfg.endpoint.type === "anthropic") return await streamAnthropic(messages, cfg, watched);
      if (cfg.ollamaContext) return await streamOllama(messages, cfg, watched);
      telemetry.source = isOllamaEndpoint(cfg.endpoint) ? "ollama-v1" : "openai";
      try { return await streamCompatible(messages, cfg, watched, telemetry); } finally { markEnd(telemetry); }
    });
  } catch (error) { return watchdog.check(error); }
  finally { watchdog.dispose(); activity?.end(); }
}

/**
 * A connection that drops while the answer streams (a socket reset, undici's "terminated") ends the stream the way a
 * missing completion marker does: nothing executable arrived, and the run loop may continue once from the last completed
 * action (InterruptedModelStreamError) instead of failing with the transport's bare message. Only the reads are caught
 * here; an error the loop body throws, such as an error event from the provider, passes through unchanged.
 *
 * A request sent with thinking switched off is watched for a server that thinks all the same. Terminal-Bench,
 * 2026-12-20, GLM-5.3-Flash behind vLLM as an "openai" connection: a response went wholly on thinking, the recovery
 * switched thinking off (lib/agent/outputBudget.ts reduceOutputReasoning), the server thought another 16,380 tokens
 * and the run ended; measured on that server, the switch alone and reasoning_effort "none" are ignored and "low"
 * gives no thinking tokens. Only a title or a lesson had found such a server out until then (completion below), and
 * a run that asks for neither first never learned it. Once the thinking of such a request passes OFF_IGNORED_TOKENS
 * with nothing said or called, the request is ended, the model is remembered, and the request is asked once more,
 * now with the lowest effort beside the switch. The first words of that thought were passed on and stay on the turn.
 *
 * Asking again can cost two more requests of the task's allowance: the one with the effort and, should the server
 * refuse the effort, one with the switch alone. So it is done only while the task has both beyond the one request its
 * closing turn needs (OFF_AGAIN_REQUESTS): asked again with fewer, the run could end with nothing where this
 * response, read to its end, may still answer. Otherwise the response is read to its end, as before this watch, and
 * the model is not remembered: a later request with room finds it out. A closing turn is counted the same way,
 * although no request follows it. The count is read, not reserved. Another request of the same task that reserves
 * between the read and the request asked again (a parallel worker, the parent, a Jev question), or the hourly limit
 * of unattended work, which the count does not read, can still refuse that request after the response was ended; the
 * run then ends on its limit without that turn's answer. The request asked again runs under the watch of the one that
 * was ended, which has seen output: it gets the usual limit of silence, not the longer one a request's first byte or
 * a long prompt gets (lib/models/modelStreamWatchdog.ts).
 *
 * The effort shortens such a thought and does not bound it. A request with thinking switched off that thinks past
 * OFF_THINKING_LIMIT with nothing said or called is therefore ended there, as one past the limit of Low or Medium is,
 * when the caller has another step to take (mayEndThought). With no step after it, it is read to its end: it may still
 * answer, and a recovered request of the benchmark did after 15,576 of 16,384 tokens.
 *
 * A server that refuses the request with the effort and names the field is asked again with the switch alone by
 * request(). One that refuses it for its shape without naming the field (shapeRefused) has refused the one thing
 * added to a request it had just accepted: the model is taken as one that rejects an effort, and the request goes out
 * a third time with the switch alone and is read to its end. Any other refusal (a rate limit, a credential, a
 * gateway) says nothing about the effort: it stands as the error and the model stays remembered.
 */
async function streamCompatible(messages: Message[], cfg: TurnConfig, options: StreamCallbacks, telemetry: TurnTelemetry): Promise<TurnResult> {
  // A router that put the model to sleep loads it on this request; say so while the first byte is awaited.
  const asleep = await listedAsleep(cfg.endpoint, cfg.model, options.signal);
  if (asleep) options.onModelLoading?.(true);
  let response: Response;
  try {
    response = await request(cfg, messages, true, options.signal, offeredTools(options), telemetry, options.onRetryWait);
    if (asleep) markModelAwake(cfg.endpoint, cfg.model);
  // A model the connection does not offer was not retried (providerRetry); the error says what the connection does offer.
  } catch (error) { throw await notOfferedFrom(error, cfg.endpoint, cfg.model, options.signal); }
  finally { if (asleep) options.onModelLoading?.(false); }
  const result: TurnResult = { content: "", reasoning: "", toolCalls: [], promptTokens: 0, completionTokens: 0, generatedChars: 0, finishReason: "", servedModel: "", telemetry };
  const partials = new Map<number, ToolCall>();
  const thinkingLimit = thinkingLimitFor(cfg);
  // Read after the request went out: a rejection may have taught it the shape this model takes.
  let broken = false, watchOff = offAlone(cfg), offIgnored = false, boundOff = Boolean(options.mayEndThought) && thinkingSwitchedOff(cfg);
  for await (const payload of readUntilDisconnected(sseData(response.body!, options.signal), options.signal,
    error => { broken = true; log("warn", "provider.stream_dropped", { endpoint: cfg.endpoint.id, model: cfg.model, ...describeError(error) }); })) {
    options.signal?.throwIfAborted();
    if (payload.trim() === "[DONE]") break;
    let parsed;
    try { parsed = JSON.parse(payload); } catch { continue; }
    if (parsed.error) throw new InterruptedModelStreamError(result, "error", String(parsed.error.message ?? parsed.error));
    readOpenAiUsage(telemetry, parsed.usage);
    if (parsed.timings) readLlamaTimings(telemetry, parsed.timings);
    readBuild(telemetry, parsed.system_fingerprint);
    reportTaskResponseUsage(response, { promptTokens: parsed.usage?.prompt_tokens ?? parsed.timings?.prompt_n, completionTokens: parsed.usage?.completion_tokens ?? parsed.timings?.predicted_n });
    result.promptTokens = parsed.usage?.prompt_tokens ?? parsed.timings?.prompt_n ?? result.promptTokens;
    result.completionTokens = parsed.usage?.completion_tokens ?? parsed.timings?.predicted_n ?? result.completionTokens;
    if (typeof parsed.model === "string") result.servedModel = parsed.model;
    result.finishReason = parsed.choices?.[0]?.finish_reason ?? result.finishReason;
    const delta = parsed.choices?.[0]?.delta;
    if (!delta) continue;
    if (typeof delta.content === "string") {
      if (delta.content) markToken(telemetry, "content");
      result.content += delta.content; result.generatedChars += delta.content.length; options.onDelta(delta.content);
    }
    const thinking = delta.reasoning_content ?? delta.reasoning ?? delta.thinking;
    if (typeof thinking === "string") {
      if (thinking) markToken(telemetry, "reasoning", thinking);
      result.reasoning += thinking; result.generatedChars += thinking.length; options.onThinking(thinking);
      // Thought past its limit with nothing said or called yet: the request ends here. Leaving the loop cancels the
      // body (sseData), so the server stops generating and the model's slot is free for the request that asks again.
      if (thinkingLimit && !result.content && !partials.size && result.reasoning.length > thinkingLimit * THINKING_CHARS_PER_TOKEN) {
        result.finishReason = "length"; result.thinkingLimit = thinkingLimit;
        break;
      }
      // Thinking although it was switched off, with nothing said or called yet, in this piece either: the request
      // ends here, as above.
      const silent = !result.content && !partials.size && !delta.tool_calls?.length;
      if (watchOff && silent && result.reasoning.trim().length >= OFF_IGNORED_TOKENS * THINKING_CHARS_PER_TOKEN) {
        offIgnored = usableRequests(taskUsageRunId()) >= OFF_AGAIN_REQUESTS;
        watchOff = false;
        if (offIgnored) offNeedsEffort.add(effortKey(cfg));
        log("info", "provider.off_ignored", { endpoint: cfg.endpoint.id, model: cfg.model, streamed: true, askedAgain: offIgnored,
          thinkingChars: result.reasoning.length });
        if (offIgnored) break;
      }
      if (boundOff && silent && result.reasoning.length > OFF_THINKING_LIMIT * THINKING_CHARS_PER_TOKEN) {
        boundOff = false;
        const ended = options.mayEndThought!();
        log("info", "provider.off_thinking_limit", { endpoint: cfg.endpoint.id, model: cfg.model, ended, thinkingChars: result.reasoning.length });
        if (ended) { result.finishReason = "length"; result.thinkingLimit = OFF_THINKING_LIMIT; result.thinkingOff = true; break; }
      }
    }
    for (const fragment of delta.tool_calls ?? []) {
      markToken(telemetry, "tool");
      const index = fragment.index ?? 0;
      if (!Number.isInteger(index) || index < 0) throw new Error("Invalid model tool call index.");
      if (index >= 32) throw new InterruptedModelStreamError(result, "tool_batch");
      const call = partials.get(index) ?? { id: fragment.id ?? `call_${index}`, type: "function", function: { name: "", arguments: "" } };
      if (fragment.id) call.id = fragment.id;
      if (fragment.function?.name) call.function.name = fragment.function.name;
      if (fragment.function?.arguments) { call.function.arguments += fragment.function.arguments; result.generatedChars += fragment.function.arguments.length; }
      if (call.function.arguments.length > 3 * 1024 * 1024) throw new Error("Tool arguments exceed the 3 MiB limit.");
      partials.set(index, call);
      options.onToolArguments?.(index, call.function.name, call.function.arguments);
    }
  }
  options.signal?.throwIfAborted();
  if (offIgnored) {
    // Asked once: the model is remembered now, so the request that follows is not watched.
    try { return await streamCompatible(messages, cfg, options, telemetry); }
    catch (error) {
      // Not when request() learned it from a refusal that named the field: that request went out alone already.
      if (!shapeRefused(error) || effortRejected.has(effortKey(cfg))) throw error;
      offNeedsEffort.delete(effortKey(cfg)); effortRejected.add(effortKey(cfg));
      log("info", "provider.fallback", { endpoint: cfg.endpoint.id, model: cfg.model, kind: "offWithEffortRefused" });
      return streamCompatible(messages, cfg, options, telemetry);
    }
  }
  for (const [index, call] of partials) options.onToolArguments?.(index, call.function.name, call.function.arguments, true);
  if (!result.finishReason) throw new InterruptedModelStreamError(result, broken ? "disconnected" : "dropped");
  if (result.finishReason === "length" && partials.size) throw new OutputLimitError(result, cfg.maxTokens, [...partials.values()]);
  result.toolCalls = [...partials.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
  return result;
}

/** The model's time for one short completion; waiting for a local model that answers another request does not count. */
const COMPLETION_MS = 60_000;

type CompletionOptions = {
  allowTruncated?: boolean;
  truncatedNote?: string;
  /** A tool-free reasoning task can use the run's model choice instead of the short-summary preset. */
  reasoning?: Pick<TurnConfig, "enableThinking" | "reasoningChoice" | "reasoningSource">;
};

export async function completeText(connection: Endpoint, model: string, system: string, input: string, signal?: AbortSignal, maxTokens = 800,
  options: CompletionOptions = {}): Promise<string> {
  // A connection with several addresses answers at the one that lists the model.
  const endpoint = await routedEndpoint(connection, model, signal);
  // A model its router put to sleep loads for this request first: it gets the first-byte allowance, not a minute.
  const asleep = endpoint.type !== "anthropic" && await listedAsleep(endpoint, model, signal);
  const deadline = modelDeadline(asleep ? Math.max(COMPLETION_MS, firstByteMs()) : COMPLETION_MS, signal);
  try { return await deadline.run(() => completion(endpoint, model, system, input, deadline.signal, maxTokens, options)); }
  finally { deadline.dispose(); }
}

async function completion(endpoint: Endpoint, model: string, system: string, input: string, signal: AbortSignal, maxTokens: number,
  options: CompletionOptions): Promise<string> {
  if (endpoint.type === "anthropic") return completeAnthropic(endpoint, model, system, input, signal, maxTokens);
  // Titles, summaries and lessons still use the lowest level.
  const reasoning = options.reasoning ?? { enableThinking: false, reasoningEffort: "off" as const };
  const cfg: TurnConfig = { endpoint, model, maxTokens, temperature: 0.1, ...reasoning };
  const ask = async () => {
    const response = await request(cfg, [{ role: "system", content: system }, { role: "user", content: input }], false, signal);
    const answer = await response.json();
    reportTaskResponseUsage(response, { promptTokens: answer.usage?.prompt_tokens ?? answer.timings?.prompt_n,
      completionTokens: answer.usage?.completion_tokens ?? answer.timings?.predicted_n });
    return answer;
  };
  let data = await ask();
  // A server that thinks although the switch is off takes the lowest effort beside the switch from now on. Measured
  // on 2026-12-18 with GLM-5.3-Flash behind vLLM: with the switch alone it thought 97 to 241 tokens before a one-line
  // answer, kept to the asked format once in five, and a lesson request was cut at its limit with nothing said 11
  // times of 12; with "low" beside the switch it thought 20 to 75 tokens, kept to the format four times in five,
  // and no lesson request of 24 was cut. A server that reports no thinking tokens, or none worth naming, is unchanged.
  const thought = Number(data.usage?.completion_tokens_details?.reasoning_tokens);
  if (thought >= OFF_IGNORED_TOKENS && (!options.reasoning || thinkingSwitchedOff(cfg))
    && !offNeedsEffort.has(effortKey(cfg)) && !effortRejected.has(effortKey(cfg))) {
    offNeedsEffort.add(effortKey(cfg));
    log("info", "provider.off_ignored", { endpoint: endpoint.id, model, thinkingTokens: thought });
    // An answer that was cut with nothing said is asked for once more in that shape; one that came whole is kept.
    if (data.choices?.[0]?.finish_reason === "length" && !String(data.choices?.[0]?.message?.content ?? "").trim()) data = await ask();
  }
  const content = String(data.choices?.[0]?.message?.content ?? "").trim();
  // A model that cannot be told to stop deliberating spends the budget before its first visible character, so
  // "length" with nothing to show means the caller must fall back. Where text did arrive, a caller that says it
  // can live with a cut-off line gets it: half a title beats the first seventy characters of the question.
  if (data.choices?.[0]?.finish_reason === "length") {
    if (!content || !(options.allowTruncated || options.truncatedNote)) throw new Error("Summary was cut off; using an excerpt instead.");
    // A title is read as a title and a cut-off one is obvious. A summary is read as the whole evidence, so a caller
    // whose output will be read that way supplies the line that says it is not, and where the rest still is.
    return options.truncatedNote ? [content, options.truncatedNote].join("\n\n") : content;
  }
  return content;
}
