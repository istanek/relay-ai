export type RoutingDecision = "transfer" | "stay" | "cancel";

/** A worker-hosted chat still changes responsibility when another bot becomes its coordinator. */
export function needsRoutingConfirmation(currentBotId: string, targetBotId: string, coordinatorBotId?: string): boolean {
  return targetBotId !== currentBotId || Boolean(coordinatorBotId && coordinatorBotId !== currentBotId);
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
