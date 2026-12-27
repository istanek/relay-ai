import { hasRunningRun } from "./db";

/** Replacing credentials or a session would interrupt the agent using it. */
export function integrationBusy() {
  return hasRunningRun();
}
