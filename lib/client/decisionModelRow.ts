/**
 * What a decision model's row in Local models shows (app/DecisionModelControl.tsx): its one control, and the reason
 * beneath it when there is one. It follows from the state of the app's decision server as the row last read it
 * (lib/review/jevLocalServer.ts, which is about one file at a time) and from the row's own action while that is on
 * its way.
 *
 * Why a start or a stop failed is the server's to say: its state keeps the reason with the model it is about and
 * ends it when what it says has ended, so a row shows the reason of its own model for exactly as long as the state
 * holds it, whichever row or part of the app asked for the action. The state says two such things apart, because
 * both may hold at once: that the server which runs did not stop when told (`stopError`), and why the last start
 * failed (`error`, for the model `errorFile`). The row itself keeps one thing only, which the server cannot know:
 * that an action of its own got no answer (actionFailure).
 *
 * This module imports nothing, so that the tests can ask it what a row shows without a browser.
 */
export type DecisionAction = "decision_start" | "decision_stop";
/** The part of the decision server's state that a row reads. */
export type DecisionRead = { running: boolean; starting: boolean; stopping: boolean; file: string | null; error: string | null;
  errorFile: string | null; stopError: string | null };
/** `control` is what stands on the row: a disabled Stopping… or Starting…, the Running chip with Stop, or Run. */
export type DecisionRow = { control: "stopping" | "starting" | "running" | "idle"; problem: string };

/**
 * The row of the model `file`. The server's state counts for this row only while it is about this file. A stop under
 * way is shown whoever asked for it, this row, the idle stop or a Run of another model, and comes before a start:
 * a start that is being stopped is on its way out. The reason is the state's when it is about this file: on the row
 * of the server that runs, that it did not stop, which stands whatever was started or asked meanwhile; otherwise why
 * the last start of this model failed. While the row's own action is on its way none is shown: the state was read
 * before that action began, and an action that begins ends the reason before it.
 */
export function decisionRow(file: string, decision: DecisionRead | null, busy: DecisionAction | "", failure: string): DecisionRow {
  const mine = decision?.file === file;
  const control = busy === "decision_stop" || (mine && decision?.stopping) ? "stopping"
    : busy === "decision_start" || (mine && decision?.starting) ? "starting" : mine && decision?.running ? "running" : "idle";
  const said = (mine && decision?.stopError) || (decision?.errorFile === file ? decision.error : "") || "";
  return { control, problem: busy ? "" : failure || said };
}

/**
 * What the row keeps of its own action once that has ended. Nothing when the answer brings the server's state, as
 * every answer of the app does: the reason of a failure is in that state. That the app could not be reached when
 * there was no answer (`answer` is null), and what a failed answer without a state says. The row drops what it kept
 * at its next read of the state: the app has answered, and the state says what is true.
 */
export function actionFailure(action: DecisionAction, answer: { ok: boolean; error?: string; decision?: DecisionRead } | null): string {
  if (!answer) return "The decision model could not be reached.";
  if (answer.ok || answer.decision) return "";
  return answer.error || (action === "decision_stop" ? "The decision model could not be stopped." : "The decision model could not be started.");
}
