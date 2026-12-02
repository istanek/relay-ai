import { ModelEndpointError, ModelNotOfferedError, modelNotOffered } from "./modelEndpointError";
import { isLocalHost } from "./localHost";
import { isRouterProps, noteServerProps } from "./serverRole";

/**
 * The connection fields this module reads, declared here rather than imported from ./provider, which imports this module:
 * a leaf keeps it out of the import cycle the architecture ratchet counts (tests/architecture-budget.test.mjs).
 */
type Endpoint = { id: string; label: string; baseUrl: string; extraUrls?: string[]; type: string; apiKey: string; model?: string };

/**
 * Every address of a connection: its Base URL, then the further ones of a router that serves its models on several ports.
 * NVIDIA PAIR gives each engine a port (TensorFold, llama.cpp, Ollama) and each port lists and serves only its own models,
 * so one connection names them all and each request goes to the address that lists its model (routedEndpoint).
 */
export const connectionUrls = (endpoint: Pick<Endpoint, "baseUrl" | "extraUrls">): string[] => [endpoint.baseUrl, ...(endpoint.extraUrls ?? [])];

/** One entry of a connection's /models: the context its server loaded it with and whether it is asleep (llama.cpp under NVIDIA PAIR). */
export type ListedModel = { id: string; context?: number; sleeping?: boolean };
const positive = (value: unknown): number | undefined => typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;

/**
 * The window a /models entry reports. TensorFold and vLLM say context_length or max_model_len; llama.cpp says the window
 * it loaded in meta.n_ctx, and only n_ctx_train, what the model was trained for, when it does not. The loaded one is the
 * limit: a Qwen3.8 loaded at 65,536 tokens was run with the 1,000,000 of the agent setting (run mx4hp8kfvop0hl).
 * A llama.cpp router lists no meta for a model it has not loaded (NVIDIA PAIR after a start: meta null), but it does list
 * the arguments it will start the model with, and --ctx-size among them is the window the model then reports (PAIR,
 * 2026-12-02: --ctx-size 131072, n_ctx 131072 once loaded). PAIR lists both for a model on this machine: context_length
 * 1048576, what the model was trained for, and the 131072 it runs with. The smaller is the limit.
 */
export function listedContext(entry: unknown): number | undefined {
  const item = entry as { context_length?: unknown; max_model_len?: unknown; meta?: { n_ctx?: unknown; n_ctx_train?: unknown };
    status?: { args?: unknown } } | null;
  // What the server runs the model with, or will; and what it says the model can take, which is all TensorFold and vLLM say.
  const running = positive(item?.meta?.n_ctx) ?? launchContext(item?.status?.args);
  const declared = positive(item?.context_length) ?? positive(item?.max_model_len);
  if (running !== undefined && declared !== undefined) return Math.min(running, declared);
  return running ?? declared ?? positive(item?.meta?.n_ctx_train);
}

/** --ctx-size (-c) of a model server's launch arguments. Not when it starts with several slots: each may get a share of it. */
function launchContext(args: unknown): number | undefined {
  if (!Array.isArray(args) || !args.every(item => typeof item === "string")) return undefined;
  const value = (...names: string[]) => { const at = args.findIndex(item => names.includes(item)); return at < 0 ? undefined : Number(args[at + 1]); };
  const slots = value("--parallel", "-np");
  return slots !== undefined && slots !== 1 ? undefined : positive(value("--ctx-size", "-c"));
}

/**
 * Whether the model must load before it answers. A llama.cpp router lists status.value "sleeping" for a model it put to
 * sleep after its idle time, "unloaded" for one it has not started (NVIDIA PAIR after a start, or after it made room for
 * another model) and "loading" while it starts: in each case the next request waits for the model, a minute or more.
 */
export function isListedSleeping(entry: unknown): boolean {
  return listedStatus(entry) === "sleeping" || isListedUnstarted(entry);
}
/**
 * Whether the router has not started the model's server yet. A sleeping model's server runs and answers questions about
 * the model without loading it; an unstarted one has to be started first, so any question to it makes the router load
 * the model (NVIDIA PAIR, 2026-12-02: /props?model= for two unloaded models loaded both).
 */
export function isListedUnstarted(entry: unknown): boolean {
  const value = listedStatus(entry);
  return value === "unloaded" || value === "loading";
}
function listedStatus(entry: unknown): unknown {
  const status = (entry as { status?: { value?: unknown } | string } | null)?.status;
  return typeof status === "string" ? status : status?.value;
}

