import { portableEndpoint } from "./portableFixer";
import { hostedProtocol, isOllamaEndpoint, providerHeaders } from "../models/providerProtocol";
import { maskKnownSecrets } from "../security/secretValues";
import { cancelOnAbort } from "../platform/sse";

export type PortableProbeStatus = "ok" | "invalid_key" | "unavailable" | "model_missing"
  | "timeout" | "invalid_response" | "rejected" | "cancelled";
export type PortableProbeResult = { status: PortableProbeStatus; message: string; model: string; latencyMs: number };

const MAX_RESPONSE_BYTES = 32 * 1024;
const TIMEOUT_MS = 30_000;
const OUTPUT_TOKENS = 64;
const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;
const nonempty = (value: unknown) => typeof value === "string" && value.trim().length > 0;
const positive = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0;

/** Consume at most a small diagnostic body, including error bodies. Never expose provider text. */
async function boundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Probe response too large.");
  }
  if (!response.body) throw new Error("No probe response body.");
  const reader = response.body.getReader(), detach = cancelOnAbort(reader, signal);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new Error("Probe response too large.");
      chunks.push(part.value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally {
    detach();
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function missingModel(data: unknown): boolean {
  const value = record(data), error = value?.error;
  const details = record(error);
  const code = typeof details?.code === "string" ? details.code.toLowerCase() : "";
  if (["model_not_found", "model_not_available", "unknown_model", "invalid_model"].includes(code)) return true;
  const message = typeof error === "string" ? error : typeof details?.message === "string" ? details.message : "";
  // A generic 404 can mean a wrong URL/protocol, so require explicit model evidence.
  return /\bmodel\b.{0,400}\b(?:not found|does not exist|not available|not supported|unknown)\b/i.test(message)
    || /\b(?:unknown|invalid|unsupported) model\b/i.test(message)
    || details?.type === "not_found_error" && /^model\s*:/i.test(message);
}

function generatedReply(data: unknown, protocol: "openai" | "ollama" | "anthropic"): boolean {
  const value = record(data);
  if (!value || value.error) return false;
  if (protocol === "anthropic") {
    return value.type === "message" && value.role === "assistant" && typeof value.stop_reason === "string"
      && (Array.isArray(value.content) && value.content.some(block => nonempty(record(block)?.text) || nonempty(record(block)?.thinking))
        || positive(record(value.usage)?.output_tokens));
  }
  if (protocol === "ollama") {
    const message = record(value.message);
    return value.done === true && message?.role === "assistant"
      && (nonempty(message.content) || nonempty(message.thinking) || positive(value.eval_count));
  }
  const choice = Array.isArray(value.choices) ? record(value.choices[0]) : undefined;
  const message = record(choice?.message);
  return message?.role === "assistant" && nonempty(choice?.finish_reason)
    && (nonempty(message.content) || nonempty(message.reasoning_content) || positive(record(value.usage)?.completion_tokens));
}

/** One bounded inference with saved server-side credentials. No tools, history, retries or settings writes. */
export async function testPortableConnection(caller?: AbortSignal): Promise<PortableProbeResult> {
  // Fail before networking when the saved connection is missing or locked.
  const endpoint = portableEndpoint();
  const model = endpoint.model!;
  const started = performance.now();
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  const result = (status: PortableProbeStatus, message: string): PortableProbeResult => ({
    status, message, model: maskKnownSecrets(model), latencyMs: Math.max(0, Math.round(performance.now() - started)),
  });
  const aborted = () => caller?.aborted
    ? result("cancelled", "Connection test cancelled.")
    : result("timeout", "The server did not finish the test within 30 seconds. Check that it is running and try again.");
  const protocol = endpoint.type === "anthropic" ? "anthropic" : isOllamaEndpoint(endpoint) ? "ollama" : "openai";
  const messages = [{ role: "user", content: "Reply with OK." }];
  const url = protocol === "ollama" ? `${endpoint.baseUrl.replace(/\/v1$/, "")}/api/chat`
    : `${endpoint.baseUrl}/${protocol === "anthropic" ? "messages" : "chat/completions"}`;
  const body = { model, messages, stream: false,
    ...(protocol === "ollama" ? { options: { num_predict: OUTPUT_TOKENS } }
      : protocol === "openai" && hostedProtocol(endpoint) === "openai" ? { max_completion_tokens: OUTPUT_TOKENS }
        : { max_tokens: OUTPUT_TOKENS }),
  };
  let response: Response;
  try {
    signal.throwIfAborted();
    response = await fetch(url, { method: "POST", redirect: "error", signal,
      headers: { "content-type": "application/json", ...providerHeaders(endpoint) }, body: JSON.stringify(body) });
  } catch {
    return signal.aborted ? aborted()
      : result("unavailable", "Could not reach the server. Check the saved URL, network connection and whether the server is running.");
  }
  if (signal.aborted) { void response.body?.cancel().catch(() => {}); return aborted(); }
  // These statuses are sufficient evidence without reading a potentially hostile body.
  if (response.status === 401 || response.status === 403) {
    void response.body?.cancel().catch(() => {});
    return result("invalid_key", "The server rejected the API key or its access permissions. Check the saved key and account access.");
  }
  if (response.status === 429 || response.status >= 500) {
    void response.body?.cancel().catch(() => {});
    return result("unavailable", response.status === 429 ? "The server is rate limiting requests. Wait briefly and try again."
      : "The server is unavailable or could not serve the model. Check the server and try again.");
  }
  let data: unknown;
  try { data = await boundedJson(response, signal); }
  catch {
    if (signal.aborted) return aborted();
    return result(response.ok ? "invalid_response" : "rejected", response.ok
      ? "The server returned an invalid test response. Check the saved server URL and protocol."
      : "The server rejected the test. Check the saved URL, protocol and model.");
  }
  if (missingModel(data)) return result("model_missing", "The selected model is not available on this server. Check the saved model ID and server configuration.");
  if (!response.ok) return result("rejected", "The server rejected the test. Check the saved URL, protocol and model.");
  if (!generatedReply(data, protocol)) return result("invalid_response", "The server answered, but did not return a valid model completion. Check the saved protocol and model.");
  return result("ok", "Connection works. The selected model responded to the test request.");
}
