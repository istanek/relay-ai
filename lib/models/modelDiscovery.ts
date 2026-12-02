import { errorCode } from "../platform/log";
import type { Endpoint } from "./provider";
import type { EndpointModels } from "../types";
import { providerHeaders } from "./providerProtocol";
/**
 * The kiosk's health route already did this call - auth header, four second
 * timeout - and then took `data.data[0].id` and threw the rest away, because
 * one endpoint serving one model was all it needed. Keeping the list is the
 * whole of the server half.
 *
 * `seen`: called with what each address answered to /models, for a caller that reads more of that answer than the
 * names. The connection test reads each model's window from it; asking the server a second time for that sent two
 * requests for one press of Test connection.
 */
export async function listModels(endpoint: Endpoint, timeoutMs = 4000, seen?: (list: unknown) => void): Promise<EndpointModels> {
  if (!endpoint.extraUrls?.length || endpoint.type === "anthropic") return listAddress(endpoint, timeoutMs, seen);
  // A router with its models on several ports (NVIDIA PAIR): one list of what every address serves. An address that
  // does not answer is left out while another one lists models, since a port whose engine is switched off is no fault
  // of the connection; `skipped` names it for the connection test.
  const results = await Promise.all([endpoint.baseUrl, ...endpoint.extraUrls].map(baseUrl => listAddress({ ...endpoint, baseUrl }, timeoutMs, seen)));
  const models = [...new Set(results.flatMap(result => result.models))];
  const skipped = models.length ? results.filter(result => !result.models.length).map(result => result.baseUrl) : [];
  return { ...results[0], models, error: models.length ? null : results[0].error, ...(skipped.length ? { skipped } : {}) };
}

/** What the server at the connection's address lists. */
async function listAddress(endpoint: Endpoint, timeoutMs: number, seen?: (list: unknown) => void): Promise<EndpointModels> {
  const base: Omit<EndpointModels, "models" | "error"> = {
    id: endpoint.id,
    label: endpoint.label,
    type: endpoint.type,
    baseUrl: endpoint.baseUrl,
  };

  const headers = providerHeaders(endpoint);

  try {
    if (endpoint.type === "anthropic") {
      const models = new Set<string>();
      const cursors = new Set<string>();
      let cursor = "";
      for (let page = 0; page < 10; page++) {
        const params = new URLSearchParams({ limit: "100", ...(cursor ? { after_id: cursor } : {}) });
        const response = await fetch(`${endpoint.baseUrl}/models?${params}`, { headers, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
        if (!response.ok) { await response.body?.cancel(); throw new Error(`Endpoint returned ${response.status}.`); }
        const data = await response.json();
        if (!Array.isArray(data.data)) throw new Error("Claude returned an invalid model list.");
        for (const entry of data.data) if (typeof entry?.id === "string" && entry.id) models.add(entry.id);
        if (!data.has_more) return { ...base, models: [...models], error: models.size ? null : "Reachable, but serving no models." };
        if (typeof data.last_id !== "string" || !data.last_id || cursors.has(data.last_id)) throw new Error("Claude returned an invalid model page cursor.");
        cursor = data.last_id; cursors.add(cursor);
      }
      return { ...base, models: [...models], error: "Showing the first 1,000 models. Set an exact model ID for any other model." };
    }
    const response = await fetch(`${endpoint.baseUrl}/models`, {
      headers, redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.ok) {
      const data = await response.json().catch(() => null);
      seen?.(data);
      const models = Array.isArray(data?.data)
        ? data.data.map((entry: { id?: string }) => String(entry?.id ?? "")).filter(Boolean)
        : [];
      if (models.length) return { ...base, models, error: null };
    }

    // Something answered but listed nothing. Ollama has a native side that
    // sometimes knows about tags the OpenAI shim has not been asked for.
    if (endpoint.type === "ollama") {
      const native = await listOllamaTags(endpoint, headers, timeoutMs);
      if (native.length) return { ...base, models: native, error: null };
    }

    return {
      ...base,
      models: [],
      error: response.ok
        ? "Reachable, but serving no models."
        : `Endpoint returned ${response.status}.`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error), code = errorCode(error);
    return {
      ...base,
      models: [],
      error: /timeout|abort/i.test(message) ? `No answer within ${timeoutMs / 1000} seconds.` : code ? `${message} (${code})` : message,
    };
  }
}

/** Ollama's own list, one level up from the /v1 shim. */
async function listOllamaTags(endpoint: Endpoint, headers: Record<string, string>, timeoutMs: number) {
  const root = endpoint.baseUrl.replace(/\/v1$/, "");
  try {
    const response = await fetch(`${root}/api/tags`, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return [];
    const data = await response.json().catch(() => null);
    return Array.isArray(data?.models)
      ? data.models.map((entry: { name?: string }) => String(entry?.name ?? "")).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}
