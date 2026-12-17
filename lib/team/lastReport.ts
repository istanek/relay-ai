import { runAnswer } from "../agent/execution";
import { hasGoogleSources } from "../integrations/googleWorkspacePolicy";
import { untrustedResultInRun } from "../tools/untrustedContent";

/**
 * What a run of a repeating task is told about the task's last delivered answer (N10 of the owner's plan for
 * persistent agents; his word of 2026-12-16). Every occurrence opens a chat of its own and was given the task's
 * instructions alone, so a daily summary did not know what it had reported the day before and could repeat it.
 *
 * - Only where the user turned it on for the task (scheduled_tasks.last_report), in the task editor: a task a bot
 *   scheduled and an imported one never have it.
 * - The last answer the task delivered: its newest run that completed or ended for review. The beginning of it,
 *   LAST_REPORT_CHARS at most, and how long the whole was.
 * - Never an answer from a chat that holds Gmail, Drive or Calendar content: the rules for that content go with the
 *   chat (lib/integrations/googleWorkspacePolicy.ts), and the next run's chat would not have them.
 * - An answer can repeat what its run read. The run it is passed to is marked as having read outside content when the
 *   run that wrote it had, by its own tools or by a report passed to it in turn (CARRIED_REPORT in
 *   lib/tools/untrustedContent.ts). The mark is decided here, once, when the run is claimed; the scheduler records it
 *   with the claim (saveCarriedReport in lib/storage/db.ts).
 * - The run's chat does not hold the earlier one, and history_recall reads the run's own chat only: what is told is
 *   all the run has of it.
 *
 * The module reads no table itself: the scheduler hands it the stored run and a reader of a chat's messages.
 */
export const LAST_REPORT_CHARS = 2000;
export type LastReport = { runId: string; at: number; text: string; total: number; outside: boolean };
/** A run that delivered an answer, as the storage gives it (lastDeliveredTaskRun in lib/storage/db.ts). */
export type DeliveredRun = { id: string; conversation_id: string; started: number; ended: number | null };
type Messages = Parameters<typeof runAnswer>[0];

/** Whole characters only: a cut through a surrogate pair would leave half of one. */
function beginning(text: string, chars: number): string {
  const cut = text.slice(0, chars);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** What of the task's last delivered run is passed on, or null when there is nothing to pass on. */
export function lastReport(run: DeliveredRun | undefined, messages: (conversationId: string) => Messages): LastReport | null {
  if (!run || hasGoogleSources(run.conversation_id)) return null;
  const answer = runAnswer(messages(run.conversation_id), run.id).trim();
  if (!answer) return null;
  return { runId: run.id, at: run.ended ?? run.started, text: beginning(answer, LAST_REPORT_CHARS), total: answer.length,
    outside: untrustedResultInRun(run.id) !== null };
}
