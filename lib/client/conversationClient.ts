import { sseData } from "../platform/sse";
import type { StreamEvent } from "../types";

export type ChatCommand = { id: string; conversationId: string; body: string; cancelRequested?: true };
export function chatCommand(body: Record<string, unknown> & { conversationId: string }, id = crypto.randomUUID()): ChatCommand {
  return { id, conversationId: body.conversationId, body: JSON.stringify({ ...body, commandId: id }) };
}
export class ChatCommandRejected extends Error {
  readonly status: number; readonly code: string;
  /** The rest of the refusal's body: "model_not_offered" carries the model, the connection, what it offers and who else offers the model. */
  readonly details: Record<string, unknown>;
  constructor(status: number, body: { error?: unknown; code?: unknown }) {
    super(typeof body.error === "string" ? body.error : `Request failed (${status}).`);
    this.name = "ChatCommandRejected"; this.status = status; this.code = typeof body.code === "string" ? body.code : "";
    this.details = body as Record<string, unknown>;
  }
}
export type CommandAcceptance = { accepted: true; commandId: string; conversationId: string; runId: string; status: string };
const runStatuses = new Set(["running", "completed", "stopped", "failed", "interrupted", "budget_exhausted", "needs_review"]);
function acceptedCommand(command: ChatCommand, result: unknown): CommandAcceptance | null {
  if (!result || typeof result !== "object" || (result as { accepted?: unknown }).accepted !== true) return null;
  const value = result as Partial<CommandAcceptance>;
  if (value.commandId !== command.id || value.conversationId !== command.conversationId || typeof value.runId !== "string" || !value.runId
    || typeof value.status !== "string" || !runStatuses.has(value.status)) throw new Error("The command acknowledgement did not match this request.");
  return value as CommandAcceptance;
}
function cancelledCommand(command: ChatCommand, result: unknown) {
  const value = result as { accepted?: unknown; cancelled?: unknown; commandId?: unknown; conversationId?: unknown } | null;
  if (value?.accepted !== false || value.cancelled !== true) return false;
  if (value.commandId !== command.id || value.conversationId !== command.conversationId) throw new Error("The cancellation acknowledgement did not match this request.");
  return true;
}
const cancelledError = () => new ChatCommandRejected(409, { code: "command_cancelled", error: "This message was stopped before it started. Send a new message if you want to start again." });

export type CommandCancellation = { accepted: boolean; cancelled: boolean; commandId: string; conversationId: string; runId?: string };
/** Cancels the durable command even before its run acknowledgement arrives. */
export async function cancelChatCommand(command: ChatCommand, signal?: AbortSignal, send: typeof fetch = fetch): Promise<CommandCancellation> {
  const response = await send("/api/chat/cancel", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ conversationId: command.conversationId, commandId: command.id }), signal });
  const value = await response.json();
  if (!response.ok || value?.commandId !== command.id || value.conversationId !== command.conversationId
    || typeof value.accepted !== "boolean" || typeof value.cancelled !== "boolean"
    || (value.accepted ? typeof value.runId !== "string" || !value.runId : !value.cancelled)) {
    throw new Error("Could not confirm Stop yet. The saved Stop request will be retried without starting the task.");
  }
  return value as CommandCancellation;
}