export function parseListedModels(data: unknown): ListedModel[] {
  const entries = (data as { data?: unknown } | null)?.data;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap(entry => {
    const id = typeof entry?.id === "string" ? entry.id : "";
    if (!id) return [];
    const context = listedContext(entry);
    return [{ id, ...(context ? { context } : {}), ...(isListedSleeping(entry) ? { sleeping: true } : {}) }];
  });
}

/** What a connection offers, kept briefly: every run, Continue and worker would otherwise ask again. */
export const LISTING_CACHE_MS = 30_000;
/** servesLoaded: what servesLoadedModel found, asked once for as long as the list is kept. */
type Listing = { until: number; models: ListedModel[] | null; servesLoaded?: boolean };
type ListingCache = { generation: number; listed: Map<string, Listing>; pending: Map<string, Promise<ListedModel[] | null>> };
const shared = globalThis as typeof globalThis & { sparkModelListings?: ListingCache };
const cache = () => shared.sparkModelListings ??= { generation: 0, listed: new Map(), pending: new Map() };
const listings = () => cache().listed;
const listingKey = (endpoint: Endpoint) => `${endpoint.baseUrl}|${endpoint.apiKey.length}`;
/** Saving connections, or a changed address, forgets what was listed, and what a request still under way will answer. */
export function clearModelListings(): void {
  const all = cache();
  all.generation += 1; all.listed.clear(); all.pending.clear();
}

/** One request for a connection's list; never rejects. */
async function requestListing(endpoint: Endpoint): Promise<ListedModel[] | null> {
  try {
    // An OpenAI-compatible or Ollama connection, so the header lib/models/providerProtocol.ts providerHeaders sends them.
    const response = await fetch(`${endpoint.baseUrl}/models`, { headers: { authorization: `Bearer ${endpoint.apiKey}` }, redirect: "error",
      signal: AbortSignal.timeout(3000) });
    if (!response.ok) { await response.body?.cancel().catch(() => {}); return null; }
    const parsed = parseListedModels(await response.json().catch(() => null));
    return parsed.length ? parsed : null;
  } catch { return null; }
}

/**
 * The models a connection lists, or null when that could not be read in time (unreachable, an error status, a list
 * that is not one): the callers then do not judge, and the request goes out as it did before. A connection with several
 * addresses lists what each of them does, in their order; an address that cannot be read is left out, and the answer is
 * null only when none can.
 */
export async function connectionModels(endpoint: Endpoint, signal?: AbortSignal, now = Date.now()): Promise<ListedModel[] | null> {
  if (endpoint.type === "anthropic") return null;
  if (!endpoint.extraUrls?.length) return addressModels(endpoint, signal, now);
  const lists = (await modelsByAddress(endpoint, signal, now)).flatMap(item => item.models ? [item.models] : []);
  if (!lists.length) return null;
  const seen = new Set<string>();
  return lists.flat().filter(item => !seen.has(item.id) && Boolean(seen.add(item.id)));
}

/** What each address of the connection lists, in the connection's order; null for an address that could not be read. */
export async function modelsByAddress(endpoint: Endpoint, signal?: AbortSignal, now = Date.now()): Promise<{ url: string; models: ListedModel[] | null }[]> {
  if (endpoint.type === "anthropic") return [{ url: endpoint.baseUrl, models: null }];
  return Promise.all(connectionUrls(endpoint).map(async url => ({ url, models: await addressModels({ ...endpoint, baseUrl: url }, signal, now) })));
}

/**
 * The connection at the address that lists the model. The other addresses stay on the copy, so what it lists, and what
 * an error names, is still the whole connection. Unchanged when the connection has one address or none of them lists
 * the model: the connection's own Model ID, lists that could not be read, a model nobody offers, which the check before
 * sending and the server's own answer then say.
 */
export async function routedEndpoint<T extends Endpoint>(endpoint: T, model: string, signal?: AbortSignal): Promise<T> {
  if (!endpoint.extraUrls?.length || endpoint.type === "anthropic") return endpoint;
  const url = (await modelsByAddress(endpoint, signal)).find(item => item.models?.some(listed => sameModel(listed.id, model)))?.url;
  if (!url || url === endpoint.baseUrl) return endpoint;
  return { ...endpoint, baseUrl: url, extraUrls: connectionUrls(endpoint).filter(item => item !== url) };
}

