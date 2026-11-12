import { AsyncLocalStorage } from "node:async_hooks";
import type { VerificationPlan } from "./verification";
import { activeChecks } from "../harness/contract";

// Next may emit this module in more than one server chunk. Share the ALS instance,
// never a process-wide boolean, so one conversation cannot restrict another.
const shared = globalThis as typeof globalThis & { sparkReviewRecoveryScope?: AsyncLocalStorage<boolean> };
const recoveryScope = shared.sparkReviewRecoveryScope ??= new AsyncLocalStorage<boolean>();
/** Carries the coordinator restriction through approval waits to the exact prepared verifier. */
export function withReviewRecoveryScope<T>(active: boolean, action: () => T): T {
  return active ? recoveryScope.run(true, action) : action();
}
export function assertReviewRecoveryVerification(plan: VerificationPlan): void {
  // The harness constructs syntax checks itself: Node --check / isolated Python ast.parse.
  // Project scripts and arbitrary saved commands can perform external actions even when named "test".
  if (recoveryScope.getStore() && ((plan.contract ? activeChecks(plan.contract) : []).some(check => check.kind === "command") || plan.projectChecks.checks.some(check => check.kind !== "syntax"))) {
    throw new Error("Semantic recovery cannot replay command acceptance checks or project runners. No check was started. Retain the recorded evidence and explain the remaining verification requirement.");
  }
}
