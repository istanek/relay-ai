import { codingParentRun, codingTask } from "./codingOrchestrationState";
import { getRun, listAttachments, listMessages } from "./db";
import type { RunReceipt } from "./types";

/** Coding review belongs to the registered orchestrator and deterministic checks.
 * Names, prompt keywords and the selected bot alone never opt a run out of Jev. */
export function codingReviewApplicability(runId?: string): RunReceipt["jevReview"] {
  if (!runId) return undefined;
  const parent = codingParentRun(runId);
  if (!codingTask(runId) && !(parent && codingTask(parent))) return undefined;
  return { applicability: "not_applicable", reason: "coding_orchestration" };
}

const SCREEN_TOOLS = new Set(["view_shared_screen", "read_chrome_tab", "control_shared_window"]);
/** The run's own bookkeeping: rows no answer rests on. */
const NO_EVIDENCE_TOOLS = new Set(["update_plan", "set_task_contract", "review_answer", "learn_run", "recover_output", "recover_stream"]);
/**
 * Jev reads text only (lib/typesafe.ts, images_omitted). A run that worked from the shared screen or a Chrome tab, and
 * from nothing else, has its evidence in pixels Jev never receives: from 2026-10-16, 16 of 26 reviews had images
 * omitted and gave 13 abstentions, most of which held the run for review. The badge stopped meaning anything, and each
 * review was a metered request. Such a run is not sent; its receipt says it was not checked. A run with any other
 * result still is, because that result is text: a search, a file it read or wrote, a command, an MCP call. Every
 * interactive turn of a screen-sharing or Chrome chat opens with a frame (lib/llm.ts), so a screen row next to them
 * decides nothing (review 2026-10-21). So is one with a failed or stopped action: Jev can hold a claimed success
 * against an error it can read.
 */
export function screenReviewApplicability(runId?: string): RunReceipt["jevReview"] {
  const run = runId ? getRun(runId) : null;
  if (!run) return undefined;
  const rows = listMessages(run.conversation_id).filter(row => row.run_id === runId && row.role === "tool");
  if (rows.some(row => row.state === "error" || (!NO_EVIDENCE_TOOLS.has(row.name) && !(row.state === "done" && SCREEN_TOOLS.has(row.name))))) return undefined;
  const screens = rows.filter(row => row.state === "done" && SCREEN_TOOLS.has(row.name)).map(row => row.id);
  if (!screens.length || !listAttachments(screens).some(file => file.kind === "image")) return undefined;
  return { applicability: "not_applicable", reason: "screen_evidence" };
}
