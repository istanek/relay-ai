import type { Endpoint } from "./provider";
import { providerHeaders, hostedProtocol, isOllamaEndpoint } from "./providerProtocol";
import { fallbackThinking, knownBudget, knownTemplate, knownThinking, parseThinking, rememberBuild, rememberTemplate, rememberThinking, type ThinkingLevels } from "./reasoning";
import { templateReasoning, type TemplateReasoning } from "./templateReasoning";
import type { ModelThinking } from "./reasoningMenu";
import { isLocalServerUrl } from "./localModelConnection";
import { providerWords } from "./modelEndpointError";
import { isLocalHost } from "./localHost";
import { clearModelListings, isListedUnstarted, listedContext, modelsByAddress, routedEndpoint } from "./modelAvailability";
import { isRouterProps, noteServerProps } from "./serverRole";

/** A llama.cpp chat template that renders a past turn's reasoning: "run" at least in the current tool loop, "all" also
 * across user messages (lib/prompt/reasoningEcho.ts). */
export type PastReasoning = "run" | "all";
/** pastReasoning: only for a llama.cpp server on this machine or network. template: what a llama.cpp server's chat template
 * does with thinking (lib/models/templateReasoning.ts). thinkingBudget: Low and Medium send the server a thinking budget (sendsBudget). */
export type ModelContext = { limit: number; maxOutputTokens?: number; ollamaContext?: number; supportsThinking?: boolean; supportsImages?: boolean; systemMessagesFirst?: boolean; thinking?: ThinkingLevels; pastReasoning?: PastReasoning;
  template?: TemplateReasoning; thinkingBudget?: boolean };
const positive = (value: unknown): number | undefined => typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
/** A chat template that renders past reasoning: llama.cpp hands it the turn's reasoning_content (as `thinking` to gpt-oss). */
export const rendersReasoning = (template: unknown): boolean => typeof template === "string" && /reasoning_content|message\.(?:reasoning|thinking)\b/.test(template);
/** Rendered by the server's own template (/apply-template, with its own template options): whether the reasoning of a turn
 * before the last user message stays in the prompt. Qwen3.8 and Laguna keep it, Qwen3 and GLM drop it. */
export const REASONING_PROBE_MARK = "spark-reasoning-probe-4d1c";
export const reasoningProbe = { messages: [{ role: "system", content: "Probe." }, { role: "user", content: "First question." },
  { role: "assistant", content: "First answer.", reasoning_content: REASONING_PROBE_MARK }, { role: "user", content: "Second question." }], chat_template_kwargs: { enable_thinking: true } };

/** What the probes found, before the Agent's window is applied. */
type Facts =
  | { kind: "anthropic"; maxInput?: number; maxOutput?: number }
  | { kind: "ollama"; showed: boolean; limits: number[]; supportsImages?: boolean; thinking?: ThinkingLevels; native: boolean; supportsThinking: boolean; running?: number }
  /** template: parsed from /props; templateRead: /props answered for certain (a template, or none), so it replaces what was known,
   * as does build: its build_info, which says whether the server caps thinking per request (lib/models/reasoning.ts capsThinking). */
  /** router: the server is a llama.cpp router, whose list names no window for a model it has unloaded (fromFacts). */
  | { kind: "openai"; router?: boolean; served?: number; listed?: number; supportsImages?: boolean; systemFirst: boolean; pastReasoning?: PastReasoning; template?: TemplateReasoning; templateRead: boolean; build?: string };
type Probe = { facts: Facts; complete: boolean };
/** definite: an answer that will not change on a retry: the data, or a status that says the server has no such thing. */
type Reply = { ok: boolean; status: number; data: any; definite: boolean } | null;

/**
 * One discovery pass; each request gets `timeoutMs`, and a caller's signal stops them all.
 * `complete` means every request got an answer that will not change on a retry: the data, or a
 * 404/405 for an endpoint the server does not have. A timeout, an auth failure or a 5xx is not.
 */
