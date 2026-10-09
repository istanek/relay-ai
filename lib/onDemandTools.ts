import { db } from "./db";
import { wantsBotBuilding } from "./botBuilding";

/**
 * Tools that join a conversation only once it has asked for them.
 *
 * A tool definition travels with every single request, so the catalog is a tax on every message of every chat, and
 * `lib/localWindowMinimum.ts` turns that tax into the smallest local model anybody can use. Every tool added raises it
 * for everybody, whether or not they use it: `create_bot` raised the floor by a thousand tokens before it was taken
 * out this way, and the catalog grows on its own as MCP servers, skills and Google tools arrive.
 *
 * So this is the general form of what `create_bot` already did. A tool here is rare, deliberate, and nothing anybody
 * wants offered unprompted - an agent that spontaneously installs an MCP server is not a feature - which is what makes
 * the trade acceptable: the cost of missing the match is that the agent says it cannot, and saying the word again
 * fixes it. `schedule_task` is deliberately *not* here, because "shall I run this every morning?" is worth being
 * offered.
 *
 * Three things this inherits from lib/botBuilding.ts and does not get to change:
 *
 * - It is a word match, decided before the model sees anything, because the catalog has to be built first.
 * - It reads the whole conversation, not the latest message, so a tool stays once it has appeared - otherwise it
 *   would vanish the moment the user answered the first question about what they just asked for.
 * - That also keeps the request prefix stable for the rest of the chat. llama.cpp and the cloud caches reuse the
 *   common prefix and the catalog sits at its front, so a catalog that changed every turn would throw the cache away
 *   every turn.
 */
export type OnDemandTool = { names: readonly string[]; asked: (text: string) => boolean; why: string };

export const ON_DEMAND_TOOLS: readonly OnDemandTool[] = [
  { names: ["create_bot", "update_bot"], asked: wantsBotBuilding, why: "a conversation has asked for or about a bot" },
];

/**
 * What is deliberately not here, and why - because the obvious next candidates are the two biggest schemas in the
 * catalog and it would be easy to add them twice.
 *
 * `install_mcp_server` (687 tokens) and `install_skill` (260) are rare and deliberate, which is the test this is
 * meant to apply, and they were in here for an afternoon. They fail a second test. Bot building works because "bot"
 * is the word people use for it; nobody asks to "install an MCP server", they ask to "connect ComfyUI" or "add
 * Obsidian" - the trigger is the name of a service, and that list is not one anybody can write down. A gate that
 * misses is a capability the agent denies having, and denying it for whichever service the user happened to name is
 * worse than carrying the schema.
 *
 * `schedule_task` (479) fails the first test instead: "shall I run this every morning?" is worth being offered.
 *
 * What is left of the floor is schema size rather than tool count, and that is prose with behaviour attached to it.
 */

/** Every name that is held back until asked for, which is also what the window floor must not count. */
export const ON_DEMAND_NAMES: ReadonlySet<string> = new Set(ON_DEMAND_TOOLS.flatMap(entry => [...entry.names]));

/**
 * Which of them this conversation has asked for. One read of its user messages for all of them, rather than one per
 * tool: this runs while a catalog is being built, which is on the way to every request.
 */
export function onDemandToolsFor(conversationId?: string): ReadonlySet<string> {
  if (!conversationId) return new Set();
  let said: string[];
  try {
    said = (db().prepare("SELECT content FROM messages WHERE conversation_id = ? AND role = 'user'").all(conversationId) as { content: string }[])
      .map(row => row.content);
  } catch {
    // A catalog must still be produced for a conversation that cannot be read; without these, as before.
    return new Set();
  }
  const granted = new Set<string>();
  for (const entry of ON_DEMAND_TOOLS) if (said.some(text => entry.asked(text))) for (const name of entry.names) granted.add(name);
  return granted;
}
