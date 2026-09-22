import type { ResponsePart } from "./responsePresentation";

type BotTurn = { responses?: ResponsePart[]; stages: { botId?: string }[]; reply: string; thinking: string };
/** Presentation only: full history remains available to the model and task ledger. */
export function botConversationTurns<T extends BotTurn>(turns: T[], botId: string, ownerId: string): T[] {
  if (!turns.some(turn => turn.responses?.some(part => part.handoff))) return turns;
  return turns.flatMap((turn, index) => {
    const responses = turn.responses?.filter(part => part.bot.id === botId) ?? [];
    if (!responses.length && !turn.stages.some(stage => stage.botId === botId) && !(botId === ownerId && index === turns.length - 1)) return [];
    return [{ ...turn, responses, reply: responses.map(part => part.content).join("\n\n"), thinking: responses.map(part => part.thinking).join("\n"), stages: turn.stages.filter(stage => stage.botId === botId) }];
  });
}