async function probe(endpoint: Endpoint, model: string, timeoutMs: number, caller?: AbortSignal): Promise<Probe> {
  const headers = providerHeaders(endpoint);
  const root = endpoint.baseUrl.replace(/\/v1$/, "");
  const replies: Reply[] = [];
  const answer = async (url: string, body?: unknown, absent = [404, 405]): Promise<Reply> => {
    let reply: Reply = null;
    try {
      const response = await fetch(url, { method: body ? "POST" : "GET", redirect: "error", headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(caller ? [caller] : [])]) });
      const data = response.ok ? await response.json() : null;
      reply = { ok: response.ok, status: response.status, data, definite: response.ok || absent.includes(response.status) };
      if (!response.ok) await response.body?.cancel().catch(() => {});
    } catch { caller?.throwIfAborted(); }
    replies.push(reply);
    return reply;
  };
  const read = async (url: string, body?: unknown) => (await answer(url, body))?.data ?? null;
  const definite = (reply: Reply) => Boolean(reply?.definite);
  const complete = () => replies.every(definite);
  if (endpoint.type === "anthropic") {
    const data = await read(`${endpoint.baseUrl}/models/${encodeURIComponent(model)}`);
    return { facts: { kind: "anthropic", maxInput: positive(data?.max_input_tokens), maxOutput: positive(data?.max_tokens) }, complete: complete() };
  }
  // An ollama.com URL saved as OpenAI-compatible is still Ollama and reports the same metadata.
  if (isOllamaEndpoint(endpoint)) {
    const data = await read(`${root}/api/show`, { model });
    const supportsImages = Array.isArray(data?.capabilities) && data.capabilities.every((value: unknown) => typeof value === "string")
      ? data.capabilities.includes("vision") : undefined;
    const limits = Object.entries(data?.model_info ?? {}).filter(([key]) => key.endsWith(".context_length")).map(([, value]) => positive(value)).filter((value): value is number => Boolean(value));
    const facts: Facts = { kind: "ollama", showed: Boolean(data), limits, supportsImages, thinking: parseThinking(data?.thinking),
      native: Boolean(data) && !data.remote_model && new URL(root).hostname !== "ollama.com", supportsThinking: data?.capabilities?.includes("thinking") === true };
    if (!limits.length) {
      const running = await read(`${root}/api/ps`);
      facts.running = positive(running?.models?.find?.((item: { name: string; model: string }) => item.name === model || item.model === model || item.name === `${model}:latest`)?.context_length);
    }
    return { facts, complete: complete() };
  }
  const [serverReply, models] = await Promise.all([hostedProtocol(endpoint) ? null : answer(`${root}/props`), read(`${endpoint.baseUrl}/models`)]);
  // Whether the server is a llama.cpp router, for the lanes its requests wait in (lib/models/inferenceAdmission.ts).
  if (definite(serverReply)) noteServerProps(endpoint.baseUrl, serverReply!.data);
  // A router answers /props for itself, with no template and no window. The model's own are in /props?model=<ID>, which a
  // sleeping model answers without loading (NVIDIA PAIR, 2026-12-01: 99 ms, is_sleeping true). Without them the first
  // request to a model whose template wants its system messages first came back as HTTP 500, after the model had loaded,
  // and was sent again. A router that does not know the model there answers 400: that model keeps what the router and
  // the list say, as before. A model the router has not started is not asked at all. The question makes the router
  // load it, this probe does not wait that long (PAIR, 2026-12-02: 2 s spent and nothing learned), and the run's own
  // request loads the model anyway; what its template was known to be stays.
  const router = isRouterProps(serverReply?.data);
  const entry = models?.data?.find?.((item: { id: string }) => item.id === model);
  const ask = router && !isListedUnstarted(entry);
  const propsReply = !router ? serverReply : ask ? await answer(`${root}/props?model=${encodeURIComponent(model)}`, undefined, [400, 404, 405]) : null;
  const own = router && Boolean(propsReply?.ok);
  const props = propsReply?.data ?? serverReply?.data ?? null, template = templateReasoning(props?.chat_template);
  // Only a local template that renders reasoning is asked; a server without /apply-template (older builds) gets "run". So
  // does a router's model: its /apply-template loads a sleeping model before it answers (PAIR: 8 s), longer than this
  // probe waits, so the answer would change with the model's sleep.
  let pastReasoning: PastReasoning | undefined;
  if (!hostedProtocol(endpoint) && isLocalHost(new URL(root).hostname) && rendersReasoning(props?.chat_template)) {
    const rendered = router ? null : await read(`${root}/apply-template`, reasoningProbe);
    pastReasoning = typeof rendered?.prompt === "string" && rendered.prompt.includes(REASONING_PROBE_MARK) ? "all" : "run";
  }
  return { complete: complete(), facts: { kind: "openai", systemFirst: typeof props?.chat_template === "string" && Boolean(props.chat_template), ...(pastReasoning ? { pastReasoning } : {}),
    ...(template ? { template } : {}), templateRead: definite(propsReply), ...(typeof props?.build_info === "string" ? { build: props.build_info } : {}),
    // An answer about the model itself, or a single server's about the model it names.
    supportsImages: typeof props?.modalities?.vision === "boolean" && (own || !props.model_alias || props.model_alias === model)
      ? props.modalities.vision : undefined,
    served: positive(props?.default_generation_settings?.n_ctx), listed: listedContext(entry), ...(router ? { router } : {}) } };
}

/**
 * Whether Low and Medium send this server a thinking budget: what its /props said now or last (lib/models/reasoning.ts
 * knownBudget), and on the app's own llama-server yes while that is unknown, so a probe without an answer in time does not
 * run them without a cap. A build that does not know the field ignores it; one that rejects it gets the request again
 * without it, remembered per server (lib/models/provider.ts).
 */
