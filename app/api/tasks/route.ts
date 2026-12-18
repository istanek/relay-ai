import { pendingApprovals } from "@/lib/tools/toolApprovals";
import { changeTask, changeTaskCommands, createTask, updateTask, scheduledTasks, startScheduler, taskCommands, taskHistory } from "@/lib/team/scheduledTasks";
import { cronDates } from "@/lib/team/cronSchedule";
import { autonomyState, setAutonomyPaused, stopEverything } from "@/lib/team/autonomy";
import { forgetSelfAdjustment, undoSelfAdjustment } from "@/lib/review/selfAdjust";
import { sameOriginJson } from "@/lib/security/http";
import { triggerChecked, triggerFolder } from "@/lib/team/taskTrigger";
import { pageState, triggerPage } from "@/lib/team/pageTrigger";
import { mailState, triggerMail } from "@/lib/team/mailTrigger";
import type { ScheduledTask } from "@/lib/team/taskTypes";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** What the page gets of a task's condition: the folder, the web page or the Gmail search, when it was last checked
 * and why a check failed; not the listing, the fingerprint or the message ids the check keeps. */
const triggerForPage = (task: ScheduledTask) => ({ trigger_state: "", trigger_folder: triggerFolder(task) ?? "", trigger_page: triggerPage(task) ?? "",
  trigger_mail: triggerMail(task) ?? "", trigger_checked: triggerChecked(task),
  trigger_error: (task.trigger_kind === "mail" ? mailState(task.trigger_state) : pageState(task.trigger_state))?.error ?? "" });
export async function GET() {
  startScheduler();
  return Response.json({ autonomy: autonomyState(), tasks: scheduledTasks().map(task => ({ ...task, ...triggerForPage(task), ...taskCommands(task.id), history: taskHistory(task.id), waiting: task.active_run ? pendingApprovals((taskHistory(task.id) as { id: string; conversation_id: string }[]).find(run => run.id === task.active_run)?.conversation_id || "").length > 0 : false })) }, { headers: { "cache-control": "no-store" } });
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Tasks require a same-origin JSON request." }, { status: 403 });
  try {
    const body = await request.json();
    if (!body || typeof body !== "object") throw new Error("Expected task details.");
    if (body.action === "preview") return Response.json({ dates: cronDates(body.cron, body.timezone) });
    // Work without the user as a whole (lib/team/autonomy.ts): pause it, resume it, or stop every run and pause.
    if (body.action === "autonomy_pause") setAutonomyPaused(true);
    else if (body.action === "autonomy_resume") setAutonomyPaused(false);
    else if (body.action === "stop_everything") stopEverything();
    // The user's word on a change the app made by itself (lib/review/selfAdjust.ts): undo takes back one that applies,
    // forget removes the record of one that no longer does. The list is part of the diagnostics report.
    else if (body.action === "adjustment_undo" && typeof body.id === "string") {
      if (!undoSelfAdjustment(body.id)) throw new Error("This change no longer applies.");
    } else if (body.action === "adjustment_forget" && typeof body.id === "string") {
      if (!forgetSelfAdjustment(body.id)) throw new Error("Undo this change before forgetting it.");
    }
    // The commands the user allowed a task (lib/tools/untrustedContent.ts): remove one, or lift the hold on them.
    else if (body.action === "command_forget" && typeof body.id === "string" && typeof body.command_id === "string") {
      changeTaskCommands(body.id, { forget: body.command_id });
    } else if (body.action === "commands_release" && typeof body.id === "string") changeTaskCommands(body.id, { release: true });
    else if (body.action === "create") createTask(body);
    else if (body.action === "update" && typeof body.id === "string") updateTask(body.id, body);
    else if (typeof body.id === "string" && ["pause", "resume", "run", "stop", "delete"].includes(body.action)) changeTask(body.id, body.action);
    else throw new Error("Unknown task action.");
    startScheduler();
    return GET();
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
}