/**
 * What the server at the connection's address lists. Callers that ask at the same time share one request, which is not
 * tied to any one caller's signal: a run that stops must not fail the others.
 */
async function addressModels(endpoint: Endpoint, signal?: AbortSignal, now = Date.now()): Promise<ListedModel[] | null> {
  signal?.throwIfAborted();
  const all = cache(), key = listingKey(endpoint), known = all.listed.get(key);
  if (known && now < known.until) return known.models;
  let pending = all.pending.get(key);
  if (!pending) {
    const generation = all.generation;
    const started: Promise<ListedModel[] | null> = requestListing(endpoint).then(models => {
      if (generation === all.generation) all.listed.set(key, { until: Date.now() + LISTING_CACHE_MS, models });
      return models;
    }).finally(() => { if (all.pending.get(key) === started) all.pending.delete(key); });
    all.pending.set(key, pending = started);
  }
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** A request woke the model: what was listed for the next half minute no longer says it sleeps. */
export function markModelAwake(endpoint: Endpoint, model: string): void {
  for (const url of connectionUrls(endpoint)) {
    for (const item of listings().get(listingKey({ ...endpoint, baseUrl: url }))?.models ?? []) if (sameModel(item.id, model)) delete item.sleeping;
  }
}

/** Ollama lists a model with its tag; a bare name means :latest. */
const sameModel = (listed: string, wanted: string) => listed === wanted || listed === `${wanted}:latest`;

/**
 * Whether the connection offers the model, judged from its list. Not judged, so offered: a manual Model ID of the
 * connection ("A manual model ID stays available even if the server does not list it"), a list that could not be read,
 * an Anthropic connection, and a llama.cpp server with one model (servesLoadedModel). A connection with several
 * addresses is a router by its setting, so its lists are exact; while one of its addresses cannot be read, a model the
 * others do not list may be that one's, and is not judged either.
 */
export async function modelOffered(endpoint: Endpoint, model: string, signal?: AbortSignal):
  Promise<{ offered: boolean; available: string[]; listed?: ListedModel }> {
  if (model === endpoint.model) return { offered: true, available: [] };
  const models = await connectionModels(endpoint, signal);
  if (!models) return { offered: true, available: [] };
  const listed = models.find(item => sameModel(item.id, model));
  if (!listed && await unjudged(endpoint, models, signal)) return { offered: true, available: [] };
  return { offered: Boolean(listed), available: models.map(item => item.id), ...(listed ? { listed } : {}) };
}

/** Why a model missing from the list is still not refused: see modelOffered. */
async function unjudged(endpoint: Endpoint, models: ListedModel[], signal?: AbortSignal): Promise<boolean> {
  if (endpoint.extraUrls?.length) return (await modelsByAddress(endpoint, signal)).some(item => !item.models);
  return models.length === 1 && servesLoadedModel(endpoint, signal);
}

/**
 * A llama.cpp server started with one model answers a request for any model ID with the model it loaded, and lists that
 * one under the name it was started with. It is told apart from a router with a single model by its /props, which only
 * a llama.cpp server answers, and which says "role":"router" when that server is a router of its own models (the
 * llama.cpp port of NVIDIA PAIR with one model installed). A router (also PAIR's TensorFold port, vLLM) rejects an
 * unknown ID, and that rejection is read when it comes (modelNotOffered).
 */
async function servesLoadedModel(endpoint: Endpoint, signal?: AbortSignal): Promise<boolean> {
  const entry = listings().get(listingKey(endpoint));
  if (entry?.servesLoaded !== undefined) return entry.servesLoaded;
  const answered = await ownModelProps(endpoint, signal);
  if (entry) entry.servesLoaded = answered;
  return answered;
}
/** Whether /props is a server's answer about the one model it loaded, and not a router's about itself. */
async function ownModelProps(endpoint: Endpoint, signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(`${endpoint.baseUrl.replace(/\/v1$/, "")}/props`, { headers: { authorization: `Bearer ${endpoint.apiKey}` }, redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(2000), ...(signal ? [signal] : [])]) });
    const props: unknown = response.ok ? await response.json().catch(() => null) : null;
    if (!response.ok) await response.body?.cancel().catch(() => {});
    if (response.ok || response.status === 404 || response.status === 405) noteServerProps(endpoint.baseUrl, props);
    return response.ok && !isRouterProps(props);
  } catch { signal?.throwIfAborted(); return false; }
}

