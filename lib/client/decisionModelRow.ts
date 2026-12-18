/**
 * What a decision model's row in Local models shows (app/DecisionModelControl.tsx): its one control, and the reason
 * beneath it when there is one. It follows from the state of the app's decision server as the row last read it
 * (lib/review/jevLocalServer.ts, which is about one file at a time), from the row's own action while that is on its
 * way, and from what that action was answered when it failed.
 *
 * This module imports nothing, so that the tests can ask it what a row shows without a browser.
 */
export type DecisionAction = "decision_start" | "decision_stop";
/** The part of the decision server's state that a row reads. */
export type DecisionRead = { running: boolean; starting: boolean; file: string | null; error: string | null };
/** `control` is what stands on the row: a disabled Stopping… or Starting…, the Running chip with Stop, or Run. */
export type DecisionRow = { control: "stopping" | "starting" | "running" | "idle"; problem: string };

/** The row of the model `file`. The server's state counts for this row only while it is about this file. */
export function decisionRow(file: string, decision: DecisionRead | null, busy: DecisionAction | "", failure: string): DecisionRow {
  const mine = decision?.file === file;
  const control = busy === "decision_stop" ? "stopping" : busy === "decision_start" || (mine && decision?.starting) ? "starting"
    : mine && decision?.running ? "running" : "idle";
  return { control, problem: failure || (mine && !decision?.running ? decision?.error : "") || "" };
}
