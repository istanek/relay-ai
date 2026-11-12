import { db } from "../storage/db";

/** Includes terminal children: their optional learning may still be finishing. */
export function runFamilyIds(runId: string): string[] {
  return (db().prepare(`WITH RECURSIVE edges(child,parent) AS (
    SELECT run_id,parent_run_id FROM task_attempts WHERE parent_run_id IS NOT NULL
    UNION SELECT run_id,parent_run_id FROM delegated_runs
  ), family(id) AS (SELECT ? UNION SELECT e.child FROM edges e JOIN family f ON e.parent=f.id)
  SELECT id FROM family`).all(runId) as { id: string }[]).map(row => row.id);
}
