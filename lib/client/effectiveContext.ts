/**
 * The window a run gets from a connection: the least of the Agent setting, the connection's Server context cap and the
 * window the model reports in its connection's /models (lib/models/modelAvailability.ts listedContext). The run applies
 * the same minimum (lib/models/provider.ts contextLimit, lib/models/modelContext.ts), so Settings shows what a run uses.
 */
export function effectiveContext(agent: number | null | undefined, cap: number | null | undefined, model: number | null | undefined): number {
  const limits = [agent, cap, model].filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0);
  return limits.length ? Math.min(...limits) : 0;
}
