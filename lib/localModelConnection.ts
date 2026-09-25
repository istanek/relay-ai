import { saveConfigValues } from "./credentials";
import { envKey, readConfig, type Endpoint } from "./provider";

function normalizedUrl(value: string) {
  const url = new URL(value);
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return url.href.replace(/\/+$/, "");
}

/** A successfully loaded model must also be reachable through the model picker. */
export function ensureLocalModelConnection(baseUrl: string): Endpoint {
  const endpoints = readConfig().endpoints;
  const existing = endpoints.find(endpoint => endpoint.type === "openai" && normalizedUrl(endpoint.baseUrl) === normalizedUrl(baseUrl));
  if (existing) return existing;
  if (endpoints.length >= 16) throw new Error("The model is loaded, but Connections already has 16 entries. Update one to the local llama.cpp address or remove an unused connection, then reload the model.");

  const configuredIds = (process.env.LLM_ENDPOINTS ?? "").split(",").map(id => id.trim()).filter(Boolean);
  const ids = configuredIds.length ? configuredIds : endpoints.map(endpoint => endpoint.id);
  const usedKeys = new Set(ids.map(id => envKey(id, "URL")));
  let id = "local_llama";
  for (let suffix = 2; usedKeys.has(envKey(id, "URL")); suffix++) id = `local_llama_${suffix}`;
  const endpoint: Endpoint = { id, label: "Local · llama.cpp", baseUrl, type: "openai", apiKey: "not-needed", model: "" };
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