const sendsBudget = (endpoint: Pick<Endpoint, "baseUrl">): boolean => knownBudget(endpoint.baseUrl) ?? isLocalServerUrl(endpoint.baseUrl);

function fromFacts(endpoint: Endpoint, model: string, facts: Facts, requested: number): ModelContext {
  if (facts.kind === "anthropic") return { limit: Math.min(requested, facts.maxInput ?? requested), maxOutputTokens: facts.maxOutput };
  if (facts.kind === "openai") {
    // A server that did not answer this time keeps what an earlier answer told about its template and build.
    if (facts.templateRead) { rememberTemplate(endpoint, model, facts.template); rememberBuild(endpoint.baseUrl, facts.build); }
    // A router lists no window for a model it has unloaded and cannot be asked for one (NVIDIA PAIR: meta null, no
    // --ctx-size for a model with an automatic window), so a run took the agent setting, 1,000,000, for a model loaded with
    // 185,600 (2026-12-01 18:25). The window the model last reported is nearer; one reloaded smaller still says so in a
    // context rejection, which the run handles.
    const reported = Math.min(facts.served ?? Infinity, facts.listed ?? Infinity), windows = lastWindows(), key = `${endpoint.baseUrl}|${model}`;
    if (Number.isFinite(reported)) windows.set(key, reported);
    const window = Number.isFinite(reported) ? reported : facts.router ? windows.get(key) : undefined;
    return { systemMessagesFirst: facts.systemFirst, supportsImages: facts.supportsImages, limit: Math.min(requested, window ?? requested),
      ...(facts.pastReasoning ? { pastReasoning: facts.pastReasoning } : {}), ...(facts.template ? { template: facts.template } : {}), ...(sendsBudget(endpoint) ? { thinkingBudget: true } : {}) };
  }
  if (facts.showed) rememberThinking(endpoint, model, facts.thinking);
  const levels = facts.thinking ? { thinking: facts.thinking } : {};
  if (facts.limits.length) {
    const limit = Math.min(requested, ...facts.limits);
    return { limit, supportsImages: facts.supportsImages, ...levels, ...(facts.native ? { ollamaContext: limit, supportsThinking: facts.supportsThinking } : {}) };
  }
  return { limit: Math.min(requested, facts.running ?? requested), supportsImages: facts.supportsImages, ...levels };
}

// Cloud facts per connection type, URL and model: a run, each delegated worker and a handoff would otherwise wait
// seconds for the same answers. On globalThis, so saving connections clears the cache every route bundle reads.
const CACHE_MS = 10 * 60_000, RETRY_MS = 60_000;
// A server elsewhere on the network (LAN, Tailscale's 100.64/10) was asked before every run like one on this machine,
// for up to 2 s each time and again for each worker and handoff (audit 2026-10-21: 0.7-14 s before the first request).
// Its window changes only when someone reloads it there, so its facts are kept half a minute; a smaller window than
// they say still comes back as a context rejection, which the run handles. This machine's own server is still asked
// every time: the app reloads it itself.
const NETWORK_CACHE_MS = 30_000;
const isLoopback = (hostname: string) => {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "::1" || host === "localhost" || host.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(host) || host === "0.0.0.0";
};
/** `complete`: the value came from a complete probe. A failed probe is retried after a minute, not on every run. */
type Entry = { value: Facts; until: number; complete: boolean };
/** windows: the window each OpenAI-compatible model last reported, by address and model. */
type FactCache = { generation: number; facts: Map<string, Entry>; pending: Map<string, Promise<Facts>>; windows?: Map<string, number> };
const shared = globalThis as typeof globalThis & { sparkModelFacts?: FactCache };
const factCache = (): FactCache => shared.sparkModelFacts ??= { generation: 0, facts: new Map(), pending: new Map() };
const lastWindows = () => factCache().windows ??= new Map<string, number>();
/** Saving connections forgets every cached answer, including probes still in flight. */
export function clearModelContextCache(): void {
  const cache = factCache();
  cache.generation += 1; cache.facts.clear(); cache.pending.clear(); cache.windows?.clear();
  clearModelListings();
}
function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/**
 * The window a model can use, capped by `requested`, and what the server says about thinking,
 * images and message order. A server on this machine is asked each time within 2 s: its loaded
 * window changes with a reload. One elsewhere on the network gets 2 s and its answers are kept for
 * 30 seconds; a cloud one gets 5 s and 10 minutes. When it does not answer in time, the last
 * complete answers are used.
 */
