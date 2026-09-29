/**
 * Compaction with hysteresis (speed plan step 5). llama.cpp and cloud prompt
 * caches reuse only the prefix a request shares with the previous one, so the
 * history is rendered from stored state (observations.packed_at, the omitted
 * rows and the memory in agent_state) and is rewritten only by a compaction
 * step: when a request's estimate passes COMPACT_HIGH of the budget, one step
 * packs the oldest observations, then omits the oldest history, down to
 * COMPACT_LOW, and the requests after it only append until HIGH is passed
 * again. At 256k that is dozens of rounds away, so a large read_file stays in
 * full for the whole run; at 32k and 16k it is every few rounds, not every one.
 */
export const COMPACT_HIGH = 0.9;
export const COMPACT_LOW = 0.6;

/**
 * The input budget the thresholds apply to: the window without the tool catalog, the 1 KiB margin and the response
 * reserve. The reserve is the run's output ceiling (not a closing answer's smaller one or one request's limit, so the
 * budget does not move within a run), but at most a third of what the tools leave: at 32k a whole 16k ceiling would
 * leave the history about 4k tokens and compact it every round, which a 27B model spent 44 minutes looping on. From
 * 64k up the third is larger than a 16k ceiling, so the reserve is the ceiling.
 */
export function compactionBudget(limit: number, toolTokens: number, outputReserve: number, pressure = 1): number {
  const room = limit - toolTokens - 1024;
  return Math.floor((room - Math.max(0, Math.min(outputReserve, Math.floor(room / 3)))) * pressure);
}
