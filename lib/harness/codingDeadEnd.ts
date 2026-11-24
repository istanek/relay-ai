/**
 * Dead-end detection for coding work: the same checks failing again and again under one contract.
 *
 * Pure module: no database, filesystem or run-loop imports. The caller supplies verification outcomes, oldest
 * first. One outcome is identified by its contract digest and the set of checks it failed (failureSignature), and
 * failureStreak counts how many of the latest outcomes in a row are the same failure. detectCodingDeadEnd applies
 * that to the settled work batches of a coding task (batches whose model never answered are left out by the caller).
 * Inside one batch the worker's own verify_task results are counted the same way (BATCH_REPEATED_FAILURE_LIMIT).
 */

/** Consecutive identical failed batches before warning the coordinator. */
export const DEAD_END_WARNING_STREAK = 2;
/** Consecutive identical failed batches before refusing another worker dispatch. */
export const DEAD_END_STOP_STREAK = 3;
/**
 * A worker's batch ends when this many of its own verify_task results in a row are the same failure: its repair
 * changed nothing about what fails, so the coordinator decides. verify_task's feedback to a worker says "again"
 * for this number (lib/tools/tools.ts).
 */
export const BATCH_REPEATED_FAILURE_LIMIT = 2;

export type FailedCheckSummary = {
  /** Stable identity of a check (contract checkId, or kind + target + description). */
  key: string;
  /** Human-readable check label shown in warnings and refusals. */
  label: string;
};

export type VerificationOutcome = {
  /** Digest of the contract active for this verification result. */
  contractHash: string;
  /** Whether the verification passed. */
  passed: boolean;
  /** Failed checks when passed is false; empty when unverified or coverage-only. */
  failedChecks: readonly FailedCheckSummary[];
};

export type BatchVerificationOutcome = VerificationOutcome & {
  /** Monotonic batch ordinal for diagnostics. */
  ordinal: number;
};

export type CodingDeadEnd = {
  /** Consecutive recent work batches with the exact same failed-check set. */
  streak: number;
  /** "warning" at DEAD_END_WARNING_STREAK, "stopped" at DEAD_END_STOP_STREAK+. */
  level: "warning" | "stopped";
  /** Bounded sorted labels of the repeatedly failing checks. */
  checks: string[];
  /** Stable fingerprint: contractHash plus sorted unique failed check keys. */
  fingerprint: string;
};

/** A check result as a verification saves it; only what identifies a failed check is read. */
type CheckOutcome = { passed?: boolean; checkId?: string; check?: { kind?: string; target?: string; description?: string } };

/** The failed checks among a verification's results: a contract check by its id, any other by what it checks. */
export function failedChecks(results: readonly CheckOutcome[] | undefined): FailedCheckSummary[] {
  if (!Array.isArray(results)) return [];
  return results
    .filter(item => item && item.passed === false)
    .map(item => {
      const check = item.check ?? { kind: "unknown", target: "", description: "" };
      const key = item.checkId || `${check.kind}:${check.target}:${check.description}`;
      const label = `${item.checkId ? `${item.checkId} ` : ""}${check.description || check.target}`.trim().slice(0, 140);
      return { key, label };
    });
}

/** One failure as a comparable string: the contract and the checks that failed under it. null when no check failed. */
function failureSignature(outcome: VerificationOutcome): string | null {
  if (outcome.passed || !outcome.failedChecks.length || !outcome.contractHash) return null;
  const keys = [...new Set(outcome.failedChecks.map(item => item.key).filter(Boolean))].sort();
  return keys.length ? `${outcome.contractHash}\n${keys.join("\n")}` : null;
}

/**
 * How many of the latest outcomes in a row are the same failure: the very same checks failed under the same
 * contract. 0 when the latest one failed no check (it passed, was not verified, or lacks only coverage).
 */
export function failureStreak(outcomes: readonly VerificationOutcome[]): number {
  const target = outcomes.length ? failureSignature(outcomes[outcomes.length - 1]) : null;
  if (!target) return 0;
  let streak = 1;
  for (let index = outcomes.length - 2; index >= 0 && failureSignature(outcomes[index]) === target; index--) streak++;
  return streak;
}

/**
 * Returns a warning or hard-stop dead-end diagnosis when consecutive recent
 * batches fail on the exact same set of checks under the unchanged contract.
 * Revising the contract (a new `currentContractHash`) clears the dead end.
 */
export function detectCodingDeadEnd(
  batches: readonly BatchVerificationOutcome[],
  currentContractHash?: string,
): CodingDeadEnd | null {
  const latest = batches[batches.length - 1];
  if (!latest || (currentContractHash && latest.contractHash !== currentContractHash)) return null;
  const streak = failureStreak(batches);
  if (streak < DEAD_END_WARNING_STREAK) return null;
  const byKey = new Map<string, string>();
  for (const item of latest.failedChecks) {
    if (item.key && !byKey.has(item.key)) byKey.set(item.key, item.label || item.key);
  }
  const checks = [...byKey.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, 6)
    .map(([, label]) => label);
  return {
    streak,
    level: streak >= DEAD_END_STOP_STREAK ? "stopped" : "warning",
    checks,
    fingerprint: failureSignature(latest)!,
  };
}
