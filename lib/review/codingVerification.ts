import { db, getRun } from "../storage/db";
import { codingChildren, codingParentRun } from "../team/codingOrchestrationState";
import { planProjectChecks, type ProjectCheckPlan } from "./projectChecks";

function store() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS coding_verification_plans (
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, plan TEXT NOT NULL)`);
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
