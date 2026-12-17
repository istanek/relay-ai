/**
 * A delegated teammate that stands still (stage 5.1 of the owner's plan for the team; his word of 2026-12-18, on the
 * list of what was missing: "do dalsiho release udelej vsechny zbyvajici body co na chybi").
 *
 * The owner of a batch waits for all of its teammates. One that gave no sign of life held the batch until someone
 * stopped it by hand: the user in the Team view, or the owner once the user had written (stop_teammate). Now the app
 * stops it itself and hands its task back as stalled. What happens to the task is the owner's decision: do it, or
 * give it to another teammate in a later batch. The app picks nobody.
 *
 * What counts is the run's last sign of life as the app records it (run_activity.last_signal: a model request
 * starting, output arriving, a step starting or ending) and the user's last answer to an approval of the run.
 * Nothing is inferred from how long a task takes: a teammate that works for an hour and keeps giving signs is not
 * stalled, and neither is one that repeats itself; the run's own progress guard ends that (lib/agent/runProgress.ts).
 *
 * - Outside a step (between steps, or in a model request with nothing arriving): silence for STALL_MS, 15 minutes.
 *   The model stream's own limits act first. A request that is silent for five minutes, or for the first-byte
 *   allowance where the user set a longer one, is cut and asked again once (lib/models/modelStreamWatchdog.ts), so
 *   fifteen minutes of nothing mean that those did not act either. A longer allowance moves this limit with it.
 * - Inside a step: silence for STALL_IN_STEP_MS, 45 minutes. Every step bounds itself well below that: a command ten
 *   minutes, a model that reads a long prompt thirty. Nothing that is merely slow inside its own limit is stopped.
 * - Never: a teammate that has not started (it waits for its turn in the working folder), one that waits for an
 *   approval, one that waits for a place in its model's queue, one whose own teammates still work, one that is
 *   finishing (its answer exists) and one that is already being stopped.
 *
 * Both times are this module's choice and are not measured. They stand above every wait the app already bounds, so
 * the rule acts only where nothing else does: a request, a step or the app's own code that hangs. A teammate that is
 * slow but alive is not this rule's business. Pure: what was recorded in, a verdict out; lib/team/delegation.ts reads
 * the records, looks every STALL_LOOK_MS and stops.
 */

/** The step a model request shows while it waits for a place in its model's queue (lib/agent/llm.ts onQueueWait). */
export const MODEL_SLOT_WAIT = "Waiting for model slot";

export const STALL_MS = 15 * 60_000, STALL_IN_STEP_MS = 45 * 60_000;
/** How far the limit outside a step stays above the model stream's own silence limit. */
export const STALL_MARGIN_MS = 5 * 60_000;
/** How often the teammates of a working batch are looked at. */
export const STALL_LOOK_MS = 30_000;

/** What the app has recorded of a teammate whose run is still working. */
export type TeammateSigns = {
  /** The run's activity: its phase, the label of the step it is in, and its last sign of life. All null until the run
   * has started: a teammate can wait for its turn in the working folder first. */
  phase: string | null; step: string | null; signal: number | null;
  /** When the user last answered an approval of this run; null when none was answered. */
  decided: number | null;
  /** Not 0: an approval of this run waits for the user. */
  asking: number;
  /** Not 0: teammates of its own still work. */
  waitsForTeam: number;
  /** Not null: Stop has been asked for. */
  stopping: number | null;
};

/**
 * For how long a teammate has given no sign of life, when that is long enough to call it stalled; otherwise null.
 * modelSilenceMs: how long the model stream lets a request stay silent before it acts (delegation.ts reads it).
 */
export function stalledFor(signs: TeammateSigns, now: number, modelSilenceMs = 0): number | null {
  if (signs.signal === null || signs.phase === null || signs.phase === "finishing") return null;
  if (signs.asking || signs.waitsForTeam || signs.stopping !== null) return null;
  const inStep = signs.phase === "step";
  if (inStep && signs.step === MODEL_SLOT_WAIT) return null;
  const quiet = now - Math.max(signs.signal, signs.decided ?? 0);
  return quiet >= (inStep ? STALL_IN_STEP_MS : Math.max(STALL_MS, modelSilenceMs + STALL_MARGIN_MS)) ? quiet : null;
}

const STALLED = "Stopped by the app: no sign of life for ";
/** What a teammate stopped this way ends with: its run's reason, which its card shows and its result repeats. */
export const stalledReason = (quietMs: number): string => `${STALLED}${Math.floor(quietMs / 60_000)} minutes.`;
export const endedStalled = (reason: string | null | undefined): boolean => Boolean(reason?.startsWith(STALLED));
/** What the owner reads in the result of a task whose teammate was stopped this way. */
export const STALLED_TASK = "The app stopped this teammate: its run gave no sign of life. Its task is not done. "
  + "Do it yourself, or give it to another teammate in a later delegate_tasks call.";
