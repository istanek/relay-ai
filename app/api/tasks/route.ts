import { pendingApprovals } from "@/lib/tools/toolApprovals";
import { changeTask, createTask, updateTask, scheduledTasks, startScheduler, taskHistory } from "@/lib/team/scheduledTasks";
import { cronDates } from "@/lib/team/cronSchedule";
import { sameOriginJson } from "@/lib/security/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  startScheduler();
  return Response.json({ tasks: scheduledTasks().map(task => ({ ...task, history: taskHistory(task.id), waiting: task.active_run ? pendingApprovals((taskHistory(task.id) as { id: string; conversation_id: string }[]).find(run => run.id === task.active_run)?.conversation_id || "").length > 0 : false })) }, { headers: { "cache-control": "no-store" } });
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Tasks require a same-origin JSON request." }, { status: 403 });
  try {
    const body = await request.json();
    if (!body || typeof body !== "object") throw new Error("Expected task details.");
    if (body.action === "preview") return Response.json({ dates: cronDates(body.cron, body.timezone) });
    if (body.action === "create") createTask(body);
    else if (body.action === "update" && typeof body.id === "string") updateTask(body.id, body);
    else if (typeof body.id === "string" && ["pause", "resume", "run", "stop", "delete"].includes(body.action)) changeTask(body.id, body.action);
    else throw new Error("Unknown task action.");
    startScheduler();
    return GET();
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
}
