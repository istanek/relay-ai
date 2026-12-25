import { harnessSettings } from "../storage/harnessSettings";
import { appendTaskEvent } from "../storage/taskSchema";
import { operationsForRun } from "../tools/toolOperations";
import { resolveEndpoint } from "../models/provider";
import { describeError, log } from "../platform/log";
import { CONTINUE_PROMPT } from "./continuePrompt";
import { sendToChat } from "./queuedContinuations";
import { chatsEndedWithApp } from "./runs";
import { commandStore, getUserCommand, hasUndeliveredMessages, startedByCommand } from "./userCommands";

/** A chat left alone for longer than this waits for its Continue: what it was about may no longer hold. */
export const RESTART_CONTINUE_WITHIN_MS = 24 * 3_600_000;
/** How long after the start a chat waits for its model's server, as a scheduled run does (CONTINUE_WAIT_MS). */
export const RESTART_WAIT_MS = 10 * 60_000;

/** The chats whose work ended with the app before this start, the latest first; read once, at the first tick. */
const shared = globalThis as typeof globalThis & { relayRestart?: { left: string[]; since: number; busy: boolean } };
type Ended = ReturnType<typeof chatsEndedWithApp>[number];
const PREFIX = "restart_";

/** Whether nothing speaks against going on without asking. What it refuses keeps its Continue button. */
function mayGoOn(run: Ended, now: number): boolean {
  if (now - run.last > RESTART_CONTINUE_WITHIN_MS) return false;
  // What an action did before the app ended is for the user to look at first, as for a scheduled run.
  if (operationsForRun(run.id).some(operation => ["executing", "outcome_unknown", "remote_outcome_unknown"].includes(operation.state))) return false;
  // A message written for that run and not delivered is back in the composer: the user sends it, or not.
  if (hasUndeliveredMessages(run.id)) return false;
  // This run was started here already and the app died in it: what brought the app down is not tried a third time.
  return run.status !== "interrupted" || !startedByCommand(run.id, PREFIX);
}

/**
 * Chats go on after the app was closed or died in the middle of their work (the setting continueAfterRestart, on unless
 * the user turns it off): each once for a start, as if the user had pressed Continue, one at a tick. Called by the
 * scheduler's tick (lib/team/scheduledTasks.ts), so never in the portable Fixer, which has no scheduler.
 *
 * `serverBusy` says that a local model's server is loading or down. The app loads the last model by itself after a
 * start, so the chat waits for it, for ten minutes at most; every other server is waited for by the run itself
 * (lib/models/modelOutage.ts).
 */
export async function continueChatsAfterRestart(now: number, serverBusy: (baseUrl: string) => boolean): Promise<void> {
  const state = shared.relayRestart ??= { left: chatsEndedWithApp().map(run => run.id), since: now, busy: false };
  if (state.busy || !state.left.length) return;
  // Paused work, or the setting off, at any moment of the wait: the chats keep their Continue, also when it is resumed.
  const settings = harnessSettings();
  if (!settings.continueAfterRestart || settings.autonomyPaused || now - state.since > RESTART_WAIT_MS) { state.left = []; return; }
  state.busy = true;
  try {
    for (const id of [...state.left]) {
      const [run] = chatsEndedWithApp(id), drop = () => { state.left = state.left.filter(item => item !== id); };
      if (!run || !mayGoOn(run, now)) { drop(); continue; }
      let baseUrl: string;
      try { baseUrl = resolveEndpoint(run.endpoint).baseUrl; } catch { drop(); continue; }
      if (serverBusy(baseUrl)) continue;
      drop();
      await goOn(run);
      return;
    }
  } finally { state.busy = false; }
}

/** Ordinary chat admission, as for queued messages (./queuedContinuations.ts): no second way to start a run. */
async function goOn(run: Ended) {
  const commandId = `${PREFIX}${run.id}`;
  try {
    const response = await sendToChat({ conversationId: run.conversation_id, commandId, resume: true, message: { content: CONTINUE_PROMPT } });
    if (!response) return;
    const started = response.ok ? getUserCommand(commandId)?.run_id : null;
    if (started && run.task_id) appendTaskEvent(commandStore(), run.task_id, started, "continued_after_restart", { after: run.id, ended: run.status });
    log(started ? "info" : "warn", "chat.continued_after_restart", { runId: started ?? undefined, after: run.id, ended: run.status, status: response.status });
  } catch (error) { log("warn", "chat.continue_after_restart_failed", { after: run.id, ...describeError(error) }); }
}
