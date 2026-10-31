import { isLocalServerUrl } from "./localModelConnection";
import { localModelChanging } from "./localModels";
import type { Endpoint } from "./provider";
import { providerHeaders } from "./providerProtocol";
import { cancelOnAbort } from "./sse";

export const LOCAL_MODEL_PREFLIGHT_MS = 2500;
const MAX_MODEL_LIST_BYTES = 64 * 1024;

export class LocalModelNotReadyError extends Error {
  readonly code = "local_model_not_ready";
  constructor(model: string, owner: string, reason: string) {
    super(`${owner ? `${owner}'s local model` : "The local model"} "${model}" is not ready: ${reason} Open Settings > Local models, load the selected model, and try again once it is running. The task was not sent to this model; do not retry workers until the model is ready.`);
    this.name = "LocalModelNotReadyError";
  }
}

async function modelList(response: Response, signal: AbortSignal): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > MAX_MODEL_LIST_BYTES || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Invalid model list.");
  }
  const reader = response.body.getReader(), detach = cancelOnAbort(reader, signal), chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > MAX_MODEL_LIST_BYTES) throw new Error("Invalid model list.");
      chunks.push(part.value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { detach(); void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

/** A bounded, non-generating check before reserving a task/worker. Only the
 * app's exact managed local address is probed; no loading, discovery or retries.
 * A separately started server at that address is fine if it serves this model. */
export async function assertLocalModelReady(endpoint: Endpoint, model: string, signal?: AbortSignal, owner = ""): Promise<void> {
  signal?.throwIfAborted();
  if (endpoint.type !== "openai" || !isLocalServerUrl(endpoint.baseUrl)) return;
  const refuse = (reason: string) => new LocalModelNotReadyError(model, owner, reason);
  if (localModelChanging(endpoint.baseUrl)) throw refuse("the server is loading or stopping.");
  const bounded = signal ? AbortSignal.any([signal, AbortSignal.timeout(LOCAL_MODEL_PREFLIGHT_MS)]) : AbortSignal.timeout(LOCAL_MODEL_PREFLIGHT_MS);
  try {
    const response = await fetch(`${endpoint.baseUrl.replace(/\/+$/, "")}/models`, { headers: providerHeaders(endpoint), redirect: "error", signal: bounded });
    if (!response.ok) { void response.body?.cancel().catch(() => {}); throw refuse(`the server returned HTTP ${response.status}.`); }
    const data = await modelList(response, bounded) as { data?: unknown } | null;
    if (!Array.isArray(data?.data) || !data.data.some(item => item && typeof item === "object" && "id" in item && item.id === model)) {
      throw refuse("the server does not list the selected model.");
    }
    signal?.throwIfAborted();
    if (localModelChanging(endpoint.baseUrl)) throw refuse("the server is loading or stopping.");
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof LocalModelNotReadyError) throw error;
    throw refuse(bounded.aborted ? "the server did not respond in time." : "the server is stopped, unreachable, or returned an invalid model list.");
  }
}