/** The connection as an error names it: with every address it has. */
const named = (endpoint: Endpoint) => ({ label: endpoint.label, baseUrl: connectionUrls(endpoint).join(", ") });

/** The error for a rejection that said the model is not offered (modelNotOffered), with what the connection does list. */
export async function notOfferedError(endpoint: Endpoint, model: string, signal?: AbortSignal): Promise<ModelNotOfferedError> {
  const listed = await connectionModels(endpoint, signal).catch(() => null);
  return new ModelNotOfferedError(named(endpoint), model, listed?.map(item => item.id) ?? []);
}

/**
 * A rejection of the model endpoint ("Model endpoint "X" returned 502. ...", lib/models/provider.ts) that said the model is
 * not offered, as ModelNotOfferedError; any other error unchanged.
 */
export async function notOfferedFrom(error: unknown, endpoint: Endpoint, model: string, signal?: AbortSignal): Promise<unknown> {
  if (!(error instanceof ModelEndpointError) || error instanceof ModelNotOfferedError) return error;
  const status = Number(/ returned (\d{3})\./.exec(error.message)?.[1]);
  return status && modelNotOffered(status, error.detail) ? notOfferedError(endpoint, model, signal) : error;
}

/** The model's entry in the connection's list: its window and whether it sleeps. The connection's own Model ID is looked up like any other. */
export async function listedModel(endpoint: Endpoint, model: string, signal?: AbortSignal): Promise<ListedModel | undefined> {
  return (await connectionModels(endpoint, signal))?.find(item => sameModel(item.id, model));
}

/** Throws ModelNotOfferedError before anything is sent. */
export async function assertModelOffered(endpoint: Endpoint, model: string, signal?: AbortSignal): Promise<void> {
  const result = await modelOffered(endpoint, model, signal);
  if (!result.offered) throw new ModelNotOfferedError(named(endpoint), model, result.available);
}

/**
 * The check before a run or Continue sends anything, for a server on this machine or network: a router there (NVIDIA
 * PAIR) lists exactly what it routes. A hosted gateway also accepts aliases and routing suffixes its /models does not
 * list, so there the rejection is read when it comes (modelNotOffered) and nothing is refused beforehand.
 */
export async function assertLocalModelOffered(endpoint: Endpoint, model: string, signal?: AbortSignal): Promise<void> {
  if (connectionUrls(endpoint).every(url => isLocalHost(new URL(url).hostname))) await assertModelOffered(endpoint, model, signal);
}

/**
 * Whether a router on this machine or network lists the model as asleep, so that its next request waits for it to load
 * (lib/models/provider.ts). A hosted service is not asked: its list is large and says nothing of the kind.
 */
export async function listedAsleep(endpoint: Endpoint, model: string, signal?: AbortSignal): Promise<boolean> {
  if (endpoint.type === "anthropic" || !isLocalHost(new URL(endpoint.baseUrl).hostname)) return false;
  return listedModel(endpoint, model, signal).then(listed => listed?.sleeping === true, () => false);
}

/** The other connections that offer the model, for Continue to propose. */
type Offering = { id: string; label: string; baseUrl: string };
export async function connectionsOffering(endpoints: Endpoint[], model: string, except: string, signal?: AbortSignal): Promise<Offering[]> {
  const others = endpoints.filter(endpoint => endpoint.id !== except && endpoint.type !== "anthropic");
  const found = await Promise.all(others.map(async endpoint => {
    const models = await connectionModels(endpoint, signal).catch(() => null);
    return models?.some(item => sameModel(item.id, model)) ? { id: endpoint.id, label: endpoint.label, baseUrl: endpoint.baseUrl } : null;
  }));
  return found.filter((item): item is Offering => item !== null);
}

/**
 * The models a connection or a bot is set to that the connection's list does not contain, for the warning after the address
 * changed or the test succeeded. The connection's own Model ID is manual and is never warned about.
 */
export function missingModels(listed: string[], wanted: { name: string; model: string }[], manual = ""): { name: string; model: string }[] {
  if (!listed.length) return [];
  return wanted.filter(item => item.model && item.model !== manual && !listed.some(id => sameModel(id, item.model)));
}
