import { db, getRun } from "@/lib/storage/db";
import { taskContext, taskEvents } from "@/lib/team/taskCoordinator";
import { operationsForRun } from "@/lib/tools/toolOperations";
import { getBot } from "@/lib/team/bots";
import { jevUsageForRun, jevUsageForTask } from "@/lib/review/jevUsage";
import { runHealth } from "@/lib/agent/runHealth";
import { independentObservation } from "@/lib/agent/spectreObservation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params, run = getRun(id);
  if (!run) return Response.json({ error: "No such run." }, { status: 404 });
  const task = taskContext(id);
  const health = runHealth(id);
  const independent = independentObservation(id);
  if (!task) return Response.json({ task: null, attempts: [], events: [], operations: [], health, independent, jevUsage: jevUsageForRun(id) }, { headers: { "cache-control": "no-store" } });
  const after = Number(new URL(request.url).searchParams.get("after") || 0);
  return Response.json({ task: { ...task, ownerBotName: getBot(task.ownerBotId).name },
    attempts: db().prepare("SELECT run_id,work_key,attempt_no,previous_run_id,parent_run_id,state,started,ended FROM task_attempts WHERE task_id=? ORDER BY started,run_id").all(task.taskId),
    events: taskEvents(id, Number.isFinite(after) ? after : 0), operations: operationsForRun(id), health, independent, jevUsage: jevUsageForTask(id) }, { headers: { "cache-control": "no-store" } });
}
