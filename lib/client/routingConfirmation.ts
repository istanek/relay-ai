export type RoutingDecision = "transfer" | "stay" | "cancel";

/**
 * How long the composer waits for the routing answer before it sends the request to the current bot. The server ends the
 * decision by itself: after 25 s of the models' own time, or after the first-byte allowance (180 s unless
 * LLM_FIRST_BYTE_SECONDS says otherwise) when the model must load first, not counting a wait for a local model that
 * answers another chat (lib/team/currentModelRouting.ts). The 30 s this was cut both short.
 */
export const ROUTING_WAIT_MS = 4 * 60_000;

/** The seconds after which the card under the message box counts them: a shorter wait is not worth a number. */
export const ROUTING_COUNTED_AFTER_S = 5;
/** The seconds after which the card says why the answer takes so long. An awake, free model answers within a few. */
export const ROUTING_REASON_AFTER_S = 8;

/**
 * What the card under the message box says `seconds` after the routing question went out (app/RoutingProgress.tsx): a
 * heading, and under it what is happening. Routing is a preflight, so the second line also says that the draft is kept
 * and that the task has not started.
 *
 * The question waits for its model like any other request, so one that must load first, or that is answering another
 * chat, takes a minute or more: after a few seconds the heading says so, instead of looking stuck. The request has one
 * answer, at its end, and nothing before it tells the page which of the two it is, so the heading names both.
 */
export function routingProgressText(seconds: number): { heading: string; detail: string } {
  return {
    heading: seconds >= ROUTING_REASON_AFTER_S ? "Choosing who handles this task… its model is still loading or busy."
      : "Choosing who handles this task…",
    detail: seconds >= ROUTING_COUNTED_AFTER_S ? `Waiting for the routing service · ${seconds}s. Your task has not started yet.`
      : "Checking the available team. Your draft is saved.",
  };
}

/**
 * Confirm a change of assigned bot, and a coding team that another bot would lead (`leadBotId`, its coordinator). In the
 * chat of the bot that is to write the code the assigned bot stays the same, but the coordinator would plan first and
 * review afterwards, on its own model: the user asked one bot and another one starts. So that chat asks too, whether
 * its bot writes alone or with the reviewer. Other work already in the right bot's chat proceeds normally.
 */
export function needsRoutingConfirmation(currentBotId: string, targetBotId: string, leadBotId?: string): boolean {
  return targetBotId !== currentBotId || (leadBotId !== undefined && leadBotId !== currentBotId);
}

/** One user decision for one send. Navigation cancels it; neither a timer nor a second click can approve it. */
export function routingDecisionGate(signal: AbortSignal) {
  let settled = false;
  let resolve!: (decision: RoutingDecision) => void;
  const result = new Promise<RoutingDecision>(done => { resolve = done; });
  const choose = (decision: RoutingDecision) => {
    if (settled) return false;
    settled = true;
    signal.removeEventListener("abort", cancel);
    resolve(decision);
    return true;
  };
  const cancel = () => { choose("cancel"); };
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  return { result, choose };
}
