import { sceneTopic } from "./sceneSkills";
import { db } from "../storage/db";
import { wantsBotBuilding, wantsBotInstructions } from "../team/botBuilding";

/**
 * Tools that join a conversation only once it has asked for them.
 *
 * A tool definition travels with every single request, so the catalog is a tax on every message of every chat, and
 * `lib/models/localWindowMinimum.ts` turns that tax into the smallest local model anybody can use. Every tool added raises it
 * for everybody, whether or not they use it: `create_bot` raised the floor by a thousand tokens before it was taken
 * out this way, and the catalog grows on its own as MCP servers, skills and Google tools arrive.
 *
 * So this is the general form of what `create_bot` already did. A tool here is rare, deliberate, and nothing anybody
 * wants offered unprompted - an agent that spontaneously installs an MCP server is not a feature - which is what makes
 * the trade acceptable: the cost of missing the match is that the agent says it cannot, and saying the word again
 * fixes it. A tool's rules travel with it (lib/prompt/prompts.ts), so a held-back tool also keeps its paragraph out of the head.
 *
 * The words are generous on purpose. Nobody asks to "install an MCP server"; they ask to "connect ComfyUI" or "add
 * Obsidian as a plugin", so connecting, installing and integrating all count. A server that crashed does not.
 * Scheduling comes with any word about later or recurring work ("every morning", "remind me", "každý den"), with a
 * time from now or a named day ("in two hours", "za dvě minuty", "v pondělí"), and with a request for a new chat
 * ("open a new chat", "udělej nový chat"): a task that starts now is how a bot opens one.
 *
 * Three things this inherits from lib/team/botBuilding.ts and does not get to change:
 *
 * - It is a word match, decided before the model sees anything, because the catalog has to be built first.
 * - It reads the whole conversation, not the latest message, so a tool stays once it has appeared - otherwise it
 *   would vanish the moment the user answered the first question about what they just asked for.
 * - That also keeps the request prefix stable for the rest of the chat. llama.cpp and the cloud caches reuse the
 *   common prefix and the catalog sits at its front, so a catalog that changed every turn would throw the cache away
 *   every turn.
 */
export type OnDemandTool = { names: readonly string[]; asked: (text: string) => boolean; why: string };

/** Lowercase and without diacritics, so Czech written with or without accents matches the same words. */
const plain = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
/** Connecting or installing something: an MCP server, a plugin, an integration (English and Czech). */
const INSTALLING = /\bmcp\b|\b(?:connect\w*|integrat\w*|instal\w*|plugins?|pripoj\w*|propoj\w*|integrac\w*|nainstal\w*)/;
/** Skills by name, or the CLI that installs them. */
const SKILLS = /\bskills?\b|\bdovednost\w*/;
const DAY_EN = "monday|tuesday|wednesday|thursday|friday|saturday|sunday", DAY_CS = "pondeli|utery|stredu|ctvrtek|patek|sobotu|nedeli";
/**
 * A time from now or a named day: "in two hours", "next week", "later today", "za dvě minuty", "za hodinu", "pozítří",
 * "v pondělí", "v 15:30". Until 2026-12-18 only a calendar word or a word for repeating brought the tool, so a bot
 * asked "za dvě minuty se vrať do tohoto chatu" had no way to come back and slept in a command for two minutes
 * instead (two real models did, in the trial of the follow-up in a bot's own chat).
 */
