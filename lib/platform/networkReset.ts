import { log } from "./log";

/**
 * Cloud connections went dead after the laptop woke from sleep and only an app
 * restart helped. No app cache holds that failure; what survives the sleep is
 * the process's own transport: Node's global fetch dispatcher (undici) with its
 * per-origin keep-alive pool and TLS sessions, created before the network
 * changed. Local models are unaffected because they are called by IP on
 * loopback. On wake (powerMonitor 'resume' in electron/main.js, or a clock gap
 * seen by the watchdog below when Modern Standby does not deliver it) the
 * dispatcher is replaced: requests already in flight finish on the old one,
 * every new request opens a fresh connection. It works for every remote
 * endpoint, web search and Jev alike.
 */

/**
 * Where undici keeps that dispatcher. Before undici 8 the agent fetch uses is under `.1`. From undici 8 (Node 26)
 * it is under `.2`, and `.1` holds a wrapper around it for callers of the older handler API.
 */
const LEGACY_DISPATCHER = Symbol.for("undici.globalDispatcher.1"), DISPATCHER = Symbol.for("undici.globalDispatcher.2");
type Dispatcher = { constructor: new (wrapped?: Dispatcher) => Dispatcher; close?: () => Promise<void> };
const shared = globalThis as typeof globalThis & { sparkNetworkReset?: { last: number }; sparkOllamaDiscovery?: { time: number }; __sparkChatNetworkReset?: (reason: string) => boolean };
const DEBOUNCE_MS = 10_000;

/** Replace the process-wide fetch dispatcher; returns false when nothing was replaced (no fetch yet, or debounced). */
export function resetNetwork(reason: string, now = Date.now()): boolean {
  const state = shared.sparkNetworkReset ??= { last: 0 };
  if (now - state.last < DEBOUNCE_MS) return false;
  const store = globalThis as unknown as Record<symbol, Dispatcher | undefined>;
  const legacy = store[LEGACY_DISPATCHER], old = store[DISPATCHER] ?? legacy;
  if (!old) return false;
  let next: Dispatcher, wrapper: Dispatcher | undefined;
  try {
    next = new old.constructor();
    // A wrapper is built again around the new agent: the old one fails every request once the agent it wraps is closed.
    if (legacy && legacy !== old) wrapper = new legacy.constructor(next);
  } catch (error) { log("warn", "network.reset_failed", { reason, message: String(error).slice(0, 200) }); return false; }
  if (DISPATCHER in store) store[DISPATCHER] = next;
  if (legacy) store[LEGACY_DISPATCHER] = wrapper ?? next;
  state.last = now;
  // Graceful: a stream that survived the sleep may finish; nothing new reuses a pre-sleep socket.
  old.close?.().catch(() => {});
  // The LAN scan result is from the old network too.
  if (shared.sparkOllamaDiscovery) shared.sparkOllamaDiscovery.time = 0;
  log("info", "network.reset", { reason });
  return true;
}
shared.__sparkChatNetworkReset = reason => resetNetwork(reason);

/**
 * Fallback for machines whose sleep does not raise powerMonitor 'resume': a
 * timer that ticks every few seconds sees a long gap after wake.
 */
export function startWakeWatchdog({ now = Date.now, intervalMs = 5000, gapMs = 30_000, schedule = setInterval }: { now?: () => number; intervalMs?: number; gapMs?: number; schedule?: (callback: () => void, ms: number) => unknown } = {}) {
  let last = now();
  const tick = () => {
    const current = now();
    if (current - last > gapMs) resetNetwork("clock-gap", current);
    last = current;
  };
  const timer = schedule(tick, intervalMs) as { unref?: () => void };
  timer?.unref?.();
  return tick;
}
