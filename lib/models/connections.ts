import { readConfig, envKey, type Endpoint } from "./provider";
import { validateApiKey } from "../security/credentials";
import { savedKeyUnopened } from "../security/secretStore";
import type { ConnectionSettings } from "../types";
import { imageGenerationPath } from "../tools/imageGeneration";
import { isReasoningChoice, type ReasoningChoice } from "./reasoning";
import { legacyRequested, legacyWindow, localServerConnection } from "./localModelConnection";
import { searchKeyRejection } from "../tools/search";

/** A saved key, as opposed to nothing or the placeholder of a connection without one ("not-needed", lib/models/localModelConnection.ts). */
export const hasKey = (key?: string) => Boolean(key && key !== "not-needed");
export function connectionSettings(): ConnectionSettings {
  const endpoints = readConfig().endpoints, local = localServerConnection(endpoints)?.id, legacy = legacyWindow(), requested = legacyRequested(), rejected = searchKeyRejection();
  return {
    endpoints: endpoints.map(({ apiKey, ...endpoint }) => {
      const contextTokens = Number(process.env[envKey(endpoint.id, "CONTEXT_TOKENS")]) || null;
      // The local connection's field sets the window llama-server starts with. Until it holds a value, LLAMA_MAX_CTX does, so the field shows it,
      // raised to the smallest window the agent works in, so saving any setting stores a window the save accepts.
      const fromLegacy = endpoint.id === local && !contextTokens && legacy !== null;
      return { ...endpoint, model: endpoint.model || "", contextTokens: fromLegacy ? legacy : contextTokens, keyConfigured: hasKey(apiKey), reasoning: endpoint.reasoning ?? "auto",
        ...(endpoint.id === local ? { localServer: true } : {}), ...(fromLegacy ? { contextFrom: "LLAMA_MAX_CTX" as const } : {}),
        ...(fromLegacy && requested !== null && requested !== legacy ? { contextRequested: requested } : {}) };
    }),
    defaultModel: readConfig().defaultModel,
    ollamaDiscovery: process.env.OLLAMA_LAN_DISCOVERY !== "false",
    searchProvider: (["duckduckgo", "brave", "searxng", "google", "google-cse", "ollama"].includes(process.env.SEARCH_PROVIDER || "") ? process.env.SEARCH_PROVIDER : "duckduckgo") as ConnectionSettings["searchProvider"],
    ollamaSearchKeyConfigured: hasKey(process.env.SEARCH_OLLAMA_KEY?.trim()),
    ...(rejected ? { searchKeyRejected: rejected } : {}),
    googleKeyConfigured: hasKey(process.env.SEARCH_GOOGLE_KEY), googleSearchEngineId: process.env.SEARCH_GOOGLE_CX || "",
    serperKeyConfigured: hasKey(process.env.SEARCH_SERPER_KEY),
    searxngUrl: process.env.SEARCH_SEARXNG_URL || "", braveKeyConfigured: hasKey(process.env.SEARCH_BRAVE_KEY),
    xSearchEndpoint: process.env.X_SEARCH_ENDPOINT || "", xSearchModel: process.env.X_SEARCH_MODEL || "xai/xai/grok-4.6",
    xApiBotId: process.env.X_SEARCH_BOT_ID || "", xApiTokenConfigured: hasKey(process.env.X_SEARCH_BEARER_TOKEN?.trim()),
    imageEndpoint: process.env.IMAGE_GENERATOR_ENDPOINT || "", imageModel: process.env.IMAGE_GENERATOR_MODEL || "openai/openai/gpt-image-2",
    imagePath: process.env.IMAGE_GENERATOR_PATH || "/images/generations", imageSize: process.env.IMAGE_GENERATOR_SIZE || "1024x1024",
    imageAlwaysUse: process.env.IMAGE_GENERATOR_ALWAYS_USE === "true",
  };
}