const COUNT_EN = "\\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|half\\s+an?|a\\s+few|a\\s+couple\\s+of|several";
const COUNT_CS = "\\d+|jednu|jeden|dve|dva|tri|ctyri|pet|sest|sedm|osm|devet|deset|dvacet|tricet|pul|ctvrt|par|nekolik";
const FROM_NOW = [
  `\\bin\\s+(?:${COUNT_EN})\\s+(?:min(?:ute)?s?|hours?|days?|weeks?|months?)\\b`,
  `\\b(?:next\\s+(?:week|month|${DAY_EN})|(?:on|this)\\s+(?:${DAY_EN})|later\\s+(?:today|tonight|this\\s+\\w+)|(?:again|back)\\s+later)\\b`,
  `\\bza\\s+(?:${COUNT_CS})\\s*(?:min\\w*|hod\\w*|dn[iuy]\\w*|den|tydn\\w*|tyden|mesic\\w*)`,
  /\bza\s+(?:minutu|minutku|hodinu|hodinku|chvili|chvilku|den|tyden|mesic)\b/.source,
  `\\b(?:pozitri|pozdeji|pristi\\s+(?:tyden|mesic|${DAY_CS})|v\\s+(?:${DAY_CS}))\\b`,
  /\bv\s+\d{1,2}[:.]\d\d\b|\bv\s+\d{1,2}\s*hod/.source,
].join("|");
/** Keep an edit request separate from creating a schedule whose job is to update something else. */
const SCHEDULE_NOUN = /\b(?:tasks?|task[uyem]|taskum|ukol\w*|rozvrh\w*|harmonogram\w*|schedul\w*|reminder\w*|pripomink\w*|cron)\b/;
const EDIT = /\b(?:uprav|menit|zmen|prepis|prejmen|presun|posun|preplanuj|aktualiz|edit|updat|chang|reschedul|renam|modif)\w*\b/;
const NEW_SCHEDULE = /\b(?:vytvor\w*|zaloz\w*|naplanuj\w*|nov[yae]|new|create|add|schedule a|set up)\b/;
export function wantsScheduleEdit(text: string) {
  const message = plain(text);
  const edit = message.search(EDIT), create = message.search(NEW_SCHEDULE);
  return edit >= 0 && (create < 0 || edit < create) && (SCHEDULE_NOUN.test(message) || /\b(?:reschedule|preplanuj\w*)\b/.test(message));
}
/** Something that happens later or again, in English and Czech. */
const LATER = new RegExp([
  /\b(?:schedul\w*|remind\w*|recurring|cron|daily|weekly|hourly|monthly|tomorrow|tonight)\b/.source,
  /\bevery\s+(?:day|morning|evening|night|week|month|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d+)\b/.source,
  /\bat\s+\d{1,2}(?::\d\d)?\s*(?:am|pm)\b|\bat\s+\d{1,2}:\d\d\b/.source,
  /\b(?:naplanuj\w*|naplanov\w*|pripomen\w*|pripomin\w*|pravidelne|denne|tydne|mesicne|zitra|vecer|kazd(?:y|ou|e|eho|em)\s+[a-z]+)\b/.source,
  FROM_NOW,
].join("|"));
/**
 * A new chat, in English and Czech. Until 2026-12-17 a bot asked to make a new chat had no tool that could and said
 * so (the owner's report): schedule_task opens a chat, and it was offered only for later or recurring work.
 */
const NEW_CHAT = new RegExp([
  /\b(?:new|another|fresh|separate)\s+(?:chat|conversation|thread)s?\b/.source,
  /\b(?:nov\w*|dalsi\w*|jin\w*|samostatn\w*|zvlast\w*)\s+(?:chat\w*|konverzac\w*|vlakn\w*)/.source,
].join("|"));

export const ON_DEMAND_TOOLS: readonly OnDemandTool[] = [
  { names: ["read_bot_instructions"], asked: wantsBotInstructions, why: "the user wants to edit a teammate's instructions" },
  { names: ["create_bot", "update_bot"], asked: wantsBotBuilding, why: "a conversation has asked for or about a bot" },
  { names: ["install_mcp_server", "mcp_list_servers"], asked: text => INSTALLING.test(plain(text)), why: "a conversation has asked to connect or install something" },
  { names: ["install_skill"], asked: text => SKILLS.test(plain(text)) || INSTALLING.test(plain(text)), why: "a conversation has asked about skills or installing" },
  { names: ["schedule_task"], asked: text => LATER.test(plain(text)) || NEW_CHAT.test(plain(text)) || wantsScheduleEdit(text)
      || /\b(?:tasky|tasku|taskum|moje ukoly|seznam ukolu|my tasks|list tasks|pravideln\w* (?:task|ukol)|(?:vytvor|zaloz)\w* .{0,30}task)\b/.test(plain(text)),
    why: "a conversation has asked about scheduled work, a schedule change, or a new chat" },
];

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
  if (said.some(text => sceneTopic.test(text))) granted.add("read_skill");
  // Keep the small single-image schema for ordinary attachments. Extra modes apply to collections, crops and comparisons.
  if (said.some(text => /\b(?:fot(?:ek|k\w*)|fotograf\w*|photos|crops?|pudorys\w*|vykres\w*|obrazk\w*|contact sheets?|vyrez\w*)/.test(plain(text))
    || /\b(?:images?|pictures?)\b/i.test(text) && /\b(?:folder|directory|compare|comparison|reference|sheet|gallery|region|batch)\b/i.test(text))) {
    granted.add("image-details");
  }
  for (const entry of ON_DEMAND_TOOLS) if (said.some(text => entry.asked(text))) for (const name of entry.names) granted.add(name);
  return granted;
}
