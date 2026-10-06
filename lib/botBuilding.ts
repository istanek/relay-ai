import { db } from "./db";

/**
 * Whether this conversation has asked for a new bot, which decides if create_bot travels with it.
 *
 * A tool definition is sent with every single request, so a tool nobody uses is a tax on every
 * message of every chat. Bot building is rare and deliberate: the conversation says plainly that
 * it wants one. So the catalog stays as it was until someone asks.
 *
 * Two consequences worth knowing:
 *
 * - This is a word match, decided before the model sees anything, because the catalog has to be
 *   built first. "Make me a travel bot" is caught; "I need someone for travel" is not, and the
 *   bot will say it cannot. Naming a bot fixes it.
 * - It looks at the whole conversation, not the latest message, so the tool stays once it has
 *   appeared. Otherwise it would vanish the moment the user answered the first question about
 *   the bot they just asked for. It also keeps the request prefix stable for the rest of the
 *   chat: llama.cpp and cloud caches reuse the common prefix, and the catalog sits at its front,
 *   so a catalog that changed every turn would throw the cache away every turn.
 */

/** Something that is a bot. */
const SUBJECT = /\b(bot|bot[aeiouy]|bot[uů]m|agent|agent[aeiouy]|asistent|asistent[aeiouy])\b/i;
/** Something that brings one into being. */
const INTENT = /\b(vytvo[rř]|ud[eě]l|zalo[zž]|vyrob|p[rř]idej|nov[yýaáeéiíoé]|create|make|build|add|set\s?up|new)/i;

export function wantsBotBuilding(text: string): boolean {
  return SUBJECT.test(text) && INTENT.test(text);
}

export function botBuildingRequested(conversationId?: string): boolean {
  if (!conversationId) return false;
  try {
    const rows = db().prepare("SELECT content FROM messages WHERE conversation_id = ? AND role = 'user'").all(conversationId) as { content: string }[];
    return rows.some(row => wantsBotBuilding(row.content));
  } catch {
    // A catalog must still be produced for a conversation that cannot be read; without the tool, as before.
    return false;
  }
}
