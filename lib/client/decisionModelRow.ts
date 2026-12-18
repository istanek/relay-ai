/**
 * What a decision model's row in Local models shows (app/DecisionModelControl.tsx): its one control, and the reason
 * beneath it when there is one. It follows from the state of the app's decision server as the row last read it
 * (lib/review/jevLocalServer.ts, which is about one file at a time), from the row's own action while that is on its
 * way, and from what the row keeps of that action when it failed (actionFailure).
 *
 * This module imports nothing, so that the tests can ask it what a row shows without a browser.
 */
export type DecisionAction = "decision_start" | "decision_stop";
/** The part of the decision server's state that a row reads. */
export type DecisionRead = { running: boolean; starting: boolean; stopping: boolean; file: string | null; error: string | null };
/** `control` is what stands on the row: a disabled Stopping… or Starting…, the Running chip with Stop, or Run. */
export type DecisionRow = { control: "stopping" | "starting" | "running" | "idle"; problem: string };

/**
 * The row of the model `file`. The server's state counts for this row only while it is about this file. A stop under
 * way is shown whoever asked for it, this row, the idle stop or a Run of another model, and comes before a start:
 * a start that is being stopped is on its way out.
 */
export function decisionRow(file: string, decision: DecisionRead | null, busy: DecisionAction | "", failure: string): DecisionRow {
  const mine = decision?.file === file;
  const control = busy === "decision_stop" || (mine && decision?.stopping) ? "stopping"
    : busy === "decision_start" || (mine && decision?.starting) ? "starting" : mine && decision?.running ? "running" : "idle";
  return { control, problem: failure || (mine && !decision?.running ? decision?.error : "") || "" };
}

/**
 * What the row keeps of its own action once that has ended: nothing when it went well, the reason it was answered
 * when it failed, and that the app could not be reached when there was no answer (`answer` is null).
 */
export function actionFailure(action: DecisionAction, answer: { ok: boolean; error?: string } | null): string {
  if (!answer) return "The decision model could not be reached.";
  if (answer.ok) return "";
  return answer.error || (action === "decision_stop" ? "The decision model could not be stopped." : "The decision model could not be started.");
}
