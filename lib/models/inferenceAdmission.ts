import { AsyncLocalStorage } from "node:async_hooks";
import type { TurnTelemetry } from "./turnTelemetry";
import { isModelRouter, loopbackName, serverId } from "./serverRole";

type Observer = { onQueueWait?: (waiting: boolean) => void; telemetry?: TurnTelemetry };
/** background: a request of work that runs without the user, which lets a request someone is waiting for go first. */
type Ticket = { limit: number; start: () => void; background: boolean };
type Lane = { active: Set<Ticket>; waiting: Ticket[] };
type Runtime = { lanes: Map<string, Lane>; observer: AsyncLocalStorage<Observer> };
// Shared across Next server chunks. A permit covers one HTTP response, never a
// run: an orchestrator awaiting its children must not own their inference slot.
const shared = globalThis as typeof globalThis & { relayInferenceAdmission?: Runtime };
const runtime = shared.relayInferenceAdmission ??= { lanes: new Map(), observer: new AsyncLocalStorage<Observer>() };

/** Requests made by `work` report their waits for a slot to `observer`, and to the observer of the scope around it. */
export function withInferenceObserver<T>(observer: Observer, work: () => T): T {
  const outer = runtime.observer.getStore();
  if (!outer) return runtime.observer.run(observer, work);
  return runtime.observer.run({ telemetry: observer.telemetry ?? outer.telemetry, onQueueWait: waiting => {
    try { observer.onQueueWait?.(waiting); } finally { outer.onQueueWait?.(waiting); }
  } }, work);
}

/**
 * An allowance of the model's own time. A loopback model server answers one request at a time, so a request can wait
 * for another chat's whole answer; that wait is not the model taking long, and it does not count, as it does not for
 * the stream's idle watchdog (modelStreamWatchdog.ts). `signal` aborts with a TimeoutError after `ms` spent outside
 * such waits, or with the caller's signal; requests made inside `run` pause it while they wait. Call `dispose` when done.
 */
export function modelDeadline(ms: number, caller?: AbortSignal) {
  const controller = new AbortController();
  let left = ms, since = 0, waiting = 0, queued = 0, queuedSince = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    since = performance.now();
    timer = setTimeout(() => controller.abort(new DOMException("The model did not answer in the time allowed.", "TimeoutError")), left);
    timer.unref?.();
  };
  const stop = () => { clearTimeout(timer); timer = undefined; };
  const onQueueWait = (value: boolean) => {
    if (controller.signal.aborted) return;
    if (value) { if (waiting++ === 0) { stop(); left = Math.max(0, left - (performance.now() - since)); queuedSince = performance.now(); } }
    else if (waiting > 0 && --waiting === 0) { queued += performance.now() - queuedSince; start(); }
  };
  start();
  return {
    signal: caller ? AbortSignal.any([caller, controller.signal]) : controller.signal,
    run: <T>(work: () => T): T => withInferenceObserver({ onQueueWait }, work),
    /** Time spent waiting for a slot so far. */
    queuedMs: () => Math.round(queued + (waiting ? performance.now() - queuedSince : 0)),
    dispose: stop,
  };
}

/** How many requests the user has said a connection serves at once (LLM_<CONNECTION ID>_MAX_CONCURRENT_REQUESTS, 1 to 8);
 * null when nothing is set. */
export function statedConcurrency(endpoint: string): number | null {
  const setting = process.env[`LLM_${endpoint.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_MAX_CONCURRENT_REQUESTS`];
  return setting !== undefined && /^[1-8]$/.test(setting.trim()) ? Number(setting) : null;
}

/** Loopback model servers are serial by default. Remote servers are unchanged
 * unless explicitly configured. Aliases, models and API paths on one server
 * share its lane. No DNS lookup, credentials, URL path or prompt is retained.
 *
 * A llama.cpp router is several servers behind one port, one for each model (lib/models/serverRole.ts), so each of its
 * models has a lane and the limit counts per model: one model still answers one request at a time, and two bots on
 * different models no longer wait for each other. Under NVIDIA PAIR a chat on one model waited 254 s for another
 * chat's answer from a model on another machine (2026-12-01). Until the server's /props has been read (before every
 * run, and by the model menu) it is not known to be a router and its requests share the server's lane, as before. */
export function inferencePolicy(input: string | URL, endpoint: string, model?: string): { key: string; limit: number } | null {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  const configured = statedConcurrency(endpoint);
  if (!loopbackName(url.hostname) && configured === null) return null;
  const server = serverId(url);
  return { key: model && isModelRouter(url) ? `${server} ${model}` : server, limit: configured ?? 1 };
}

