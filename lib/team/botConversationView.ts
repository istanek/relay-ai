import type { ResponsePart } from "../client/responsePresentation";

type BotTurn = { responses?: ResponsePart[]; stages: { botId?: string }[]; reply: string; thinking: string };

/** Index of the turn in which this bot most recently took the task over, or -1 when it never received a handoff. */
export function handoffTakeoverIndex(turns: { responses?: ResponsePart[] }[], botId: string): number {
  for (let index = turns.length - 1; index >= 0; index--) if (turns[index].responses?.some(part => part.handoff?.to.id === botId)) return index;
  return -1;
}

/**
 * One turn as a bot sees it, cached per source turn: the chat renders each turn as a memoised component, and a new
 * object on every page render would re-render the whole conversation in every chat that contains a handoff.
 */
const views = new WeakMap<object, Map<string, unknown>>();
function turnForBot<T extends BotTurn>(turn: T, botId: string, takeover: boolean): T {
  const key = `${botId}\n${takeover ? 1 : 0}`;
  let cached = views.get(turn);
  if (!cached) views.set(turn, cached = new Map());
  const hit = cached.get(key) as T | undefined;
  if (hit) return hit;
  let parts = turn.responses ?? [];
  // In the takeover turn, whatever preceded the transfer is the sender's work.
  if (takeover) { let cut = 0; parts.forEach((part, position) => { if (part.handoff?.to.id === botId) cut = position + 1; }); parts = parts.slice(cut); }
  const responses = parts.filter(part => part.bot.id === botId);
  const view = { ...turn, responses, reply: responses.map(part => part.content).join("\n\n"), thinking: responses.map(part => part.thinking).join("\n"), stages: turn.stages.filter(stage => stage.botId === botId) };
  cached.set(key, view);
  return view;
}

/**
 * Presentation only: full history remains available to the model and task ledger.
 * A recipient's view starts where it took the task over; the turns before that
 * are the sender's history, reachable from the handoff banner, however their
 * rows are attributed. The sender's view keeps every turn with its own parts.
 */
export function botConversationTurns<T extends BotTurn>(turns: T[], botId: string, ownerId: string): T[] {
  if (!turns.some(turn => turn.responses?.some(part => part.handoff))) return turns;
  const takeover = handoffTakeoverIndex(turns, botId);
  return turns.flatMap((turn, index) => {
    if (index < takeover) return [];
    const view = turnForBot(turn, botId, index === takeover);
    if (!view.responses?.length && !view.stages.length && !(botId === ownerId && index === turns.length - 1)) return [];
    return [view];
  });
}
