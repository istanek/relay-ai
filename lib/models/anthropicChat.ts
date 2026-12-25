import type { Endpoint, Message, ToolCall, TurnConfig, TurnResult, StreamCallbacks } from "./provider";
import { providerHeaders } from "./providerProtocol";
import type { ToolDefinition } from "../tools/toolTypes";
import { wait } from "../platform/limits";
import { providerRetry, resend, statusOutage, waitForProviderRetry, type ProviderRetryObserver } from "./providerRetry";
import { unreachable } from "./modelOutage";
import { sseData } from "../platform/sse";
import { OutputLimitError } from "../agent/outputBudget";
import { ModelEndpointError, requestNotReceived } from "./modelEndpointError";
import { InterruptedModelStreamError, readUntilDisconnected } from "./interruptedStream";
import { taskModelFetch, reportTaskResponseUsage } from "../team/taskUsageContext";
import { isTaskBudgetError } from "../team/taskCoordinator";
import { markDispatch, markEnd, markHeaders, markToken, newTurnTelemetry, readAnthropicUsage, type TurnTelemetry } from "./turnTelemetry";

type Block = Record<string, unknown> & { type: string };

function contentBlocks(content: Message["content"]): Block[] {
  if (!Array.isArray(content)) return content ? [{ type: "text", text: content }] : [];
  return content.flatMap<Block>(part => {
    if (part.type === "text") return part.text ? [{ type: "text", text: part.text }] : [];
    const url = part.image_url.url;
    const data = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(url);
    if (data) return [{ type: "image", source: { type: "base64", media_type: data[1], data: data[2] } }];
    if (/^https?:\/\//.test(url)) return [{ type: "image", source: { type: "url", url } }];
    throw new Error("Claude images must be PNG, JPEG, GIF or WebP attachments, or HTTP(S) image URLs.");
  });
}

/** Convert the durable common history, including parallel tool result groups. */
function history(messages: Message[]) {
  const system: Block[] = [];
  const turns: { role: "user" | "assistant"; content: Block[] }[] = [];
  for (const message of messages) {
    if (message.role === "system") { system.push(...contentBlocks(message.content)); continue; }
    const role = message.role === "assistant" ? "assistant" : "user";
    const content = message.role === "tool"
      ? [{ type: "tool_result", tool_use_id: message.tool_call_id, content: contentBlocks(message.content) }]
      : [...contentBlocks(message.content), ...(message.tool_calls ?? []).map(call => ({
        type: "tool_use", id: call.id, name: call.function.name, input: JSON.parse(call.function.arguments || "{}"),
      }))];
    if (!content.length) continue;
    const last = turns.at(-1);
    if (last?.role === role) last.content.push(...content);
    else turns.push({ role, content });
  }
  return { ...(system.length ? { system } : {}), messages: turns };
}

async function request(messages: Message[], cfg: TurnConfig, stream: boolean, signal?: AbortSignal, tools?: ToolDefinition[], telemetry?: TurnTelemetry, retryObserver?: ProviderRetryObserver) {
  const body = JSON.stringify({ model: cfg.model, max_tokens: cfg.maxTokens, stream, ...history(messages),
    // Extended thinking needs signed native blocks persisted across tool rounds.
    // Keep this adapter in standard mode until that separate capability is supported.
    thinking: { type: "disabled" },
    ...(tools?.length ? { tools: tools.map(({ function: tool }) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })) } : {}),
  });
  let resent = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    signal?.throwIfAborted();
    let response: Response;
    try {
      response = await taskModelFetch({ purpose: stream ? "chat" : "auxiliary", endpoint: cfg.endpoint.id, model: cfg.model }, `${cfg.endpoint.baseUrl}/messages`, { method: "POST", redirect: "error", signal,
        headers: { "content-type": "application/json", ...providerHeaders(cfg.endpoint) }, body }, () => { if (telemetry) markDispatch(telemetry); });
    } catch (error) {
      if (isTaskBudgetError(error)) throw error;
      signal?.throwIfAborted();
      if (attempt === 2) throw error instanceof TypeError ? unreachable(error, cfg.endpoint) : error;
      await wait(300 * (attempt + 1), signal); continue;
    }
    if (response.ok && response.body) { if (telemetry) markHeaders(telemetry); return response; }
    const text = await response.text(), detail = text.replaceAll(cfg.endpoint.apiKey, "[redacted]").slice(0, 500);
    if ([429, 500, 502, 503, 504, 529].includes(response.status) && attempt < 2) {
      const retry = providerRetry(response.status, attempt + 1, response.headers.get("retry-after"), text);
      if (retry) { await waitForProviderRetry(retry, cfg.endpoint.id, cfg.model, signal, retryObserver); continue; }
    }
    // The server did not get the request whole: the same request once more, beside the attempts above.
    if (!resent && requestNotReceived(response.status, text)) {
      resent = true; attempt--; await waitForProviderRetry(resend(response.status), cfg.endpoint.id, cfg.model, signal, retryObserver); continue;
    }
    // In the OpenAI-compatible path's words, so the run's banner names the connection and hides Continue for a refused
    // key (lib/review/reviewPresentation.ts failureNotice; review 2026-10-21).
    throw new ModelEndpointError(`Model endpoint "${cfg.endpoint.label}" returned ${response.status}. ${detail}`, detail,
      { outage: statusOutage(response.status, text) });
  }
  throw new Error("Anthropic returned no response.");
}

