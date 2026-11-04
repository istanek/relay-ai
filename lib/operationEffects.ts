/** Evidence supplied by the adapter which owns the side effect, independent of
 * presentation errors. A settled local function cannot later write a workspace
 * even when a remote service's billing/completion outcome remains unknown. */
export type OperationEffects = {
  dispatch: "not_dispatched" | "rejected" | "dispatched_unknown" | "succeeded";
  localExecutionSettled: boolean;
  localWriteStarted: boolean;
};
export type OperationResource = { kind: "windows-job" | "posix-process-group"; role: "foreground" | "background" | "stdio"; pid: number; started: string; hostPid?: number; hostStarted?: string };
type CommitScope = { runId?: string; operationId?: string; signal?: AbortSignal; assertMayAct?: () => void; recordResource?: (resource: OperationResource) => void; localWriteStarted: boolean };
const shared = globalThis as typeof globalThis & { sparkOperationEffects?: WeakMap<object, OperationEffects>; sparkOperationCommitScope?: AsyncLocalStorage<CommitScope> };
const scopes = () => shared.sparkOperationCommitScope ??= new AsyncLocalStorage<CommitScope>();
const effects = () => shared.sparkOperationEffects ??= new WeakMap<object, OperationEffects>();
export function withOperationEffects<T>(error: T, evidence: OperationEffects): T {
  if (error && (typeof error === "object" || typeof error === "function")) effects().set(error, Object.freeze({ ...evidence }));
  return error;
}
export function operationEffects(error: unknown): OperationEffects | null {
  return error && typeof error === "object" ? effects().get(error) ?? null : null;
}
import { AsyncLocalStorage } from "node:async_hooks";


/** A single attempt fence for every tool-owned local commit. Context is inherited
 * through awaited adapters; delayed work keeps the old attempt's cancellation. */
export function withOperationCommitScope<T>(scope: Omit<CommitScope, "localWriteStarted">, perform: () => T): T {
  return scopes().run({ ...scope, localWriteStarted: false }, perform);
}
export function assertOperationMayCommit(signal?: AbortSignal): void {
  signal?.throwIfAborted();
  const scope = scopes().getStore();
  scope?.signal?.throwIfAborted();
  try { scope?.assertMayAct?.(); }
  catch (error) { throw error instanceof Error && error.name === "AbortError" ? error : new DOMException(error instanceof Error ? error.message : "The owning attempt no longer accepts writes.", "AbortError"); }
  if (scope) scope.localWriteStarted = true;
}
export function operationLocalWriteStarted(): boolean { return scopes().getStore()?.localWriteStarted ?? false; }
export function operationRunId(): string | undefined { return scopes().getStore()?.runId; }
export function operationId(): string | undefined { return scopes().getStore()?.operationId; }
export function recordOperationResource(resource: OperationResource): void { scopes().getStore()?.recordResource?.(resource); }

/** Adapters annotate the original error, preserving cancellation and budget identity. */
export function settledOperationFailure<T>(error: T, dispatch: OperationEffects["dispatch"] = "not_dispatched", localWriteStarted = operationLocalWriteStarted()): T {
  return withOperationEffects(error, { dispatch, localExecutionSettled: true, localWriteStarted });
}
