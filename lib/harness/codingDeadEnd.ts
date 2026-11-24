/**
 * Cross-batch dead-end detection for coding orchestration.
 *
 * Pure module: no database, filesystem or run-loop imports. Given the settled
 * work batches of a coding task (oldest first, excluding batches whose model
 * never answered) and the current contract digest, detects when consecutive
 * batches end with the exact same non-empty set of failed checks under the same
 * contract without progress.
 */

/** Consecutive identical failed batches before warning the coordinator. */
export const DEAD_END_WARNING_STREAK = 2;
/** Consecutive identical failed batches before refusing another worker dispatch. */
export const DEAD_END_STOP_STREAK = 3;

export type FailedCheckSummary = {
  /** Stable identity of a check (contract checkId, or kind + target + description). */
  key: string;
  /** Human-readable check label shown in warnings and refusals. */
  label: string;
};

export type BatchVerificationOutcome = {
  /** Monotonic batch ordinal for diagnostics. */
  ordinal: number;
  /** Digest of the contract active for this verification result. */
  contractHash: string;
  /** Whether the verification passed. */
  passed: boolean;
  /** Failed checks when passed is false; empty when unverified or coverage-only. */
  failedChecks: readonly FailedCheckSummary[];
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

function failureSignature(batch: BatchVerificationOutcome): string | null {
  if (batch.passed || !batch.failedChecks.length || !batch.contractHash) return null;
  const keys = [...new Set(batch.failedChecks.map(item => item.key).filter(Boolean))].sort();
  return keys.length ? `${batch.contractHash}\n${keys.join("\n")}` : null;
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
  if (batches.length < DEAD_END_WARNING_STREAK) return null;
  const latest = batches[batches.length - 1];
  if (currentContractHash && latest.contractHash !== currentContractHash) return null;
  const target = failureSignature(latest);
  if (!target) return null;
  let streak = 1;
  for (let index = batches.length - 2; index >= 0; index--) {
    if (failureSignature(batches[index]) !== target) break;
    streak++;
  }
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
    fingerprint: target,
  };
}
