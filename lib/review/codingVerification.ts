import { db, getRun } from "../storage/db";
import { codingChildren, codingParentRun, workerModelUnavailable } from "../team/codingOrchestrationState";
import { failedChecks, type VerificationOutcome } from "../harness/codingDeadEnd";
import type { Verification } from "../types";
import { planProjectChecks, type ProjectCheckPlan } from "./projectChecks";

function store() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS coding_verification_plans (
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, plan TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS coding_batch_verifications (
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, contract_hash TEXT NOT NULL,
    passed INTEGER NOT NULL, failed_checks TEXT NOT NULL, checked_at INTEGER NOT NULL)`);
  return handle;
}
/** Pin executable project configuration at handoff, before the parent can propose checks. */
export function pinWorkerProjectChecks(runId: string, paths: string[]) {
  if (!codingParentRun(runId)) return;
  const run = getRun(runId); if (!run || run.status === "running") return;
  const handle = store();
  if (handle.prepare("SELECT 1 FROM coding_verification_plans WHERE run_id=?").get(runId)) return;
  const plan = planProjectChecks(paths, run.workspace);
  handle.prepare("INSERT INTO coding_verification_plans VALUES (?,?)").run(runId, JSON.stringify(plan));
}
export function coordinatorProjectChecks(runId: string): ProjectCheckPlan {
  const child = codingChildren(runId).at(-1);
  if (!child) return { checks: [], inputs: [], notes: ["No worker handoff yet; only structured acceptance and artifact checks are available."] };
  const row = store().prepare("SELECT plan FROM coding_verification_plans WHERE run_id=?").get(child.id) as { plan: string } | undefined;
  if (!row) throw new Error("The worker has no pinned verification handoff. Dispatch a worker to produce a current handoff before running project checks; no parent command was executed.");
  return JSON.parse(row.plan) as ProjectCheckPlan;
}

/**
 * What the coordinator's verify_task found for a worker's batch, kept with the contract it ran under. The
 * coordinator's saved verification is cleared at every dispatch and handback, so without this the result of an
 * earlier batch exists only as the text of a tool result. The batch is the latest one that did work, and a later
 * verification of the same batch replaces the earlier one. A check stopped before it finished, or run before any
 * batch ended, is no batch's outcome; for a run that is not a coding coordinator's there are no batches.
 */
export function recordCoordinatorVerification(runId: string | undefined, verification: Verification) {
  if (!runId || verification.cancelled || !verification.contractHash) return;
  const batch = codingChildren(runId).filter(child => child.ended && !workerModelUnavailable(child)).at(-1);
  if (!batch) return;
  store().prepare(`INSERT INTO coding_batch_verifications VALUES (?,?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET
    contract_hash=excluded.contract_hash, passed=excluded.passed, failed_checks=excluded.failed_checks, checked_at=excluded.checked_at`)
    .run(batch.id, verification.contractHash, verification.passed ? 1 : 0, JSON.stringify(failedChecks(verification.results)), verification.checkedAt);
}

/** The coordinator's latest verification of a batch (recordCoordinatorVerification); null when it has not verified that batch. */
export function coordinatorVerification(batchRunId: string): VerificationOutcome | null {
  const row = store().prepare("SELECT contract_hash, passed, failed_checks FROM coding_batch_verifications WHERE run_id=?").get(batchRunId) as
    { contract_hash: string; passed: number; failed_checks: string } | undefined;
  return row ? { contractHash: row.contract_hash, passed: row.passed === 1, failedChecks: JSON.parse(row.failed_checks) } : null;
}
