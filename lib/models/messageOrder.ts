import type { ContentPart, Message } from "./provider";

/** Template-based servers can require one leading system message. Keep every
 * instruction, and preserve all user/assistant/tool messages and their order. */
export function systemMessagesFirst(messages: Message[]): Message[] {
  const system = messages.filter(message => message.role === "system");
  if (!system.length || (system.length === 1 && messages[0].role === "system")) return messages;
  const rest = messages.filter(message => message.role !== "system");
  if (system.every(message => typeof message.content === "string" || message.content == null)) {
    return [{ role: "system", content: system.map(message => message.content || "").join("\n\n") }, ...rest];
  }
  const content: ContentPart[] = [];
  for (const message of system) {
    if (content.length) content.push({ type: "text", text: "\n\n" });
    if (typeof message.content === "string") content.push({ type: "text", text: message.content });
    else if (message.content) content.push(...message.content);
  }
  return [{ role: "system", content }, ...rest];
}
