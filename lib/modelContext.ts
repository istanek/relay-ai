import type { Endpoint } from "./provider";
import { providerHeaders, hostedProtocol, isOllamaEndpoint } from "./providerProtocol";
import { parseThinking, rememberThinking, type ThinkingLevels } from "./reasoning";

export type ModelContext = { limit: number; maxOutputTokens?: number; ollamaContext?: number; supportsThinking?: boolean; supportsImages?: boolean; systemMessagesFirst?: boolean; thinking?: ThinkingLevels };
const positive = (value: unknown): number | undefined => typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
export async function modelContext(endpoint: Endpoint, model: string, requested: number, signal?: AbortSignal): Promise<ModelContext> {
  const headers = providerHeaders(endpoint);
  const root = endpoint.baseUrl.replace(/\/v1$/, "");
  const read = async (url: string, body?: unknown) => {
    try {
      const response = await fetch(url, { method: body ? "POST" : "GET", redirect: "error", headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.any([AbortSignal.timeout(2000), ...(signal ? [signal] : [])]) });
      return response.ok ? await response.json() : null;
    } catch { signal?.throwIfAborted(); return null; }
  };
  if (endpoint.type === "anthropic") {
    const data = await read(`${endpoint.baseUrl}/models/${encodeURIComponent(model)}`);
    return { limit: Math.min(requested, positive(data?.max_input_tokens) ?? requested), maxOutputTokens: positive(data?.max_tokens) };
  }
  // An ollama.com URL saved as OpenAI-compatible is still Ollama and reports the same metadata.
  if (isOllamaEndpoint(endpoint)) {
    const data = await read(`${root}/api/show`, { model });
    const supportsImages = Array.isArray(data?.capabilities) && data.capabilities.every((value: unknown) => typeof value === "string")
      ? data.capabilities.includes("vision") : undefined;
    const thinking = parseThinking(data?.thinking);
    if (data) rememberThinking(endpoint, model, thinking);
    const levels = thinking ? { thinking } : {};
    const limits = Object.entries(data?.model_info ?? {}).filter(([key]) => key.endsWith(".context_length")).map(([, value]) => positive(value)).filter((value): value is number => Boolean(value));
    if (limits.length) {
      const limit = Math.min(requested, ...limits);
      return { limit, supportsImages, ...levels, ...(!data.remote_model && new URL(root).hostname !== "ollama.com" ? { ollamaContext: limit, supportsThinking: data.capabilities?.includes("thinking") === true } : {}) };
    }
    const running = await read(`${root}/api/ps`);
    const loaded = running?.models?.find((item: { name: string; model: string }) => item.name === model || item.model === model || item.name === `${model}:latest`);
    return { limit: Math.min(requested, positive(loaded?.context_length) ?? requested), supportsImages, ...levels };
  }
  const [props, models] = await Promise.all([hostedProtocol(endpoint) ? null : read(`${root}/props`), read(`${endpoint.baseUrl}/models`)]);
  const entry = models?.data?.find((item: { id: string }) => item.id === model);
  const supportsImages = typeof props?.modalities?.vision === "boolean"
    && (!props.model_alias || props.model_alias === model) ? props.modalities.vision : undefined;
  return { systemMessagesFirst: typeof props?.chat_template === "string" && Boolean(props.chat_template), supportsImages,
    limit: Math.min(requested, positive(props?.default_generation_settings?.n_ctx) ?? requested,
    positive(entry?.context_length) ?? positive(entry?.max_model_len) ?? positive(entry?.meta?.n_ctx_train) ?? requested) };
}

/** Recover only explicitly reported context capacities, never an arbitrary token count in an error. */
export function reportedContextLimit(error: unknown): number | undefined {
  const text = String(error);
  const raw = /(?:maximum context length(?: is| of)?|context (?:window|limit)(?: is| of)?)[^\d]{0,20}([\d,]+)/i.exec(text)?.[1]
    ?? /["']?n_ctx["']?\s*[:=]\s*(\d+)/i.exec(text)?.[1];
  return raw ? positive(Number(raw.replaceAll(",", ""))) : undefined;
}