/** Resolves an ambiguous transport result without inventing a second command. */
export async function lookupChatCommand(command: ChatCommand, signal?: AbortSignal, send: typeof fetch = fetch): Promise<CommandAcceptance | null> {
  const response = await send(`/api/chat?commandId=${encodeURIComponent(command.id)}&conversationId=${encodeURIComponent(command.conversationId)}`, { cache: "no-store", signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Could not confirm whether the request was accepted.");
  const value = await response.json();
  if (cancelledCommand(command, value)) throw cancelledError();
  const accepted = acceptedCommand(command, value);
  if (!accepted) throw new Error("The command acknowledgement did not match this request.");
  return accepted;
}

/** Acceptance is a durable fact independent of the response's HTTP status. An
 * attachment projection can fail after commit and return accepted:true with 500.
 * Other server errors are ambiguous: retain the UUID until a lookup resolves it. */
async function inspectChatSubmission(response: Response, command: ChatCommand, signal: AbortSignal, send: typeof fetch): Promise<CommandAcceptance | null> {
  const json = response.headers.get("content-type")?.includes("application/json");
  const body = json || !response.ok ? await response.json().catch(() => ({})) : null;
  if (cancelledCommand(command, body)) throw cancelledError();
  const accepted = acceptedCommand(command, body);
  if (accepted) return accepted;
  if (!response.ok && response.status >= 400 && response.status < 500) throw new ChatCommandRejected(response.status, body ?? {});
  if (response.ok && !json && response.headers.get("content-type")?.includes("text/event-stream") && response.body) {
    const identity = response.headers.get("x-spark-command-id");
    if (identity && identity !== command.id) throw new Error("The command acknowledgement did not match this request.");
    return null;
  }
  const confirmed = await lookupChatCommand(command, signal, send);
  if (confirmed) return confirmed;
  throw new Error("Could not confirm whether the saved request was accepted. Its original ID is retained while reconnecting.");
}

/** Shared by the main chat and Fixer: a refused send is not a failed task; EOF is not completion. */
export async function submitChatCommand(command: ChatCommand, options: { signal: AbortSignal; event: (event: StreamEvent) => void; accepted?: () => void; send?: typeof fetch }): Promise<void> {
  const send = options.send ?? fetch;
  const finishCancellation = async () => {
    const result = await cancelChatCommand(command, options.signal, send);
    if (!result.accepted) throw cancelledError();
    options.accepted?.();
  };
  if (command.cancelRequested) return finishCancellation();
  let response: Response;
  try { response = await send("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: command.body, signal: options.signal }); }
  catch {
    options.signal.throwIfAborted();
    if (command.cancelRequested) return finishCancellation();
    const accepted = await lookupChatCommand(command, options.signal, send);
    if (command.cancelRequested) return finishCancellation();
    if (accepted) { options.accepted?.(); return; }
    // Only this identical UUID/payload can be retried. The server deduplicates a late first request.
    response = await send("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: command.body, signal: options.signal });
  }
  if (await inspectChatSubmission(response, command, options.signal, send)) { options.accepted?.(); return; }
  if (!response.body) throw new Error("The connection ended before the request could be confirmed.");
  options.accepted?.();
  for await (const payload of sseData(response.body, options.signal)) {
    let event: StreamEvent;
    try { event = JSON.parse(payload) as StreamEvent; } catch { continue; }
    options.event(event);
  }
}

/** Only unacknowledged commands are kept. Reload/navigation cannot turn an uncertain send into a new UUID. */
export function createPendingChatCommands(storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">, key = "spark.pending-chat-commands.v1") {
  const commands = new Map<string, ChatCommand>();
  let loaded = false;
  const backing = () => { try { return storage ?? (typeof window === "undefined" ? undefined : window.sessionStorage); } catch { return undefined; } };
  const load = () => {
    if (loaded) return;
    const target = backing(); if (!target) return;
    loaded = true;
    try { for (const item of JSON.parse(target.getItem(key) ?? "[]")) {
      if (typeof item?.id === "string" && typeof item.conversationId === "string" && typeof item.body === "string") {
        const body = JSON.parse(item.body);
        if (body.commandId === item.id && body.conversationId === item.conversationId) commands.set(item.conversationId, item);
      }
    } } catch { /* A corrupt optional cache is not an accepted server command. */ }
  };
  const save = () => { try { const target = backing(); if (commands.size) target?.setItem(key, JSON.stringify([...commands.values()])); else target?.removeItem(key); } catch { /* Memory still preserves the command if session storage is full. */ } };
  return {
    get(conversationId: string) { load(); return commands.get(conversationId); },
    remember(command: ChatCommand) { load(); const previous = commands.get(command.conversationId); if (previous && previous.id !== command.id) throw new Error("Confirm the previous request before sending another one."); if (previous?.cancelRequested) command.cancelRequested = true; commands.set(command.conversationId, command); save(); },
    cancel(command: ChatCommand) { load(); const previous = commands.get(command.conversationId); if (previous && previous.id !== command.id) throw new Error("The pending request changed. Refresh before stopping it."); command.cancelRequested = true; if (previous) previous.cancelRequested = true; commands.set(command.conversationId, command); save(); },
    finish(command: ChatCommand, cancellationAcknowledged = false, beforeForget?: () => void) { load(); const previous = commands.get(command.conversationId); if (previous?.id === command.id && (!previous.cancelRequested || cancellationAcknowledged)) { beforeForget?.(); commands.delete(command.conversationId); save(); return true; } return false; },
  };
}

/** A retry uses the exact original body. The returned stream is only an observer, so cancelling it does not stop the task. */
export async function recoverChatCommand(command: ChatCommand, signal: AbortSignal, send: typeof fetch = fetch): Promise<CommandCancellation | void> {
  if (command.cancelRequested) return cancelChatCommand(command, signal, send);
  const accepted = await lookupChatCommand(command, signal, send);
  // Stop may be pressed while the lookup is in flight. Never follow its 404 with a new POST.
  if (command.cancelRequested) return cancelChatCommand(command, signal, send);
  if (accepted) return;
  const response = await send("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: command.body, signal });
  if (command.cancelRequested) {
    const cancellation = cancelChatCommand(command, signal, send);
    void response.body?.cancel().catch(() => {});
    return cancellation;
  }
  if (await inspectChatSubmission(response, command, signal, send)) return;
  if (!response.body) throw new Error("The request has not been confirmed.");
  await response.body.cancel();
}

export type QueueAcknowledgement = { id: string; runId: string; content: string; state: "queued" | "retained" | "consumed" | "withdrawn" };
export async function recoverQueuedCommand(command: ChatCommand, signal?: AbortSignal, send: typeof fetch = fetch): Promise<QueueAcknowledgement> {
  let response = await send(`/api/chat/queue?commandId=${encodeURIComponent(command.id)}&conversationId=${encodeURIComponent(command.conversationId)}`, { cache: "no-store", signal });
  if (response.status === 404) response = await send("/api/chat/queue", { method: "POST", headers: { "content-type": "application/json" }, body: command.body, signal });
  const result = await response.json();
  if (!response.ok) {
    if (response.status >= 500) throw new Error("Could not confirm the queued message yet.");
    throw new ChatCommandRejected(response.status, result);
  }
  if (result?.queued?.id !== command.id || !["queued", "retained", "consumed", "withdrawn"].includes(result.queued.state)) throw new Error("The queue acknowledgement did not match this message.");
  return result.queued;
}

/** One observer, bounded backoff, and cancellation; both UI variants use the same retry contract. */
export function observeConversation(options: { refresh: () => Promise<void>; failed: () => void; signal: AbortSignal; interval?: number }) {
  let timer: ReturnType<typeof setTimeout> | undefined, failures = 0;
  const tick = async () => {
    if (options.signal.aborted) return;
    try { await options.refresh(); failures = 0; }
    catch { if (!options.signal.aborted) { failures++; options.failed(); } }
    if (!options.signal.aborted) timer = setTimeout(() => void tick(), Math.min(10000, (options.interval ?? 1500) * 2 ** failures));
  };
  const stop = () => { if (timer) clearTimeout(timer); };
  options.signal.addEventListener("abort", stop, { once: true });
  void tick();
  return () => { stop(); options.signal.removeEventListener("abort", stop); };
}
