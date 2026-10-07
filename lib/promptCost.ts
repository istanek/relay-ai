import { db } from "./db";
import type { RunStats } from "./types";

/**
 * How long this model takes to read a prompt, from the runs it has already done.
 *
 * A user attached a 350 kB page, which became about 126,000 tokens, and watched the word "Thinking" for six
 * minutes before asking what was broken. Nothing was: the model was reading. The app had the size before it sent
 * anything and the speed in its own telemetry, and said neither.
 *
 * Only llama.cpp and Ollama report the prompt/eval split, so this is null on cloud connections (lib/turnTelemetry.ts)
 * - there the wait is unknown and saying nothing is the honest answer. It is also null until the model has finished
 * a run with the split recorded, because the figure is written at the end of a run, never during one.
 */
const SCAN = 100;

/** The rate falls as the context grows - measured on one machine, 635 tok/s at 14k and 171 tok/s at 137k - so a
 *  median over past runs is an order of magnitude, not a promise. Anything under this is not worth a sentence. */
export const WORTH_SAYING_TOKENS = 20000;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The median prompt-reading rate for this model on this connection, in tokens per second.
 * Keyed on model and endpoint label, which is how the stats are written (lib/runLoopState.ts).
 */
export function typicalPrefillTps(model: string, endpointLabel: string): number | null {
  let rows: { stats: string }[];
  try {
    rows = db().prepare("SELECT stats FROM runs WHERE stats != '' ORDER BY started DESC, rowid DESC LIMIT ?").all(SCAN) as { stats: string }[];
  } catch { return null; }
  const rates: number[] = [];
  for (const row of rows) {
    try {
      const stats = JSON.parse(row.stats) as Partial<RunStats> | null;
      const tps = stats?.speed?.prefillTps;
      if (typeof tps === "number" && tps > 0 && stats?.model === model && stats?.endpoint === endpointLabel) rates.push(tps);
    } catch { /* A damaged stats cell is not a measurement. */ }
  }
  return median(rates);
}

/**
 * What to say about a prompt before its first token arrives: its size, and the wait if that can be estimated.
 * null when the prompt is ordinary - most requests are, and a line about every one of them would be noise.
 */
export function promptCost(estimatedTokens: number, model: string, endpointLabel: string): { tokens: number; seconds: number | null } | null {
  if (!Number.isFinite(estimatedTokens) || estimatedTokens < WORTH_SAYING_TOKENS) return null;
  const tps = typicalPrefillTps(model, endpointLabel);
  return { tokens: Math.round(estimatedTokens), seconds: tps ? Math.round(estimatedTokens / tps) : null };
}

/** "126k tokens · about 12 min to read" - the sentence the activity line shows instead of "Thinking". */
export function promptCostLine(cost: { tokens: number; seconds: number | null }): string {
  const tokens = cost.tokens >= 1000 ? `${Math.round(cost.tokens / 1000)}k tokens` : `${cost.tokens} tokens`;
  if (cost.seconds === null) return `Reading the prompt · ${tokens}`;
  const wait = cost.seconds < 90 ? `${cost.seconds} s` : `${Math.round(cost.seconds / 60)} min`;
  return `Reading the prompt · ${tokens} · about ${wait} at this model's measured speed`;
}
