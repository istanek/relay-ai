import { AsyncLocalStorage } from "node:async_hooks";
import { reserveTaskRound, reserveUpkeepRequest, runsUnattended, settleTaskUsage, settleUpkeepRequest, taskContext, type TaskUsage } from "./taskCoordinator";
import { reserveRoutingModelRequest, settleRoutingModelRequest } from "./routingModelUsage";
import { acquireInference, admittedResponse } from "../models/inferenceAdmission";
import { patientDispatcher } from "../platform/networkReset";

type UsageContext = { runId: string; purpose?: string; allowCompleted?: boolean; reserveClosing?: boolean };
/** Work of the app's own outside a run: what its requests are for and whose bot's memory or settings they serve. */
type Upkeep = { purpose: string; botId: string };
type UsageRuntime = { context: AsyncLocalStorage<UsageContext>; responses: WeakMap<Response, string>; routingResponses?: WeakMap<Response, string>;
  upkeep?: AsyncLocalStorage<Upkeep>; upkeepResponses?: WeakMap<Response, string> };
// Next can include this module in separate server chunks. The run binding and
// response association must survive those copies in the same Node process.
const shared = globalThis as typeof globalThis & { sparkChatTaskUsage?: UsageRuntime };
const runtime = shared.sparkChatTaskUsage ??= { context: new AsyncLocalStorage<UsageContext>(), responses: new WeakMap<Response, string>() };
const usageContext = runtime.context, responses = runtime.responses;
const routingResponses = runtime.routingResponses ??= new WeakMap<Response, string>();
const upkeepContext = runtime.upkeep ??= new AsyncLocalStorage<Upkeep>(), upkeepResponses = runtime.upkeepResponses ??= new WeakMap<Response, string>();

/** Children override the inherited run ID; concurrent requests keep separate reservations. */
export function withTaskUsageContext<T>(runId: string, work: () => T, reserveClosing = false): T {
  return usageContext.run({ runId, reserveClosing: reserveClosing || usageContext.getStore()?.reserveClosing }, work);
}

export function withTaskUsagePhase<T>(purpose: string, work: () => T, allowCompleted = false): T {
  const current = usageContext.getStore();
  return current ? usageContext.run({ ...current, purpose, allowCompleted }, work) : work();
}

export function taskUsageRunId() { return usageContext.getStore()?.runId; }

/**
 * Model requests made by `work` are the app's own, outside any run (the memory upkeep, lib/memory/memoryMerge.ts). They
 * are work without the user: each waits for a place behind every request someone is waiting for, as a scheduled run's
 * does, and is counted in the hour of such work under `purpose` (upkeep_requests in lib/team/taskCoordinator.ts).
 * Inside a run this says nothing: the run's own accounting stands.
 */
export function withUpkeepUsage<T>(upkeep: Upkeep, work: () => T): T { return upkeepContext.run(upkeep, work); }

/** Every dispatched HTTP attempt is reserved, including provider compatibility retries.
 * No prompt, credentials or response body are copied into this ledger. */
export async function taskModelFetch(request: Pick<TaskUsage, "purpose" | "endpoint" | "model">, input: string | URL, init: RequestInit, onDispatch?: () => void): Promise<Response> {
  init.signal?.throwIfAborted();
  const current = usageContext.getStore(), upkeep = current ? undefined : upkeepContext.getStore();
  // Work that runs without the user waits for a place behind the requests of a chat someone is in (inferenceAdmission.ts).
  const release = await acquireInference(input, request.endpoint, init.signal, request.model, current ? runsUnattended(current.runId) : Boolean(upkeep));
  let requestId: string | undefined, routingId: string | undefined, upkeepId: string | undefined;
  try {
    init.signal?.throwIfAborted();
    const reserveClosing = current?.reserveClosing && (current.purpose !== "closing_summary" || Boolean(taskContext(current.runId)?.parentRunId));
    requestId = current ? reserveTaskRound(current.runId, { allowCompleted: current.allowCompleted, reserveClosing,
      request: { ...request, purpose: current.purpose || request.purpose } }) : undefined;
    routingId = !current && !upkeep ? reserveRoutingModelRequest(request) : undefined;
    upkeepId = upkeep ? reserveUpkeepRequest({ ...upkeep, endpoint: request.endpoint, model: request.model }) : undefined;
    onDispatch?.();
    // The transport's five-minute limits must not end a request the app still waits for (patientDispatcher).
    const dispatcher = patientDispatcher();
    const raw = await fetch(input, dispatcher ? { ...init, dispatcher } as RequestInit : init);
    const response = release ? admittedResponse(raw, release, init.signal) : raw;
    if (routingId) {
      routingResponses.set(response, routingId);
      if (!response.ok) settleRoutingModelRequest(routingId, { error: `HTTP ${response.status}` });
    }
    if (requestId) {
      responses.set(response, requestId);
      if (!response.ok) settleTaskUsage(requestId, { error: `HTTP ${response.status}` });
    }
    if (upkeepId) {
      upkeepResponses.set(response, upkeepId);
      if (!response.ok) settleUpkeepRequest(upkeepId, { error: `HTTP ${response.status}` });
    }
    return response;
  } catch (error) {
    release?.();
    if (routingId) settleRoutingModelRequest(routingId, { error: error instanceof Error ? error.name : "RequestError" });
    if (requestId) settleTaskUsage(requestId, { error: error instanceof Error ? error.name : "RequestError" });
    if (upkeepId) settleUpkeepRequest(upkeepId, { error: error instanceof Error ? error.name : "RequestError" });
    throw error;
  }
}

export function reportTaskResponseUsage(response: Response, usage: { promptTokens?: number; completionTokens?: number }) {
  if (usage.promptTokens === undefined && usage.completionTokens === undefined) return;
  const requestId = responses.get(response);
  if (requestId) settleTaskUsage(requestId, { ...usage, reported: true });
  const routingId = routingResponses.get(response);
  if (routingId) settleRoutingModelRequest(routingId, usage);
  const upkeepId = upkeepResponses.get(response);
  if (upkeepId) settleUpkeepRequest(upkeepId, usage);
}
