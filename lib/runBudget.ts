/** Positive settings remain explicit limits. Auto is bounded by the shared
 * allowance, with one request left for an evidence-based closing answer. */
export function attemptToolRounds(configured: number, remaining?: number, requested?: number): number {
  const available = remaining === undefined ? undefined : Math.max(0, remaining - 1);
  const limit = configured > 0 ? configured : Math.min(40, available ?? 20);
  return Math.max(0, Math.min(limit, requested === undefined ? Infinity : Math.max(0, requested), available ?? Infinity));
}

export function closingInstruction(reason: string, toolCalls: number): string {
  return `${reason} Tool execution is now disabled for this closing answer. ${toolCalls} tool attempts were recorded in this attempt; use their actual recorded results, not this count, as evidence. Summarize verified findings with available source links, precise coverage, remaining work and blockers. Distinguish snippets from full content, estimates from exact counts, and failed/skipped calls from successful results. Do not say that no tools were used merely because tools are disabled now. Clearly state why this attempt stopped; do not claim unfinished work is complete or invent missing findings.`;
}
