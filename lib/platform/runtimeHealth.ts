import { monitorEventLoopDelay, performance, type IntervalHistogram } from "node:perf_hooks";

const RESOLUTION_MS = 20, WINDOW_MS = 60_000;
export type EventLoopWindow = {
  startedAt: number; durationMs: number; samples: number;
  minMs: number | null; meanMs: number | null; p50Ms: number | null;
  p95Ms: number | null; p99Ms: number | null; maxMs: number | null;
};
export type RuntimeHealth = {
  monitored: boolean; resolutionMs: number; windowMs: number;
  current: EventLoopWindow | null; previous: EventLoopWindow | null;
};
type Monitor = {
  histogram: IntervalHistogram; timer: ReturnType<typeof setInterval>;
  startedAt: number; startedTick: number; previous: EventLoopWindow | null;
};
declare global { var sparkRuntimeHealth: Monitor | undefined; }

const milliseconds = (value: number) => Number.isFinite(value) && value >= 0 ? Math.round(value / 1e3) / 1e3 : null;
function windowSnapshot(monitor: Monitor): EventLoopWindow {
  const histogram = monitor.histogram, samples = histogram.count;
  return {
    startedAt: monitor.startedAt, durationMs: Math.max(0, Math.round(performance.now() - monitor.startedTick)), samples,
    minMs: samples ? milliseconds(histogram.min) : null, meanMs: samples ? milliseconds(histogram.mean) : null,
    p50Ms: samples ? milliseconds(histogram.percentile(50)) : null,
    p95Ms: samples ? milliseconds(histogram.percentile(95)) : null,
    p99Ms: samples ? milliseconds(histogram.percentile(99)) : null, maxMs: samples ? milliseconds(histogram.max) : null,
  };
}

/** One process-local monitor, including when Next loads this module in multiple server chunks. */
export function startRuntimeHealth(): void {
  if (globalThis.sparkRuntimeHealth) return;
  const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
  histogram.enable();
  const monitor: Monitor = {
    histogram, startedAt: Date.now(), startedTick: performance.now(), previous: null,
    timer: setInterval(() => {
      monitor.previous = windowSnapshot(monitor);
      histogram.reset();
      monitor.startedAt = Date.now(); monitor.startedTick = performance.now();
    }, WINDOW_MS),
  };
  monitor.timer.unref();
  globalThis.sparkRuntimeHealth = monitor;
}

/** Read-only timing aggregates. Delay includes the sampling interval; no chats, paths or credentials are collected.
 * Retain only the current and preceding window. A stalled loop can make a window longer than 60 seconds.
 * This measures the Node server's event loop, not renderer, GPU or external provider responsiveness. */
export function runtimeHealthSnapshot(): RuntimeHealth {
  const monitor = globalThis.sparkRuntimeHealth;
  return {
    monitored: Boolean(monitor), resolutionMs: RESOLUTION_MS, windowMs: WINDOW_MS,
    current: monitor ? windowSnapshot(monitor) : null,
    previous: monitor?.previous ? { ...monitor.previous } : null,
  };
}
