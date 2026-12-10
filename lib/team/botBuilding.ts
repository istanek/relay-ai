import { db } from "../storage/db";

/**
 * Whether this conversation has asked for a new bot, which decides if create_bot travels with it.
 *
 * A tool definition is sent with every single request, so a tool nobody uses is a tax on every
 * message of every chat. Bot building is rare and deliberate: the conversation says plainly that
 * it wants one. So the catalog stays as it was until someone asks.
 *
 * Three consequences worth knowing:
 *
 * - This is a word match, decided before the model sees anything, because the catalog has to be
 *   built first. "Make me a travel bot" is caught; "I need someone for travel" is not, and the
 *   bot will say it cannot. Saying "bot" once fixes it.
 * - A bot's own name is not enough on its own: "uprav Miu" names no bot the list knows, and a Czech name
 *   arrives inflected, so matching the roster would mean guessing at stems. "Uprav bota Miu" works.
 * - The word the bot's settings use for what a bot is for counts as naming one: "změň Elonovi specializaci",
 *   "change Elon's specialty". A user asked exactly that on 2026-12-10; without the tool the bot answered that the
 *   roster cannot be changed from a chat and saved a note saying so. A word for teammates is not taken: every
 *   request to delegate says it, and most of them also say make, new or change.
 * - It looks at the whole conversation, not the latest message, so the tool stays once it has
 *   appeared. Otherwise it would vanish the moment the user answered the first question about
 *   the bot they just asked for. It also keeps the request prefix stable for the rest of the
 *   chat: llama.cpp and cloud caches reuse the common prefix, and the catalog sits at its front,
 *   so a catalog that changed every turn would throw the cache away every turn.
 */

/** Something that is a bot, in the Czech cases a request uses ("botovi", "botem"), or what its settings call a bot's
 * specialty. The endings are listed, not any letters after the stem: "both" and "bottom" are not bots. */
const SUBJECT = /\b(bot(?:[aeiouyů]|[uů]m|ovi|em|ech)?|agent(?:[aeiouy]|ovi)?|asistent(?:[aeiouy]|ovi)?|specialt(?:y|ies)|specializac[a-z]*)\b/i;
/** Something that brings one into being, or changes one that is. "Change Emil's instructions" asks for a tool too.
 * "Změň", the Czech imperative, ends in a letter of its own and is listed beside "změn" ("změnit", "zmenit"). */
const INTENT = /\b(vytvo[rř]|ud[eě]l|zalo[zž]|vyrob|p[rř]idej|nov[yýaáeéiíoé]|uprav|zm[eě][nň]|p[rř]ejmenuj|nastav|create|make|build|add|set\s?up|new|change|edit|update|rename|configure)/i;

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
