import { randomUUID } from "node:crypto";
import type { Message, TurnConfig, TurnResult, ToolCall, StreamCallbacks } from "./provider";
import { reasoningFor } from "./reasoning";
import { wait } from "../platform/limits";
import { OutputLimitError } from "../agent/outputBudget";
import { taskModelFetch, reportTaskResponseUsage } from "../team/taskUsageContext";
import { isTaskBudgetError } from "../team/taskCoordinator";
import { InterruptedModelStreamError } from "./interruptedStream";
import { markDispatch, markEnd, markHeaders, markToken, newTurnTelemetry, readOllamaDone, type TurnTelemetry } from "./turnTelemetry";
import { cancelOnAbort } from "../platform/sse";
import { providerRetry, resend, statusOutage, waitForProviderRetry } from "./providerRetry";
import { ModelEndpointError, modelNotOffered, requestNotReceived } from "./modelEndpointError";
import { unreachable } from "./modelOutage";
import { notOfferedError } from "./modelAvailability";

/** Native Ollama supports num_ctx; its OpenAI compatibility endpoint does not. */
export async function streamOllama(messages: Message[], cfg: TurnConfig, options: StreamCallbacks): Promise<TurnResult> {
  const telemetry = options.telemetry ?? newTurnTelemetry();
  telemetry.source = "ollama";
  try { return await streamNative(messages, cfg, options, telemetry); } finally { markEnd(telemetry); }
}

