/** Evidence supplied by the adapter which owns the side effect, independent of
 * presentation errors. A settled local function cannot later write a workspace
 * even when a remote service's billing/completion outcome remains unknown. */
export type OperationEffects = {
  dispatch: "not_dispatched" | "rejected" | "dispatched_unknown" | "succeeded";
  localExecutionSettled: boolean;
  localWriteStarted: boolean;
};
const shared = globalThis as typeof globalThis & { sparkOperationEffects?: WeakMap<object, OperationEffects> };
const effects = () => shared.sparkOperationEffects ??= new WeakMap<object, OperationEffects>();
export function withOperationEffects<T>(error: T, evidence: OperationEffects): T {
  if (error && (typeof error === "object" || typeof error === "function")) effects().set(error, Object.freeze({ ...evidence }));
  return error;
}
export function operationEffects(error: unknown): OperationEffects | null {
  return error && typeof error === "object" ? effects().get(error) ?? null : null;
}