type PartialBlock = { type: string; call?: ToolCall; json: string; input: unknown; closed: boolean };
const usageTokens = (usage: Record<string, number> | undefined) => usage
  ? (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0) : 0;

export async function streamAnthropic(messages: Message[], cfg: TurnConfig, options: StreamCallbacks): Promise<TurnResult> {
  const telemetry = options.telemetry ?? newTurnTelemetry();
  telemetry.source = "anthropic";
  try { return await streamMessages(messages, cfg, options, telemetry); } finally { markEnd(telemetry); }
}

async function streamMessages(messages: Message[], cfg: TurnConfig, options: StreamCallbacks, telemetry: TurnTelemetry): Promise<TurnResult> {
  const response = await request(messages, cfg, true, options.signal, options.useTools === false ? undefined : options.tools, telemetry, options.onRetryWait);
  const result: TurnResult = { content: "", reasoning: "", toolCalls: [], promptTokens: 0, completionTokens: 0, generatedChars: 0, finishReason: "", servedModel: "", telemetry };
  const blocks = new Map<number, PartialBlock>();
  let stopped = false, started = false, broken = false, toolCount = 0;
  const appendText = (text: string) => { if (text) markToken(telemetry, "content"); result.content += text; result.generatedChars += text.length; options.onDelta(text); };
  for await (const payload of readUntilDisconnected(sseData(response.body!, options.signal), options.signal, () => { broken = true; })) {
    options.signal?.throwIfAborted();
    if (payload.length > 4 * 1024 * 1024) throw new Error("Anthropic stream frame too large.");
    const event = JSON.parse(payload);
    if (event.type === "error") throw new InterruptedModelStreamError(result, "error", `Anthropic stream error: ${String(event.error?.message ?? event.error?.type ?? "unknown error").replaceAll(cfg.endpoint.apiKey, "[redacted]").slice(0, 500)}`);
    if (event.type === "message_start") {
      if (started) throw new Error("Anthropic sent a duplicate message start.");
      started = true;
      result.servedModel = event.message?.model || cfg.model;
      result.promptTokens = usageTokens(event.message?.usage);
      result.completionTokens = event.message?.usage?.output_tokens ?? 0;
      readAnthropicUsage(telemetry, event.message?.usage);
      if (event.message?.usage) reportTaskResponseUsage(response, { promptTokens: event.message.usage.input_tokens !== undefined ? usageTokens(event.message.usage) : undefined, completionTokens: event.message.usage.output_tokens });
    } else if (event.type === "content_block_start") {
      const block = event.content_block;
      if (!started || !Number.isInteger(event.index) || event.index < 0 || event.index >= 128 || blocks.has(event.index)) throw new Error("Invalid Anthropic content block index.");
      const partial: PartialBlock = { type: block?.type, json: "", input: block?.input ?? {}, closed: false };
      if (block?.type === "tool_use") {
        if (++toolCount > 32) throw new InterruptedModelStreamError(result, "tool_batch");
        if (!block.id || !block.name) throw new Error("Anthropic tool call has no ID or name.");
        partial.call = { id: block.id, type: "function", function: { name: block.name, arguments: "" } };
      } else if (block?.type !== "text") {
        // Fail before executing actions rather than silently lose signed/unknown blocks.
        throw new Error(`Unsupported Anthropic content block: ${String(block?.type)}.`);
      }
      blocks.set(event.index, partial);
      if (block.type === "text" && block.text) appendText(block.text);
    } else if (event.type === "content_block_delta") {
      const block = blocks.get(event.index), delta = event.delta;
      if (!block || block.closed) throw new Error("Anthropic delta has no open content block.");
      if (delta?.type === "text_delta" && block.type === "text" && typeof delta.text === "string") appendText(delta.text);
      else if (delta?.type === "input_json_delta" && block.call && typeof delta.partial_json === "string") {
        markToken(telemetry, "tool");
        block.json += delta.partial_json; result.generatedChars += delta.partial_json.length;
        if (block.json.length > 3 * 1024 * 1024) throw new Error("Tool arguments exceed the 3 MiB limit.");
        options.onToolArguments?.(event.index, block.call.function.name, block.json);
      } else if (delta?.type !== "citations_delta") throw new Error("Unsupported Anthropic content delta.");
    } else if (event.type === "content_block_stop") {
      const block = blocks.get(event.index);
      if (!block || block.closed) throw new Error("Anthropic stopped an unknown content block.");
      block.closed = true;
      if (block.call) options.onToolArguments?.(event.index, block.call.function.name, block.json || JSON.stringify(block.input), true);
    } else if (event.type === "message_delta") {
      const reason = event.delta?.stop_reason;
      if (reason) result.finishReason = reason === "max_tokens" || reason === "model_context_window_exceeded" ? "length" : reason === "tool_use" ? "tool_calls" : reason === "end_turn" || reason === "stop_sequence" ? "stop" : reason;
      if (event.usage?.output_tokens !== undefined) result.completionTokens = event.usage.output_tokens; // cumulative, not a delta
      if (event.usage?.input_tokens !== undefined) result.promptTokens = usageTokens(event.usage);
      readAnthropicUsage(telemetry, event.usage);
      if (event.usage) reportTaskResponseUsage(response, { promptTokens: event.usage.input_tokens !== undefined ? usageTokens(event.usage) : undefined, completionTokens: event.usage.output_tokens });
    } else if (event.type === "message_stop") { stopped = true; break; }
  }
  options.signal?.throwIfAborted();
  if (!started || !stopped || !result.finishReason) throw new InterruptedModelStreamError(result, broken ? "disconnected" : "dropped");
  if (result.finishReason === "length" && toolCount) throw new OutputLimitError(result, cfg.maxTokens);
  if (result.finishReason === "refusal") throw new Error("Claude declined this request.");
  if (!["stop", "tool_calls", "length"].includes(result.finishReason)) throw new Error(`Claude did not finish this turn (${result.finishReason}).`);
  for (const [, block] of [...blocks.entries()].sort(([a], [b]) => a - b)) {
    if (!block.closed) throw new Error("Anthropic stream ended with an incomplete content block.");
    if (!block.call) continue;
    const input = block.json ? JSON.parse(block.json) : block.input;
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Tool arguments must be a JSON object.");
    block.call.function.arguments = JSON.stringify(input);
    if (block.call.function.arguments.length > 3 * 1024 * 1024) throw new Error("Tool arguments exceed the 3 MiB limit.");
    result.toolCalls.push(block.call);
  }
  if (result.toolCalls.length && (options.useTools === false || result.finishReason !== "tool_calls")) throw new Error("Claude returned tool calls outside a completed tool turn.");
  return result;
}

export async function completeAnthropic(endpoint: Endpoint, model: string, system: string, input: string, signal: AbortSignal, maxTokens: number): Promise<string> {
  const response = await request([{ role: "system", content: system }, { role: "user", content: input }],
    { endpoint, model, maxTokens, enableThinking: false, temperature: 1 }, false, signal);
  const data = await response.json();
  reportTaskResponseUsage(response, { promptTokens: data.usage?.input_tokens !== undefined ? usageTokens(data.usage) : undefined, completionTokens: data.usage?.output_tokens });
  if (!["end_turn", "stop_sequence"].includes(data.stop_reason)) throw new Error("Claude did not return a complete summary; using an excerpt instead.");
  return (data.content ?? []).filter((block: Block) => block.type === "text").map((block: Block) => String(block.text ?? "")).join("\n").trim();
}
