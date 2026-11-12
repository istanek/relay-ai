import { operationsForRun } from "../tools/toolOperations";
import type { AgentRun, RunReceipt } from "../types";

/** Operation settlement can change after a receipt was saved. Project only that
 * ledger into the read view; never rebuild historical acceptance or artifacts
 * from the conversation's current state. Missing ledger rows prove nothing. */
export function receiptWithCurrentOperations(saved: string, current: NonNullable<RunReceipt["operations"]>): string {
  try {
    const receipt = JSON.parse(saved);
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return saved;
    const original = Array.isArray(receipt.operations) ? receipt.operations : [];
    const byId = new Map(current.map(operation => [operation.id, operation]));
    const seen = new Set<string>();
    const operations = original.map((operation: { id?: string } | null) => {
      if (!operation?.id) return operation;
      seen.add(operation.id);
      return byId.get(operation.id) ?? operation;
    });
    operations.push(...current.filter(operation => !seen.has(operation.id)));
    return JSON.stringify({ ...receipt, operations });
  } catch { return saved; }
}

export function runWithCurrentOperations<T extends AgentRun>(run: T): T {
  return run.receipt ? { ...run, receipt: receiptWithCurrentOperations(run.receipt, operationsForRun(run.id)) } : run;
}
