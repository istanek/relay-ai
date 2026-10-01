/**
 * Compaction with hysteresis (speed plan step 5). llama.cpp and cloud prompt
 * caches reuse only the prefix a request shares with the previous one, so the
 * history is rendered from stored state (observations.packed_at, the omitted
 * rows and the memory in agent_state) and is rewritten only by a compaction
 * step: when a request's estimate passes COMPACT_HIGH of the budget, one step
 * packs the oldest observations, then omits the oldest history, down to
 * COMPACT_LOW, and the requests after it only append until HIGH is passed
 * again. At 256k that is dozens of rounds away, so a large read_file stays in
 * full for the whole run; at 32k it is every few rounds. At 16k the head, the
 * tools and the indispensable units leave a step no way down to LOW: such a
 * step gives the compacted memory at most half of the room left below the
 * budget, and the next step waits until the budget itself is full
 * (lib/context.ts). A step never leaves a larger prompt than it found.
 */
export const COMPACT_HIGH = 0.9;
export const COMPACT_LOW = 0.6;

/**
 * Adaptive output reservation. The history is planned against this response reserve, not the run's whole output
 * ceiling. Each request then gets max_tokens = min(ceiling, what its actual prompt leaves), which compaction keeps at or
 * above the reserve (the optional memory never takes it, lib/context.ts), so a round that needs a long output (a large
 * write_file, a thinking model) gets it whenever the prompt leaves room; output-limit recovery stays the safety net.
 * Below 64k the reserve is a quarter of the window, at least 4 KiB and at most the ceiling; from 64k it is the ceiling,
 * as before. It is never more than a third of what the tool catalog leaves (step 5): at 16k a 4 KiB reserve would leave
 * a compaction step no room for any history, and a large catalog would shrink it the same way.
 */
export const FULL_RESERVE_WINDOW = 65536;
export const OUTPUT_RESERVE_SHARE = 0.25;
export const OUTPUT_RESERVE_FLOOR = 4096;

export function plannedOutputReserve(limit: number, ceiling: number, toolTokens: number): number {
  const share = limit >= FULL_RESERVE_WINDOW ? ceiling : Math.min(ceiling, Math.max(OUTPUT_RESERVE_FLOOR, Math.floor(limit * OUTPUT_RESERVE_SHARE)));
  return Math.max(0, Math.min(share, Math.floor((limit - toolTokens - 1024) / 3)));
}

/**
 * The input budget the thresholds apply to: the window without the tool catalog, the 1 KiB margin and the planned
 * response reserve. The reserve follows the run's output ceiling (not a closing answer's smaller one or one request's
 * limit, so the budget does not move within a run).
 */
export function compactionBudget(limit: number, toolTokens: number, outputCeiling: number, pressure = 1): number {
  return Math.floor((limit - toolTokens - 1024 - plannedOutputReserve(limit, outputCeiling, toolTokens)) * pressure);
}
