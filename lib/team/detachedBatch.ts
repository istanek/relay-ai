/**
 * A batch of delegated teammates that goes on after its tool call returned.
 *
 * delegate_tasks waits for its whole batch. Until 2026-12-14 "Send now" (lib/agent/steering.ts), which interrupts the
 * step of the round so that a message the user added arrives at once, also stopped every teammate of a running
 * batch: their work was thrown away so that the owner could answer. Now the tool call returns, saying that the
 * teammates keep working, and the batch is kept here under the owner's run:
 *
 * - the owner answers the user, with reading tools only while a batch is kept (admitCall in lib/tools/tools.ts): it
 *   must not write where its teammates read;
 * - once the owner has answered, the run collects the batch itself, as a delegate_tasks call of its own
 *   (collectTeamResults in lib/agent/runLoopDispatch.ts), and the results reach the owner the way a batch's results
 *   always do;
 * - a run that ends while a batch is kept stops the teammates (abandonDetachedBatch): nothing works on without an
 *   owner.
 *
 * Without "Send now" nothing here is used and a batch is awaited as before. Pure bookkeeping, one process: a run and
 * its teammates live and end in the process that started them.
 */
export type DetachedBatch = {
  titles: string[]; detached: number;
  /** Every teammate has returned; the results are still to be collected. */
  finished: boolean;
  /** Settles when every teammate has returned, with what delegate_tasks would have returned. */
  results: Promise<unknown[]>;
  /** Stops the teammates that still work. */
  cancel: (reason: unknown) => void;
};
const store = globalThis as typeof globalThis & { sparkDetachedBatches?: Map<string, DetachedBatch> };
const batches = (): Map<string, DetachedBatch> => store.sparkDetachedBatches ??= new Map<string, DetachedBatch>();

export function detachBatch(runId: string, titles: string[], results: Promise<unknown[]>, cancel: (reason: unknown) => void, now = Date.now()): DetachedBatch {
  const batch: DetachedBatch = { titles, detached: now, finished: false, results, cancel };
  const finish = () => { batch.finished = true; };
  results.then(finish, finish);
  batches().set(runId, batch);
  return batch;
}
/** The batch kept for a run: still working, or finished and not collected. */
export const detachedBatch = (runId: string | undefined): DetachedBatch | undefined => runId ? batches().get(runId) : undefined;
/** The batch is the collector's now. */
export function takeDetachedBatch(runId: string): DetachedBatch | undefined {
  const batch = batches().get(runId);
  batches().delete(runId);
  return batch;
}
/** The run is ending: its teammates are stopped and waited for, so that none works on in a workspace nobody owns. */
export async function abandonDetachedBatch(runId: string | undefined, reason: unknown): Promise<boolean> {
  const batch = runId ? takeDetachedBatch(runId) : undefined;
  if (!batch) return false;
  if (!batch.finished) batch.cancel(reason);
  await batch.results.catch(() => undefined);
  return true;
}

/** What the owner reads in the result of the interrupted delegate_tasks call. */
export const TEAMMATES_CONTINUE = "The teammates were not stopped: they keep working on their tasks. Their results are delivered to you as a delegate_tasks "
  + "result after you have replied to the user. Until then you have reading tools only. Do not start, repeat or redo their tasks.";
/** What a call that is refused while a batch is kept is told. */
export const TEAMMATES_WORKING = "Teammates of the earlier batch are still working in this workspace, or their results have not been delivered yet. "
  + "Until then only reading tools are available. Reply to the user now; the teammates' results follow your reply. Nothing was started.";