function pump(key: string, lane: Lane) {
  while (lane.waiting.length) {
    // Different connection aliases cannot enlarge an already reserved budget.
    const limit = Math.min(...[...lane.active, ...lane.waiting].map(ticket => ticket.limit));
    if (lane.active.size >= limit) break;
    // A free place goes to the oldest request someone is waiting for, and to work without the user only when there is
    // none: a scheduled task on the one local model no longer holds up the chat the user is in. A request that is
    // being answered is never interrupted, and each kind keeps its order of arrival.
    const [ticket] = lane.waiting.splice(Math.max(0, lane.waiting.findIndex(waiting => !waiting.background)), 1);
    lane.active.add(ticket);
    ticket.start();
  }
  if (!lane.active.size && !lane.waiting.length) runtime.lanes.delete(key);
}

export function inferenceAdmissionSnapshot() {
  return [...runtime.lanes].map(([backend, lane]) => ({ backend, active: lane.active.size, queued: lane.waiting.length,
    limit: Math.min(...[...lane.active, ...lane.waiting].map(ticket => ticket.limit)) }));
}

/**
 * `model`: the model the request is for, which names its lane at a router (inferencePolicy). `background`: the request
 * belongs to work that runs without the user (runsUnattended in lib/team/taskCoordinator.ts) and waits behind the others.
 */
export async function acquireInference(input: string | URL, endpoint: string, signal?: AbortSignal | null, model?: string,
  background = false): Promise<(() => void) | null> {
  signal?.throwIfAborted();
  const policy = inferencePolicy(input, endpoint, model);
  if (!policy) return null;
  const { key, limit } = policy, observer = runtime.observer.getStore();
  const lane = runtime.lanes.get(key) ?? { active: new Set<Ticket>(), waiting: [] };
  runtime.lanes.set(key, lane);
  const started = performance.now();
  let waiting = false;
  const notify = (value: boolean) => { try { observer?.onQueueWait?.(value); } catch { /* Optional presentation. */ } };
  const recordWait = () => {
    if (!observer?.telemetry) return;
    observer.telemetry.queueMs = (observer.telemetry.queueMs ?? 0) + (waiting ? Math.max(0, Math.round(performance.now() - started)) : 0);
    observer.telemetry.queueRequests = (observer.telemetry.queueRequests ?? 0) + Number(waiting);
  };
  return new Promise((resolve, reject) => {
    const ticket: Ticket = { limit, background, start: () => {
      signal?.removeEventListener('abort', cancel);
      if (waiting) notify(false);
      recordWait();
      let released = false;
      resolve(() => { if (released) return; released = true; lane.active.delete(ticket); pump(key, lane); });
    } };
    const cancel = () => {
      const index = lane.waiting.indexOf(ticket);
      if (index < 0) return;
      lane.waiting.splice(index, 1);
      if (waiting) notify(false);
      recordWait();
      reject(signal!.reason);
      pump(key, lane);
    };
    lane.waiting.push(ticket);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) { cancel(); return; }
    pump(key, lane);
    if (lane.waiting.includes(ticket)) { waiting = true; notify(true); }
  });
}

/** Headers do not finish generation. Hold the permit until EOF, cancellation,
 * or a read error; cancel the upstream reader even when Stop arrives between
 * reads. Response bodies stay streaming and are never buffered or cloned. */
export function admittedResponse(response: Response, release: () => void, signal?: AbortSignal | null): Response {
  if (!response.body) { release(); return response; }
  const reader = response.body.getReader();
  let finished = false;
  const finish = () => { if (finished) return; finished = true; signal?.removeEventListener('abort', abort); release(); };
  const cancel = async (reason?: unknown) => { try { await reader.cancel(reason); } finally { finish(); } };
  const abort = () => { void cancel(signal?.reason).catch(() => undefined); };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        signal?.throwIfAborted();
        const item = await reader.read();
        signal?.throwIfAborted();
        if (item.done) { finish(); controller.close(); }
        else controller.enqueue(item.value);
      } catch (error) { finish(); controller.error(error); }
    },
    cancel,
  }, { highWaterMark: 0 });
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const wrapped = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  for (const field of ['url', 'redirected', 'type'] as const) Object.defineProperty(wrapped, field, { value: response[field] });
  return wrapped;
}