export async function modelContext(connection: Endpoint, model: string, requested: number, signal?: AbortSignal): Promise<ModelContext> {
  signal?.throwIfAborted();
  // A connection with several addresses is asked at the one that lists the model.
  const endpoint = connection.extraUrls?.length ? await routedEndpoint(connection, model, signal) : connection;
  const host = new URL(endpoint.baseUrl).hostname, network = isLocalHost(host);
  if (network && isLoopback(host)) return fromFacts(endpoint, model, (await probe(endpoint, model, 2000, signal)).facts, requested);
  const cache = factCache(), key = `${endpoint.type}|${endpoint.baseUrl}|${model}`, known = cache.facts.get(key);
  if (known && Date.now() < known.until) return fromFacts(endpoint, model, known.value, requested);
  let pending = cache.pending.get(key);
  if (!pending) {
    const generation = cache.generation;
    // Not tied to one caller's signal: a worker that stops must not fail the probe the others wait for.
    const started: Promise<Facts> = probe(endpoint, model, network ? 2000 : 5000).then(result => {
      const entry: Entry = result.complete ? { value: result.facts, until: Date.now() + (network ? NETWORK_CACHE_MS : CACHE_MS), complete: true }
        : { value: known?.complete ? known.value : result.facts, until: Date.now() + (network ? NETWORK_CACHE_MS : RETRY_MS), complete: Boolean(known?.complete) };
      if (generation === cache.generation) cache.facts.set(key, entry);
      return entry.value;
    }).finally(() => { if (cache.pending.get(key) === started) cache.pending.delete(key); });
    cache.pending.set(key, pending = started);
  }
  return fromFacts(endpoint, model, await untilAborted(pending, signal), requested);
}

/**
 * What the model menu needs to say what each model of a connection really gets (lib/models/reasoningMenu.ts): Ollama's levels a
 * run read, or the built-in ones, and the chat template of a llama.cpp server on this machine or network, read from /props
 * as discovery reads it, for the model it serves, with whether that server caps thinking. No cloud request: the menu asks
 * every minute.
 */
export async function menuThinking(endpoint: Endpoint, models: string[]): Promise<Record<string, ModelThinking> | undefined> {
  const facts: Record<string, ModelThinking> = {};
  if (endpoint.type === "anthropic") return undefined;
  // Several addresses: each is asked about the models it lists, as a run of one of them would ask it.
  if (endpoint.extraUrls?.length) {
    const parts = await Promise.all((await modelsByAddress(endpoint)).map(({ url, models: listed }) => {
      const served = models.filter(model => listed?.some(item => item.id === model));
      return served.length ? menuThinking({ ...endpoint, baseUrl: url, extraUrls: undefined }, served) : undefined;
    }));
    for (const part of parts) Object.assign(facts, part);
    return Object.keys(facts).length ? facts : undefined;
  }
  if (isOllamaEndpoint(endpoint)) {
    for (const model of models) { const levels = knownThinking(endpoint, model) ?? fallbackThinking(model); if (levels) facts[model] = { levels }; }
  } else if (!hostedProtocol(endpoint)) {
    const root = endpoint.baseUrl.replace(/\/v1$/, "");
    if (isLocalHost(new URL(root).hostname)) {
      try {
        const response = await fetch(`${root}/props`, { headers: providerHeaders(endpoint), redirect: "error", signal: AbortSignal.timeout(2000) });
        const props = response.ok ? await response.json() : null;
        if (!response.ok) await response.body?.cancel().catch(() => {});
        // As discovery reads it: an answer or a server without /props says what this build does; a 5xx says nothing.
        const certain = response.ok || response.status === 404 || response.status === 405;
        if (certain) { rememberBuild(endpoint.baseUrl, props?.build_info); noteServerProps(endpoint.baseUrl, props); }
        const template = templateReasoning(props?.chat_template);
        const served = typeof props?.model_alias === "string" && models.includes(props.model_alias) ? props.model_alias : models.length === 1 ? models[0] : undefined;
        if (template && served) rememberTemplate(endpoint, served, template);
      } catch { /* The menu keeps what discovery knew. */ }
    }
    // budget: Low and Medium cap thinking on this server (lib/models/reasoning.ts THINKING_BUDGET), as a run would send them.
    const budget = sendsBudget(endpoint);
    for (const model of models) { const template = knownTemplate(endpoint, model); if (template) facts[model] = { template, ...(budget ? { budget: true } : {}) }; }
  }
  return Object.keys(facts).length ? facts : undefined;
}

/** Recover only explicitly reported context capacities, never an arbitrary token count in an error or the connection's name. */
export function reportedContextLimit(error: unknown): number | undefined {
  const text = providerWords(error);
  const raw = /(?:maximum context length(?: is| of)?|context (?:window|limit)(?: is| of)?)[^\d]{0,20}([\d,]+)/i.exec(text)?.[1]
    ?? /["']?n_ctx["']?\s*[:=]\s*(\d+)/i.exec(text)?.[1];
  return raw ? positive(Number(raw.replaceAll(",", ""))) : undefined;
}
