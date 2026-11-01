import { db, listMessages, type ConversationRow, type MessageRow } from "./db";
import { getBot } from "./bots";
import { maskKnownSecrets } from "./secretValues";

const line = (text: string) => text.replace(/[\r\n]/g, " ");

function assistantName(message: MessageRow, fallbackBotId: string): string {
  let botId = fallbackBotId;
  try {
    const snapshot = JSON.parse(message.bot_snapshot || "null");
    if (typeof snapshot?.name === "string" && snapshot.name.trim()) return line(snapshot.name);
    if (typeof snapshot?.id === "string" && snapshot.id) botId = snapshot.id;
  } catch { /* Older messages can have no usable identity snapshot. */ }
  try { return line(getBot(botId).name); } catch { return "Assistant"; }
}

/** The same readable snapshot for a download and an Obsidian note. Never include
 * reasoning, tool arguments/results, attachment contents or rejected responses. */
export function renderChatMarkdown(conversation: ConversationRow, options: { created?: string; runId?: string } = {}): string {
  const created = options.created ?? new Date().toISOString();
  const messages = listMessages(conversation.id).filter(message => (message.role === "user" || message.role === "assistant") && message.state !== "rejected");
  const attachments = new Map<string, string[]>();
  // Read only names, without copying image bytes or document contents into this
  // export. Joining by chat also avoids SQLite's bound-parameter limit on long chats.
  const namesOnly = db().prepare(`SELECT a.message_id, a.name FROM attachments a JOIN messages m ON m.id = a.message_id
    WHERE m.conversation_id = ? AND m.role IN ('user', 'assistant') AND m.state != 'rejected'`)
    .all(conversation.id) as { message_id: string; name: string }[];
  for (const attachment of namesOnly) {
    const names = attachments.get(attachment.message_id) ?? [];
    names.push(line(attachment.name)); attachments.set(attachment.message_id, names);
  }
  const transcript = messages.flatMap(message => {
    const names = attachments.get(message.id) ?? [];
    if (!message.content && !names.length) return [];
    const author = message.role === "user" ? "You" : assistantName(message, conversation.bot_id);
    return [`## ${author} · ${new Date(message.created).toISOString()}\n\n${message.content}${names.length ? `\n\nAttachments (names only): ${names.join(", ")}` : ""}`];
  }).join("\n\n---\n\n");
  const header = `---\nsource: Relay AI\ntype: "chat"\ncreated: ${JSON.stringify(created)}\nchat_id: ${JSON.stringify(conversation.id)}\n${options.runId ? `run_id: ${JSON.stringify(options.runId)}\n` : ""}---\n\n# ${line(conversation.title)}\n\n`;
  // A user may paste a key into ordinary visible text or a model may echo it.
  return maskKnownSecrets(header + "Visible conversation text. Internal reasoning and raw tool payloads are excluded.\n\n" + transcript);
}