async function streamNative(messages: Message[], cfg: TurnConfig, options: StreamCallbacks, telemetry: TurnTelemetry): Promise<TurnResult> {
  const names = new Map(messages.flatMap(message => (message.tool_calls ?? []).map(call => [call.id, call.function.name] as const)));
  const history = messages.map(message => ({ role: message.role,
    content: Array.isArray(message.content) ? message.content.filter(part => part.type === "text").map(part => part.text).join("\n") : message.content ?? "",
    ...(Array.isArray(message.content) ? { images: message.content.filter(part => part.type === "image_url").map(part => {
      const match = /^data:image\/[^;]+;base64,(.+)$/s.exec(part.image_url.url);
      if (!match) throw new Error("Ollama images must be attached as local image data."); return match[1];
    }) } : {}),
    ...(message.tool_call_id ? { tool_name: names.get(message.tool_call_id) ?? message.name, tool_call_id: message.tool_call_id } : {}),
    ...(message.tool_calls ? { tool_calls: message.tool_calls.map(call => ({ id: call.id, type: "function", function: { name: call.function.name, arguments: JSON.parse(call.function.arguments) } })) } : {}),
  }));
  const reasoning = cfg.supportsThinking ? reasoningFor(cfg).wire : undefined;
  let response: Response | undefined, resent = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    options.signal?.throwIfAborted();
    try {
      response = await taskModelFetch({ purpose: "chat", endpoint: cfg.endpoint.id, model: cfg.model }, `${cfg.endpoint.baseUrl.replace(/\/v1$/, "")}/api/chat`, {
        method: "POST", redirect: "error", signal: options.signal,
        headers: { "content-type": "application/json", ...(cfg.endpoint.apiKey && cfg.endpoint.apiKey !== "not-needed" ? { authorization: `Bearer ${cfg.endpoint.apiKey}` } : {}) },
        body: JSON.stringify({ model: cfg.model, messages: history, stream: true,
          options: { num_ctx: cfg.ollamaContext, num_predict: cfg.maxTokens, temperature: cfg.temperature },
          ...(reasoning?.kind === "think" ? { think: reasoning.value } : {}), ...(options.useTools !== false && options.tools?.length ? { tools: options.tools } : {}) }),
      }, () => markDispatch(telemetry));
    } catch (error) {
      if (isTaskBudgetError(error) || options.signal?.aborted) throw error;
      if (attempt === 2) throw error instanceof TypeError ? unreachable(error, cfg.endpoint) : error;
      await wait(300 * (attempt + 1), options.signal); continue;
    }
    if (response.ok) { markHeaders(telemetry); break; }
    const text = await response.text(), error = text.slice(0, 500);
    // A request the server did not get whole is sent once more, beside the attempts for a busy or failing server.
    if (modelNotOffered(response.status, text)) throw await notOfferedError(cfg.endpoint, cfg.model, options.signal);
    const again = !resent && requestNotReceived(response.status, text);
    const retry = again ? resend(response.status) : [429, 502, 503, 504].includes(response.status) && attempt < 2
      ? providerRetry(response.status, attempt + 1, response.headers.get("retry-after"), text) : undefined;
    if (!retry) throw new ModelEndpointError(`Model endpoint "${cfg.endpoint.label}" returned ${response.status}. ${error}`, error,
      { outage: statusOutage(response.status, text) });
    if (again) { resent = true; attempt--; }
    await waitForProviderRetry(retry, cfg.endpoint.id, cfg.model, options.signal, options.onRetryWait);
  }
  if (!response?.ok || !response.body) throw new Error("Ollama returned no stream.");
  const result: TurnResult = { content: "", reasoning: "", toolCalls: [], promptTokens: 0, completionTokens: 0, generatedChars: 0, finishReason: "", servedModel: "", telemetry };
  // Stop ends a silent stream too (cancelOnAbort): the pending read ends as done and the abort is thrown.
  const reader = response.body.getReader(), detach = cancelOnAbort(reader, options.signal), decoder = new TextDecoder(); let buffer = "";
  const accept = (line: string) => {
    if (line.length > 4 * 1024 * 1024) throw new Error("Ollama stream frame too large.");
    if (!line.trim()) return;
    const data = JSON.parse(line);
    if (data.error) throw new InterruptedModelStreamError(result, "error", String(data.error));
    if (typeof data.model === "string") result.servedModel = data.model;
    if (typeof data.message?.content === "string") { if (data.message.content) markToken(telemetry, "content"); result.content += data.message.content; result.generatedChars += data.message.content.length; options.onDelta(data.message.content); }
    if (typeof data.message?.thinking === "string") { if (data.message.thinking) markToken(telemetry, "reasoning"); result.reasoning += data.message.thinking; result.generatedChars += data.message.thinking.length; options.onThinking(data.message.thinking); }
    for (const call of data.message?.tool_calls ?? []) {
      markToken(telemetry, "tool");
      if (result.toolCalls.length >= 32) throw new InterruptedModelStreamError(result, "tool_batch");
      const args = JSON.stringify(call.function?.arguments ?? {});
      if (args.length > 3 * 1024 * 1024) throw new Error("Tool arguments exceed the 3 MiB limit.");
      result.toolCalls.push({ id: call.id || `call_${randomUUID()}`, type: "function", function: { name: String(call.function?.name ?? ""), arguments: args } } as ToolCall);
      options.onToolArguments?.(result.toolCalls.length - 1, String(call.function?.name ?? ""), args, true);
    }
    if (data.done) { readOllamaDone(telemetry, data); result.finishReason = data.done_reason || "stop"; result.promptTokens = data.prompt_eval_count || 0; result.completionTokens = data.eval_count || 0; reportTaskResponseUsage(response!, { promptTokens: data.prompt_eval_count, completionTokens: data.eval_count }); }
  };
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      let part: ReadableStreamReadResult<Uint8Array>;
      try { part = await reader.read(); }
      catch { options.signal?.throwIfAborted(); throw new InterruptedModelStreamError(result, "disconnected"); }
      buffer += part.done ? decoder.decode() : decoder.decode(part.value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) { accept(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1); }
      if (buffer.length > 4 * 1024 * 1024) throw new Error("Ollama stream frame too large.");
      // A cancelled read can leave half a line; the abort is the outcome, not a parse error.
      if (part.done) { options.signal?.throwIfAborted(); accept(buffer); break; }
    }
  } finally { detach(); await reader.cancel().catch(() => {}); }
  options.signal?.throwIfAborted();
  if (!result.finishReason) throw new InterruptedModelStreamError({ ...result, toolCalls: [] });
  if (result.finishReason === "length" && result.toolCalls.length) throw new OutputLimitError(result, cfg.maxTokens);
  return result;
}
