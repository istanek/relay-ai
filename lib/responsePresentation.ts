import type { BotHandoff, BotIdentity } from "./botTypes";

export type ResponsePart = { id: string; bot: BotIdentity; content: string; thinking: string; handoff?: BotHandoff };

/** Keep conversation output separate from the agent's intermediate rounds.
 * A newly started empty round must not replace the latest meaningful update.
 * The original bot identity and all non-empty history remain available.
 */
export function presentResponses(parts: ResponsePart[]) {
  let latest = -1;
  parts.forEach((part, index) => { if (part.content.trim()) latest = index; });
  const visible = parts.flatMap((part, index) => index === latest || part.handoff
    ? [{ ...part, content: index === latest ? part.content : "", thinking: "" }]
    : []);
  const history = parts.flatMap((part, index) => {
    const content = index === latest ? "" : part.content;
    return content.trim() || part.thinking.trim() ? [{ id: part.id, bot: part.bot, content, thinking: part.thinking }] : [];
  });
  return { visible, history, activeMessageId: parts.at(-1)?.id };
}
