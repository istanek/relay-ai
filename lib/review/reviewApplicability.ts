import { codingParentRun, codingTask } from "../team/codingOrchestrationState";
import { readContract } from "../harness/contract";
import { realpathSync } from "node:fs";
import { db, getRun, listAttachments, listMessages } from "../storage/db";
import { taskContext } from "../team/taskCoordinator";
import { splitHandle } from "../prompt/observations";
import { readWorkspaceFile, resolveInside } from "../tools/workspace";
import { sourceReadCoverage } from "./sourceReadCoverage";
import { harnessVerification } from "./reviewEvidence";
import type { RunReceipt } from "../types";
import { BOOKKEEPING_TOOLS, RUN_RECORDS, SCREEN_TOOLS, WORKSPACE_READERS } from "../tools/toolRegistry";

const LOCAL_SOURCE_TOOLS = new Set(WORKSPACE_READERS);
const canonicalPath = (path: string) => { const value = realpathSync(path); return process.platform === "win32" ? value.toLowerCase() : value; };
const jsonObject = (text: string): Record<string, unknown> => {
  try { const value = JSON.parse(text); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
  catch { return {}; }
};

/** Classify the assigned evidence workflow, not the correctness of findings.
 * Only a registered coding task's explicitly designated local-source consultant
 * qualifies. Mixed/research evidence stays with Jev, even for the same bot.
 * Exact full-source coverage, freshness and owner verification remain separate. */
function finalCodeConsultation(runId: string): boolean {
  const task = taskContext(runId), run = getRun(runId);
  if (!task?.parentRunId || !task.contractVersion || !run) return false;
  const parent = getRun(task.parentRunId), coding = codingTask(task.parentRunId);
  if (!parent || coding?.taskId !== task.taskId || !db().prepare(
    "SELECT 1 FROM delegated_runs WHERE run_id=? AND parent_run_id=?").get(runId, parent.id)) return false;
  try {
    if (canonicalPath(run.workspace) !== canonicalPath(parent.workspace)) return false;
    const saved = db().prepare("SELECT payload FROM task_contracts WHERE task_id=? AND version=?")
      .get(task.taskId, task.contractVersion) as { payload: string } | undefined;
    const contract = saved ? readContract(JSON.parse(saved.payload)) : null;
    const botId = jsonObject(run.bot_snapshot ?? "").id;
    const paths = contract?.reviews.filter(review => review.reviewer === botId).flatMap(review => review.paths) ?? [];
    if (!paths.length) return false;
    const rows = listMessages(run.conversation_id).filter(row => row.run_id === runId);
    const calls = new Map<string, { name: string; args: Record<string, unknown> } | null>();
    for (const row of rows) if (row.role === "assistant" && row.tool_calls) {
      const values = JSON.parse(row.tool_calls);
      if (!Array.isArray(values)) return false;
      for (const call of values) {
        if (typeof call?.id !== "string" || typeof call.function?.name !== "string") return false;
        const name = call.function.name;
        if (!LOCAL_SOURCE_TOOLS.has(name) && !NO_EVIDENCE_TOOLS.has(name)) return false;
        calls.set(call.id, calls.has(call.id) ? null : { name, args: jsonObject(call.function.arguments) });
      }
    }
    const tools = rows.filter(row => row.role === "tool" && !NO_EVIDENCE_TOOLS.has(row.name));
    if (tools.some(row => row.state !== "done" || !LOCAL_SOURCE_TOOLS.has(row.name))) return false;
    return paths.some(path => {
      const identity = canonicalPath(resolveInside(path, run.workspace));
      const current = readWorkspaceFile(path, run.workspace);
      const reads: Record<string, unknown>[] = [];
      for (const row of tools) {
        const call = calls.get(row.tool_call_id);
        if (row.name !== "read_file" || call?.name !== row.name || typeof call.args.path !== "string") continue;
        const value = jsonObject(splitHandle(row.content).content);
        if (value.error || value.sha256 !== current.sha256 || typeof value.path !== "string") continue;
        if (canonicalPath(resolveInside(call.args.path, run.workspace)) !== identity
          || canonicalPath(resolveInside(value.path, run.workspace)) !== identity) continue;
        reads.push(value);
      }
      // One actual source range establishes the workflow; it does not establish
      // completed review. The unchanged finalReviewEvidence gate requires every
      // current line, subsequent findings, and a completed consultation.
      return sourceReadCoverage(reads, current.content).ranges.length > 0;
    });
  } catch { return false; } // Unavailable or malformed evidence never opts out.
}

/** Coding review belongs to the registered orchestrator and deterministic checks.
 * Names, prompt keywords and the selected bot alone never opt a run out of Jev. */
export function codingReviewApplicability(runId?: string): RunReceipt["jevReview"] {
  if (!runId) return undefined;
  const parent = codingParentRun(runId);
  if (!codingTask(runId) && !(parent && codingTask(parent)) && !finalCodeConsultation(runId)) return undefined;
  return { applicability: "not_applicable", reason: "coding_orchestration" };
}

/** The run's own bookkeeping: rows no answer rests on. */
const NO_EVIDENCE_TOOLS = new Set([...BOOKKEEPING_TOOLS, ...RUN_RECORDS]);
/**
 * Jev reads text only (lib/review/typesafe.ts, images_omitted). A run that worked from the shared screen or a Chrome tab, and
 * from nothing else, has its evidence in pixels Jev never receives: from 2026-10-16, 16 of 26 reviews had images
 * omitted and gave 13 abstentions, most of which held the run for review. The badge stopped meaning anything, and each
 * review was a metered request. Such a run is not sent; its receipt says it was not checked. A run with any other
 * result still is, because that result is text: a search, a file it read or wrote, a command, an MCP call. Every
 * interactive turn of a screen-sharing or Chrome chat opens with a frame (lib/agent/llm.ts), so a screen row next to them
 * decides nothing (review 2026-10-21). So is one with a failed or stopped action: Jev can hold a claimed success
 * against an error it can read.
 *
 * A picture is the same case (owner's report of 2026-12-14): the user attached an image, the bot opened it with
 * view_image and said what it shows, and Jev, given the file's name and size and no pixel, flagged the answer as a
 * completion claim without supporting evidence at 0.82. An answer that rests on pictures alone, ones the user attached
 * to this run's request or ones the run opened, is not sent either, with a reason of its own. A request that also
 * carries a document, and a run with any result in text, is still reviewed.
 */
const PICTURE_TOOLS: readonly string[] = [...SCREEN_TOOLS, "view_image"];
export function screenReviewApplicability(runId?: string): RunReceipt["jevReview"] {
  const run = runId ? getRun(runId) : null;
  if (!run) return undefined;
  const own = listMessages(run.conversation_id).filter(row => row.run_id === runId), rows = own.filter(row => row.role === "tool");
  const picture = (row: { name: string; state: string }) => row.state === "done" && PICTURE_TOOLS.includes(row.name);
  if (rows.some(row => row.state === "error" || (!NO_EVIDENCE_TOOLS.has(row.name) && !picture(row)))) return undefined;
  const pictured = (names: readonly string[]) => rows.filter(row => row.state === "done" && names.includes(row.name)).map(row => row.id);
  if (listAttachments(pictured(SCREEN_TOOLS)).some(file => file.kind === "image")) return { applicability: "not_applicable", reason: "screen_evidence" };
  const files = listAttachments([...pictured(["view_image"]), ...own.filter(row => row.role === "user").map(row => row.id)]);
  if (files.length && files.every(file => file.kind === "image")) return { applicability: "not_applicable", reason: "image_evidence" };
  return undefined;
}

/**
 * An answer that says a task was scheduled (owner's report of 2026-12-18). Asked "Za dvě minuty se vrať do tohoto
 * chatu a napiš mi, kolik je hodin", the bot scheduled the follow-up, the owner confirmed it on its card, and the bot
 * said that the run would start in two minutes. Jev read that as an answer that does not address the request (0.86)
 * and the chat showed "Review needed". The request is not answered yet, and is not meant to be: the work was put off
 * with the user's own confirmation, and the answer is the notice of that. The same holds for a new chat the bot
 * opens and for a repeating task: the run that does the work is reviewed when the task runs.
 *
 * So a run in which schedule_task created a task, which only happens once the user confirmed it, and which did nothing
 * else, is not sent to the final review, with a reason of its own. A schedule the user declined, or one that failed,
 * creates nothing and the answer is reviewed as any other.
 *
 * "Nothing else" is the owner's decision of 2026-12-19. Until then the notice excused the whole run, whatever else it
 * had done: a run that searched, wrote a file or ran a command and ended by scheduling something had all of that pass
 * unreviewed. It is read off the run's own tool rows, as screenReviewApplicability reads them: beside schedule_task
 * only what is no work of the run may stand. That is its bookkeeping, and the frame the app itself takes before the
 * first round of every interactive turn in a chat that shares a screen or a Chrome tab (lib/agent/llm.ts): the bot did
 * not ask for it, and with it counted no notice in such a chat was excused (review of 2026-12-19). The same holds for
 * the verification the harness runs itself before the review when the chat has a contract whose checks are stale
 * (lib/agent/runLoopCompletion.ts): the earlier work of the chat is checked, the run did none. Any other result is
 * work, a look at the screen the bot took itself, a picture it opened and a verification it called too, and so is any
 * call that failed, except a schedule: one that was declined or refused beside the one that was confirmed changes
 * nothing. What an answer says beyond the notice without calling a tool is not seen here.
 */
export function scheduledTaskApplicability(runId?: string): RunReceipt["jevReview"] {
  const run = runId ? getRun(runId) : null;
  if (!run) return undefined;
  const saved = (content: string) => {
    try {
      const { status, approved } = JSON.parse(content);
      return status === "created" || (status === "updated" && approved === true);
    } catch { return false; }
  };
  const rows = listMessages(run.conversation_id).filter(row => row.run_id === runId && row.role === "tool");
  // A call the run makes for itself is known by its id (recordRunCall, lib/agent/runLoopDispatch.ts): the app's frame, and
  // the verification the harness runs by itself. A model's call of the same tool carries the provider's id.
  type Row = { name: string; tool_call_id: string };
  const own = (row: Row, kinds: readonly string[]) => kinds.some(kind => row.tool_call_id.startsWith(`${kind}_`));
  const appFrame = (row: Row) => SCREEN_TOOLS.includes(row.name) && own(row, ["screen_context"]);
  const noWork = (row: Row) => NO_EVIDENCE_TOOLS.has(row.name) || appFrame(row) || harnessVerification(row);
  if (rows.some(row => row.name !== "schedule_task" && (row.state === "error" || !noWork(row)))) return undefined;
  const scheduled = rows.some(row => row.name === "schedule_task" && row.state === "done" && saved(row.content));
  return scheduled ? { applicability: "not_applicable", reason: "scheduled_task" } : undefined;
}
