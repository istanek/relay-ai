/**
 * A batch of delegated teammates that goes on after its tool call returned.
 *
 * delegate_tasks waits for its whole batch. Until 2026-12-14 a message the user wrote meanwhile waited with it, and
 * "Send now" (lib/agent/steering.ts), which interrupts the step of the round so that the message arrives at once, also
 * stopped every teammate of the batch: their work was thrown away so that the owner could answer. Now a message the
 * user writes while the owner waits for its teammates ends the wait by itself (owner's word of 2026-12-14, after
 * trying it: the message sat in the queue until "Send now" was pressed), "Send now" does the same, and either way the
 * tool call returns, saying that the teammates keep working, and the batch is kept here under the owner's run:
 *
 * - the owner answers the user, with reading tools only while a batch is kept (admitCall in lib/tools/tools.ts): it
 *   must not write where its teammates read;
 * - once the owner has answered, the run collects the batch itself, as a delegate_tasks call of its own
 *   (collectTeamResults in lib/agent/runLoopDispatch.ts), and the results reach the owner the way a batch's results
 *   always do;
 * - while a batch is kept the owner is told how each teammate stands, and may stop one of them (stop_teammate): the
 *   user asked for it, or it is stuck. Its result arrives as stopped, and its task can go to another teammate;
 * - a run that ends while a batch is kept stops the teammates (abandonDetachedBatch): nothing works on without an
 *   owner.
 *
 * While the user writes nothing a batch is awaited as before, and a message written during any other step waits for
 * that step, as before. Pure bookkeeping, one process: a run and its teammates live and end in the process that
 * started them.
 */
export type DetachedBatch = {
  conversationId: string; titles: string[]; detached: number;
  /** Every teammate has returned; the results are still to be collected. */
  finished: boolean;
  /** Settles when every teammate has returned, with what delegate_tasks would have returned. */
  results: Promise<unknown[]>;
  /** Stops the teammates that still work. */
  cancel: (reason: unknown) => void;
};
const store = globalThis as typeof globalThis & { sparkDetachedBatches?: Map<string, DetachedBatch>; sparkTeammateWaits?: Map<string, () => void> };
const batches = (): Map<string, DetachedBatch> => store.sparkDetachedBatches ??= new Map<string, DetachedBatch>();

export function detachBatch(runId: string, conversationId: string, titles: string[], results: Promise<unknown[]>, cancel: (reason: unknown) => void,
  now = Date.now()): DetachedBatch {
  const batch: DetachedBatch = { conversationId, titles, detached: now, finished: false, results, cancel };
  const finish = () => { batch.finished = true; };
  results.then(finish, finish);
  batches().set(runId, batch);
  return batch;
}
/** The batch kept for a run: still working, or finished and not collected. */
export const detachedBatch = (runId: string | undefined): DetachedBatch | undefined => runId ? batches().get(runId) : undefined;
/** Whether the owner of this chat has a batch kept: what offers it the tool that stops one teammate. */
export const keptBatchIn = (conversationId: string | undefined): boolean =>
  Boolean(conversationId) && [...batches().values()].some(batch => batch.conversationId === conversationId && !batch.finished);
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

const waits = (): Map<string, () => void> => store.sparkTeammateWaits ??= new Map<string, () => void>();
/** The owner of this run starts waiting for its teammates. `wrote` resolves when the user writes a message for the run
 * meanwhile; `done` ends the watch. */
export function watchForUser(runId: string): { wrote: Promise<"wrote">; done: () => void } {
  let tell: () => void = () => undefined;
  const wrote = new Promise<"wrote">(resolve => { tell = () => resolve("wrote"); });
  waits().set(runId, tell);
  return { wrote, done: () => { if (waits().get(runId) === tell) waits().delete(runId); } };
}
/** The user queued a message for this run (lib/agent/steering.ts): an owner that waits for its teammates stops
 * waiting. False when the run is not waiting for teammates; its step is then left alone. */
export function userWrote(runId: string): boolean {
  const tell = waits().get(runId);
  if (!tell) return false;
  tell();
  return true;
}

/** The owner's tool that stops one teammate of a kept batch. A bot whose saved toolset has delegate_tasks has it too:
 * saved toolsets predate it, and whoever may start a teammate may stop it. */
export const STOP_TOOL = "stop_teammate";
export const impliedStopTool = (tools: readonly string[] | undefined, name: string): boolean =>
  name === STOP_TOOL && Boolean(tools?.includes("delegate_tasks"));
/** What a teammate stopped this way ends with, which its result tells the owner. */
export const STOPPED_BY_OWNER = "Stopped by the bot that gave it the task.";

/** What the owner reads in the result of the interrupted delegate_tasks call. */
export const TEAMMATES_CONTINUE = "The teammates were not stopped: they keep working on their tasks. Their results are delivered to you as a delegate_tasks "
  + "result after you have replied to the user. Until then you have reading tools only, and stop_teammate for one the user wants "
  + "stopped or that is stuck. Do not start, repeat or redo their tasks.";
/** What a call that is refused while a batch is kept is told. */
export const TEAMMATES_WORKING = "Teammates of the earlier batch are still working in this workspace, or their results have not been delivered yet. "
  + "Until then only reading tools are available. Reply to the user now; the teammates' results follow your reply. Nothing was started.";
