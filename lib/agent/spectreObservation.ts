export type IndependentRunSample = { runId: string; status: string; phase: string | null; lastEvidenceAt: number | null;
  stalledSteps: number; stopping: boolean; waitingForApproval: boolean };
export type IndependentObservation = { checkedAt: number; available: boolean; limited: boolean; run: IndependentRunSample | null };
type Snapshot = { checkedAt: number; available: boolean; limited: boolean; runs: IndependentRunSample[] };

/** Only expose this run's bounded, read-only snapshot; never the other runs. */
export function independentObservation(runId: string): IndependentObservation | null {
  const snapshot = (globalThis as typeof globalThis & { __sparkSpectreObservation?: Snapshot }).__sparkSpectreObservation;
  if (!snapshot) return null;
  return { checkedAt: snapshot.checkedAt, available: snapshot.available, limited: snapshot.limited,
    run: snapshot.available ? snapshot.runs.find(run => run.runId === runId) ?? null : null };
}
