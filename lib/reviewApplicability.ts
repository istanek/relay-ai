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
const TEXT_SOURCE_TOOLS = new Set(["web_search", "fetch_page", "x_search"]);
/**
 * Jev reads text only (lib/typesafe.ts, images_omitted). A run that worked from the shared screen or a Chrome tab, and
 * from no text source, has its evidence in pixels Jev never receives: from 2026-10-16, 16 of 26 reviews had images
 * omitted and gave 13 abstentions, most of which held the run for review. The badge stopped meaning anything, and each
 * review was a metered request. Such a run is not sent; its receipt says it was not checked. A run that also searched
 * or fetched pages still is, because its sources are text, and so is one with a failed action: Jev can hold a claimed
 * success against an error it can read.
 */
export function screenReviewApplicability(runId?: string): RunReceipt["jevReview"] {
  const run = runId ? getRun(runId) : null;
  if (!run) return undefined;
  const rows = listMessages(run.conversation_id).filter(row => row.run_id === runId && row.role === "tool");
  if (rows.some(row => row.state === "error" || TEXT_SOURCE_TOOLS.has(row.name))) return undefined;
  const screens = rows.filter(row => row.state === "done" && SCREEN_TOOLS.has(row.name)).map(row => row.id);
  if (!screens.length || !listAttachments(screens).some(file => file.kind === "image")) return undefined;
  return { applicability: "not_applicable", reason: "screen_evidence" };
}
