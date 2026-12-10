import { harnessSettings, saveHarnessSettings } from "../storage/harnessSettings";
import { stopAllRuns } from "../agent/runs";
import { unattendedRequestsSince } from "./taskCoordinator";
import { log } from "../platform/log";

/**
 * The switch over work that runs without the user (owner decision 2026-12-10): today a scheduled run and the workers
 * below it. Two things, and no more: the limits of one run (rounds, time, the task's requests) already exist and stay
 * where they are.
 *
 * - **Paused.** Nothing of that work starts until the user resumes it. A schedule keeps its dates and a requested run
 *   stays requested; they start when autonomy is resumed. A run that is already going is not stopped by a pause.
 * - **The hourly limit** (unattendedRequestsPerHour): while the last hour's requests of such work are at the limit,
 *   nothing new of it starts, and a request of a run that is going is refused (lib/team/taskCoordinator.ts).
 *
 * "Stop everything" is the pause together with a stop of every running run, a chat's included: one control for the
 * moment something goes wrong.
 *
 * Whoever starts work without the user asks autonomyState first (lib/team/scheduledTasks.ts tickTasks). Chats a
 * person starts, and Continue, are not asked.
 */
export type AutonomyState = { paused: boolean; requestsPerHour: number; requestsLastHour: number; limitReached: boolean };

export function autonomyState(now = Date.now()): AutonomyState {
  const settings = harnessSettings(), requestsLastHour = unattendedRequestsSince(now - 3_600_000);
  return { paused: settings.autonomyPaused, requestsPerHour: settings.unattendedRequestsPerHour, requestsLastHour,
    limitReached: settings.unattendedRequestsPerHour > 0 && requestsLastHour >= settings.unattendedRequestsPerHour };
}

export function setAutonomyPaused(paused: boolean) {
  if (harnessSettings().autonomyPaused === paused) return;
  saveHarnessSettings({ ...harnessSettings(), autonomyPaused: paused });
  log("info", paused ? "autonomy.paused" : "autonomy.resumed", {});
}

/** Stops every running run of this process and pauses autonomy. Returns how many runs were stopped. */
export function stopEverything(): number {
  setAutonomyPaused(true);
  const stopped = stopAllRuns("Stopped with everything else by the user.");
  log("warn", "autonomy.stopped_everything", { runs: stopped });
  return stopped;
}