function configText(value: unknown, label: string, max = 512): string {
  if (typeof value !== "string" || value.length > max || /[\r\n\0#$'"`\\]/.test(value)) throw new Error(`${label} contains unsupported characters or is too long.`);
  return value.trim();
}
function baseUrl(value: unknown): string {
  const raw = configText(value, "Server URL", 2048);
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Enter a full server URL, including http:// or https://."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("Use an HTTP(S) server URL without credentials, query parameters or fragments.");
  return raw.replace(/\/+$/, "");
}

/** At most this many further addresses: a router's ports, not a list of servers. */
const MAX_EXTRA_URLS = 4;
/** The further addresses of a draft: blank lines dropped, each a server URL, none repeated. */
function extraUrls(value: unknown, type: unknown, first: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("Further server URLs must be a list.");
  const urls = [...new Set(value.filter(item => typeof item !== "string" || item.trim()).map(baseUrl))].filter(url => url !== first);
  if (urls.length && type === "anthropic") throw new Error("Further server URLs need an Ollama or OpenAI-compatible connection.");
  if (urls.length > MAX_EXTRA_URLS) throw new Error(`A connection takes up to ${MAX_EXTRA_URLS} further server URLs.`);
  // LLM_<ID>_EXTRA_URLS separates them with spaces (lib/models/provider.ts).
  if (urls.some(url => /\s/.test(url))) throw new Error("A server URL cannot contain spaces.");
  return urls;
}
const origins = (urls: string[]) => urls.map(url => new URL(url).origin);

export function resolveConnectionDraft(value: unknown): Endpoint & { contextTokens: number | null; reasoning: ReasoningChoice } {
  if (!value || typeof value !== "object") throw new Error("Invalid model connection.");
  const draft = value as Record<string, unknown>;
  const id = configText(draft.id, "Connection ID", 64);
  if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(id)) throw new Error("Connection IDs must start with a letter and contain only letters, numbers, hyphens or underscores.");
  const label = configText(draft.label, "Connection name", 100);
  if (!label) throw new Error("Give each connection a name.");
  if (!["openai", "ollama", "anthropic"].includes(String(draft.type))) throw new Error("Choose Ollama, Anthropic or an OpenAI-compatible server.");
  const url = baseUrl(draft.baseUrl), extra = extraUrls(draft.extraUrls, draft.type, url);
  const previous = readConfig().endpoints.find(endpoint => endpoint.id === id);
  const key = draft.apiKey === undefined ? "" : validateApiKey(draft.apiKey);
  if (key && draft.removeKey === true) throw new Error("Choose either replacing or removing the key.");
  // A saved key this start could not open (lib/security/secretStore.ts) is kept by a save, so it must not follow the connection to another server either.
  const unopened = savedKeyUnopened(envKey(id, "KEY"));
  // The key goes to every address of the connection, so a further address on another server is a changed address too.
  const moved = (from: Endpoint) => {
    const known = origins([from.baseUrl, ...(from.extraUrls ?? [])]);
    return origins([url, ...extra]).some(origin => !known.includes(origin));
  };
  if (previous && (hasKey(previous.apiKey) || unopened) && moved(previous) && !key && draft.removeKey !== true) {
    throw new Error(unopened ? "The server address changed, and this connection's saved key could not be opened at this start. Enter the key again, or change the address after a start that opens it."
      : "The server address changed. Enter the key again or remove it before using the new server.");
  }
  const contextTokens = draft.contextTokens ?? null;
  if (contextTokens !== null && (!Number.isInteger(contextTokens) || Number(contextTokens) < 4096 || Number(contextTokens) > 1000000)) throw new Error("Endpoint context must be 4,096–1,000,000 tokens, or empty for the default.");
  const reasoning = draft.reasoning === undefined || draft.reasoning === "" ? "auto" : draft.reasoning;
  if (!isReasoningChoice(reasoning)) throw new Error("Choose a reasoning level: Auto, Off, Low, Medium, High or Max.");
  // Claude runs without extended thinking in this app, so its setting is always Auto.
  return { id, label, baseUrl: url, type: draft.type as Endpoint["type"], contextTokens: contextTokens as number | null, reasoning: draft.type === "anthropic" ? "auto" : reasoning,
    model: configText(draft.model ?? "", "Model ID"), ...(extra.length ? { extraUrls: extra } : {}),
    apiKey: draft.removeKey === true ? "" : key || (hasKey(previous?.apiKey) ? previous!.apiKey : "") };
}

/** Resolve an unsaved search key without changing the active configuration. */
export function resolveOllamaSearchKey(draft: Pick<ConnectionSettings, "ollamaSearchApiKey" | "removeOllamaSearchKey">): string {
  const key = draft.ollamaSearchApiKey === undefined ? "" : validateApiKey(draft.ollamaSearchApiKey);
  if (key && draft.removeOllamaSearchKey === true) throw new Error("Choose either replacing or removing the Ollama search key.");
  return draft.removeOllamaSearchKey === true ? "" : key || process.env.SEARCH_OLLAMA_KEY?.trim() || "";
}

// X issues app-only tokens that can contain percent escapes. Keep them exactly as issued.
function xApiToken(draft: ConnectionSettings): string {
  const value = draft.xApiBearerToken ?? "";
  if (typeof value !== "string") throw new Error("Enter the X API Bearer Token as text.");
  const token = value.trim().replace(/^Bearer\s+/i, "");
  if (draft.removeXApiToken === true) {
    if (token) throw new Error("Choose either replacing or removing the X API token.");
    return "";
  }
  if (!token) return process.env.X_SEARCH_BEARER_TOKEN || "";
  if (token.length > 4096 || !/^(?:[A-Za-z0-9._~+\/=-]|%[0-9a-f]{2})+$/i.test(token) || /^xai-|^not-needed$|^bearer$/i.test(token)) {
    throw new Error("Use the app-only Bearer Token from X Developer Console → Keys & Tokens.");
  }
  return token;
}

/**
 * Validate the complete draft before touching either the file or running config. `cleared` collects the keys the user
 * removed (Remove saved key, a removed connection), so saveConfigValues blanks those and only those when a saved key
 * could not be opened at this start (lib/security/secretStore.ts).
 */
export function connectionConfigValues(value: unknown, cleared?: Set<string>): Record<string, string> {
  if (!value || typeof value !== "object") throw new Error("Invalid connections settings.");
  const draft = value as ConnectionSettings;
  if (!Array.isArray(draft.endpoints) || !draft.endpoints.length || draft.endpoints.length > 16) throw new Error("Configure between 1 and 16 model connections.");
  const endpoints = draft.endpoints.map(resolveConnectionDraft);
  if (new Set(endpoints.map(endpoint => envKey(endpoint.id, "URL"))).size !== endpoints.length) throw new Error("Each connection needs a unique ID.");
  const values: Record<string, string> = {}, removed = new Set<string>();
  // Clear removed entries too, so old secrets cannot reappear through a fallback file.
  for (const previous of readConfig().endpoints) {
    if (endpoints.some(endpoint => endpoint.id === previous.id)) continue;
    for (const suffix of ["URL", "EXTRA_URLS", "TYPE", "LABEL", "KEY", "CONTEXT_TOKENS", "MODEL", "REASONING"]) values[envKey(previous.id, suffix)] = "";
    removed.add(envKey(previous.id, "KEY"));
  }
  endpoints.forEach((endpoint, index) => { if ((draft.endpoints[index] as { removeKey?: unknown }).removeKey === true) removed.add(envKey(endpoint.id, "KEY")); });
  if (draft.removeOllamaSearchKey === true) removed.add("SEARCH_OLLAMA_KEY");
  if (draft.removeBraveKey) removed.add("SEARCH_BRAVE_KEY");
  if (draft.removeSerperKey) removed.add("SEARCH_SERPER_KEY");
  if (draft.removeGoogleKey) removed.add("SEARCH_GOOGLE_KEY");
  if (draft.removeXApiToken === true) removed.add("X_SEARCH_BEARER_TOKEN");
  // Entered now, or saved in the encrypted store that this start could not open and not removed: a save keeps it.
  const keySet = (name: string) => hasKey(values[name]) || (!values[name] && !removed.has(name) && savedKeyUnopened(name));
  for (const endpoint of endpoints) {
    Object.assign(values, { [envKey(endpoint.id, "URL")]: endpoint.baseUrl, [envKey(endpoint.id, "LABEL")]: endpoint.label,
      [envKey(endpoint.id, "TYPE")]: endpoint.type, [envKey(endpoint.id, "KEY")]: endpoint.apiKey,
      [envKey(endpoint.id, "MODEL")]: endpoint.model || "", [envKey(endpoint.id, "EXTRA_URLS")]: (endpoint.extraUrls ?? []).join(" "),
      [envKey(endpoint.id, "CONTEXT_TOKENS")]: endpoint.contextTokens === null ? "" : String(endpoint.contextTokens),
      [envKey(endpoint.id, "REASONING")]: endpoint.reasoning === "auto" ? "" : endpoint.reasoning });
  }
  values.LLM_ENDPOINTS = endpoints.map(endpoint => endpoint.id).join(",");
  // The local connection's window, which the field showed from LLAMA_MAX_CTX while it was empty, is saved with the
  // connection, and this version reads it there first (lib/models/localWindow.ts). LLAMA_MAX_CTX stays an exact copy for older
  // versions (main before 3722db3, the installed 1.0.6), which start the local model from it alone and without it would
  // use the whole Agent window; an empty field, which follows the Agent setting there too, clears it. Always written,
  // so a fallback file cannot bring back another value.
  const local = localServerConnection(endpoints);
  if (local) { const window = endpoints.find(endpoint => endpoint.id === local.id)!.contextTokens; values.LLAMA_MAX_CTX = window === null ? "" : String(window); }
  values.LLM_MODEL = configText(draft.defaultModel, "Default model");
  values.OLLAMA_LAN_DISCOVERY = draft.ollamaDiscovery === false ? "false" : "true";
  // The single-endpoint form has now been migrated, including its key.
  values.LLM_API_KEY = "";
  if (!["duckduckgo", "brave", "searxng", "google", "google-cse", "ollama"].includes(draft.searchProvider)) throw new Error("Unknown search provider.");
  values.SEARCH_PROVIDER = draft.searchProvider;
  values.SEARCH_OLLAMA_KEY = resolveOllamaSearchKey(draft);
  if (draft.searchProvider === "ollama" && !keySet("SEARCH_OLLAMA_KEY")) throw new Error("Enter an Ollama API key for web search, or select another search provider.");
  values.SEARCH_SEARXNG_URL = draft.searxngUrl ? baseUrl(draft.searxngUrl) : "";
  values.SEARCH_BRAVE_KEY = draft.removeBraveKey ? "" : (draft.braveApiKey ? validateApiKey(draft.braveApiKey) : process.env.SEARCH_BRAVE_KEY || "");
  if (draft.removeSerperKey && draft.serperApiKey) throw new Error("Choose either replacing or removing the Serper key.");
  values.SEARCH_SERPER_KEY = draft.removeSerperKey ? "" : (draft.serperApiKey ? validateApiKey(draft.serperApiKey) : process.env.SEARCH_SERPER_KEY || "");
  if (draft.searchProvider === "google" && !keySet("SEARCH_SERPER_KEY")) throw new Error("Enter a Serper API key to search Google, or select another search provider.");
  if (draft.removeGoogleKey && draft.googleApiKey) throw new Error("Choose either replacing or removing the Google key.");
  values.SEARCH_GOOGLE_KEY = draft.removeGoogleKey ? "" : (draft.googleApiKey ? validateApiKey(draft.googleApiKey) : process.env.SEARCH_GOOGLE_KEY || "");
  values.SEARCH_GOOGLE_CX = configText(draft.googleSearchEngineId ?? process.env.SEARCH_GOOGLE_CX ?? "", "Search engine ID", 256);
  if (draft.searchProvider === "google-cse" && (!keySet("SEARCH_GOOGLE_KEY") || !values.SEARCH_GOOGLE_CX)) throw new Error("Google Custom Search requires an API key and Search engine ID (cx).");
  if (draft.searchProvider === "brave" && !keySet("SEARCH_BRAVE_KEY")) throw new Error("Enter the Brave Search API key.");
  if (draft.searchProvider === "searxng" && !values.SEARCH_SEARXNG_URL) throw new Error("Enter the SearXNG server URL.");
  values.X_SEARCH_ENDPOINT = configText(draft.xSearchEndpoint ?? "", "X Search connection", 64);
  values.X_SEARCH_MODEL = configText(draft.xSearchModel || "xai/xai/grok-4.6", "X Search model");
  values.X_SEARCH_BEARER_TOKEN = xApiToken(draft);
  values.X_SEARCH_BOT_ID = draft.removeXApiToken === true ? "" : configText(draft.xApiBotId ?? process.env.X_SEARCH_BOT_ID ?? "", "X API agent", 128);
  if (values.X_SEARCH_BOT_ID && !keySet("X_SEARCH_BEARER_TOKEN")) throw new Error("Enter the X API Bearer Token or disable direct X access.");
  if (draft.xApiBearerToken && !values.X_SEARCH_BOT_ID) throw new Error("Choose an agent for direct X API access.");
  if (values.X_SEARCH_BEARER_TOKEN && endpoints.some(endpoint => endpoint.apiKey === values.X_SEARCH_BEARER_TOKEN)) {
    throw new Error("Remove the X Bearer Token from model connections. Only the X API field should hold it.");
  }
  if (values.X_SEARCH_ENDPOINT && !endpoints.some(endpoint => endpoint.id === values.X_SEARCH_ENDPOINT)) throw new Error("Select an existing connection for X Search, or disable it.");
  if (endpoints.find(endpoint => endpoint.id === values.X_SEARCH_ENDPOINT)?.type === "anthropic") throw new Error("X Search requires an xAI-compatible connection, not the Anthropic Messages API.");
  values.IMAGE_GENERATOR_ENDPOINT = configText(draft.imageEndpoint ?? process.env.IMAGE_GENERATOR_ENDPOINT ?? "", "Image generator connection", 64);
  values.IMAGE_GENERATOR_MODEL = configText(draft.imageModel || process.env.IMAGE_GENERATOR_MODEL || "openai/openai/gpt-image-2", "Image model");
  values.IMAGE_GENERATOR_PATH = imageGenerationPath(draft.imagePath || process.env.IMAGE_GENERATOR_PATH || "/images/generations");
  values.IMAGE_GENERATOR_SIZE = configText(draft.imageSize || process.env.IMAGE_GENERATOR_SIZE || "1024x1024", "Image size", 32);
  if (draft.imageAlwaysUse !== undefined && typeof draft.imageAlwaysUse !== "boolean") throw new Error("Image generation preference must be a checkbox value.");
  values.IMAGE_GENERATOR_ALWAYS_USE = String(draft.imageAlwaysUse ?? (process.env.IMAGE_GENERATOR_ALWAYS_USE === "true"));
  if (!["1024x1024", "1536x1024", "1024x1536", "auto"].includes(values.IMAGE_GENERATOR_SIZE)) throw new Error("Choose a supported image size.");
  if (values.IMAGE_GENERATOR_ENDPOINT && !endpoints.some(endpoint => endpoint.id === values.IMAGE_GENERATOR_ENDPOINT)) throw new Error("Select an existing image generator connection, or disable it.");
  if (endpoints.find(endpoint => endpoint.id === values.IMAGE_GENERATOR_ENDPOINT)?.type === "anthropic") throw new Error("Image generation requires an Images API connection, not the Anthropic Messages API.");
  for (const name of removed) cleared?.add(name);
  return values;
}
