import { saveConfigValues } from "../security/credentials";
import { envKey, readConfig, type Endpoint } from "./provider";
import { harnessSettings } from "../storage/harnessSettings";
import { boundedNumber } from "../platform/limits";
import { minimumLocalWindow } from "./localWindowMinimum";

export const llamaPort = () => Number(process.env.LLAMA_PORT ?? 8080);
export const llamaBaseUrl = () => `http://127.0.0.1:${llamaPort()}/v1`;

function normalizedUrl(value: string) {
  const url = new URL(value);
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return url.href.replace(/\/+$/, "");
}
const sameServer = (a: string, b: string) => { try { return normalizedUrl(a) === normalizedUrl(b); } catch { return false; } };
/** Whether an address is the llama-server this app starts (LLAMA_PORT on loopback). */
export const isLocalServerUrl = (baseUrl: string): boolean => sameServer(baseUrl, llamaBaseUrl());

/** The connection that talks to the llama-server this app starts, if one exists. */
export function localServerConnection(endpoints: Endpoint[] = readConfig().endpoints): Endpoint | undefined {
  return endpoints.find(endpoint => endpoint.type === "openai" && isLocalServerUrl(endpoint.baseUrl));
}

/** LLAMA_MAX_CTX from config.env as written, in the connection's range: it set the launch window before the local
 * connection did, and older versions of the app still read it (lib/models/connections.ts keeps it equal to the connection's). */
export function legacyRequested(): number | null {
  const raw = process.env.LLAMA_MAX_CTX?.trim();
  return raw && Number.isFinite(Number(raw)) && Number(raw) > 0 ? boundedNumber(raw, 0, 4096, 1000000) : null;
}

/** The window LLAMA_MAX_CTX asks for, never below the smallest one the agent works in: an old small value would leave
 * every request too small and, shown in the connection's field, fail every settings save. */
export function legacyWindow(): number | null {
  const requested = legacyRequested();
  return requested === null ? null : Math.max(requested, minimumLocalWindow());
}

/**
 * The inputs of the local server window (lib/models/localWindow.ts): the local connection's saved window,
 * read like contextLimit() reads it, LLAMA_MAX_CTX and the Agent setting.
 */
export function localWindowSetting(): { setting: number | null; legacy: number | null; legacyRequested?: number; agent: number } {
  const connection = localServerConnection(), raw = connection ? process.env[envKey(connection.id, "CONTEXT_TOKENS")] : undefined;
  const setting = raw && Number.isFinite(Number(raw)) ? boundedNumber(raw, 0, 4096, 1000000) : null;
  const requested = legacyRequested(), legacy = legacyWindow();
  return { setting, legacy, ...(requested !== null && requested !== legacy ? { legacyRequested: requested } : {}), agent: harnessSettings().contextTokens };
}

/** A successfully loaded model must also be reachable through the model picker. */
export function ensureLocalModelConnection(baseUrl: string, runtime: "llama" | "vllm" = "llama"): Endpoint {
  const endpoints = readConfig().endpoints;
  const existing = endpoints.find(endpoint => endpoint.type === "openai" && normalizedUrl(endpoint.baseUrl) === normalizedUrl(baseUrl));
  if (existing) return existing;
  if (endpoints.length >= 16) throw new Error("The model is loaded, but Connections already has 16 entries. Update one to the local llama.cpp address or remove an unused connection, then reload the model.");

  const configuredIds = (process.env.LLM_ENDPOINTS ?? "").split(",").map(id => id.trim()).filter(Boolean);
  const ids = configuredIds.length ? configuredIds : endpoints.map(endpoint => endpoint.id);
  const usedKeys = new Set(ids.map(id => envKey(id, "URL")));
  let id = `local_${runtime}`;
  for (let suffix = 2; usedKeys.has(envKey(id, "URL")); suffix++) id = `local_${runtime}_${suffix}`;
  const endpoint: Endpoint = { id, label: runtime === "vllm" ? "Local · vLLM" : "Local · llama.cpp", baseUrl, type: "openai", apiKey: "not-needed", model: "" };
  const values: Record<string, string> = { LLM_ENDPOINTS: [...ids, id].join(",") };
  // Switching from the single-endpoint defaults must preserve that connection,
  // including its credentials, rather than silently replacing Ollama or a cloud API.
  for (const item of [...(configuredIds.length ? [] : endpoints), endpoint]) {
    Object.assign(values, {
      [envKey(item.id, "URL")]: item.baseUrl,
      [envKey(item.id, "LABEL")]: item.label,
      [envKey(item.id, "TYPE")]: item.type,
      [envKey(item.id, "KEY")]: item.apiKey,
      [envKey(item.id, "MODEL")]: item.model || "",
    });
  }
  // Do not inherit a removed connection's context override or Reasoning choice when reusing its ID.
  values[envKey(id, "CONTEXT_TOKENS")] = "";
  values[envKey(id, "REASONING")] = "";
  try { saveConfigValues(values); }
  catch { throw new Error(`The model is loaded, but its connection could not be saved. Add an OpenAI-compatible connection for ${baseUrl} in Settings > Connections.`); }
  return endpoint;
}
