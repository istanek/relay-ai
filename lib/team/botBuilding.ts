import { db, listMessages } from "../storage/db";
import { maskKnownSecrets } from "../security/secretValues";
import type { BotProfile } from "./botTypes";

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

const instructionField = /\b(?:instructions?|persona(?:lity)?|system prompt|instrukc\w*|pokyn\w*|osobnost\w*)\b/i;
const rewriteIntent = /\b(?:translat\w*|rewrit\w*|rephras\w*|revise|prepis\w*|preps\w*|preloz\w*|preklad\w*)\b/i;

export function wantsBotInstructions(text: string): boolean {
  const plain = text.normalize("NFD").replace(/\p{Diacritic}/gu, "");
  return SUBJECT.test(plain) && instructionField.test(plain) && (INTENT.test(text) || rewriteIntent.test(plain));
}

export function wantsBotBuilding(text: string): boolean {
  return (SUBJECT.test(text) && INTENT.test(text)) || wantsBotInstructions(text);
}

function namesBot(request: string, target: BotProfile) {
  return [target.id, target.name].some(value => {
    const literal = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\p{L}\\p{N}_-])${literal}(?![\\p{L}\\p{N}_-])`, "iu").test(request);
  });
}

function previewOnly(request: string) {
  const plain = request.normalize("NFD").replace(/\p{Diacritic}/gu, "");
  return /\b(?:draft|preview|suggest\w*|(?:just|only) show|navrh\w*|neuklad\w*|neprepis\w*|bez ulozeni)\b/i.test(plain)
    || /\b(?:do not|don['’]t|never|without) (?:sav\w*|chang\w*|edit\w*|updat\w*|apply\w*|replac\w*|writ\w*|rewrit\w*|translat\w*)\b/i.test(plain)
    || /\b(?:how (?:can|do|would|should)|what if|before (?:saving|applying)|ask (?:me )?first|jak (?:mohu|mam|se da))\b/i.test(plain);
}

export function instructionTarget(request: string, actor: BotProfile, roster: BotProfile[]) {
  if (!wantsBotInstructions(request)) return;
  const targets = roster.filter(target => actor.teammates.includes(target.id) && !target.computerAccess && namesBot(request, target));
  if (targets.length === 1) return { id: targets[0].id, preview: previewOnly(request) };
}

/** A model may overlook its read tool, promise an edit without saving it, or read back a successful save. */
export function pendingInstructionEdit(conversationId: string, runId: string | undefined, actor: BotProfile, roster: BotProfile[]) {
  if (!runId) return;
  const rows = listMessages(conversationId).reverse();
  const user = rows.findIndex(row => row.role === "user");
  const request = rows[user]?.content ?? "";
  const target = instructionTarget(request, actor, roster);
  if (!target || target.preview || rows[user]?.run_id !== runId) return;
  let read = false;
  for (const row of rows.slice(0, user)) {
    if (row.role !== "tool" || row.run_id !== runId) continue;
    if (row.name !== "read_bot_instructions" && row.name !== "update_bot") continue;
    if (row.state !== "done") return; // A refusal or failed attempt must not trigger another approval.
    try {
      const result = JSON.parse(row.content);
      if (result.id !== target.id) continue;
      if (row.name === "update_bot" && result.changed?.includes("instructions")) return;
      if (row.name === "read_bot_instructions") read = true;
    } catch { /* No usable receipt. */ }
  }
  return { id: target.id, read };
}

/** The catalog stays stable across the chat. Permission to inspect a particular teammate does not. */
export function instructionEdit(conversationId: string, runId: string | undefined, actor: BotProfile | undefined,
  target: BotProfile, mode: "read" | "replace") {
  const rows = listMessages(conversationId).reverse();
  const user = rows.findIndex(row => row.role === "user");
  const request = rows[user]?.content ?? "";
  if (!wantsBotInstructions(request)) {
    if (mode === "replace") return false;
    throw new Error("Ask the user which teammate's instructions to edit.");
  }
  if (!namesBot(request, target) || !actor?.teammates.includes(target.id) || target.computerAccess || actor.id === target.id) {
    throw new Error("Only edit the named, allowed teammate. In Agents, open the agent's Settings and select Instructions.");
  }
  if (maskKnownSecrets(target.instructions) !== target.instructions) {
    throw new Error("These instructions contain a configured secret. In Agents, open the agent's Settings and select Instructions.");
  }
  if (mode === "read") return true;
  if (previewOnly(request)) throw new Error("Show the proposed instructions in chat. This request is for a preview.");
  const read = rows.slice(0, user).find(row => row.role === "tool" && row.name === "read_bot_instructions"
    && row.state === "done" && row.run_id === (runId ?? ""));
  if (read) {
    try {
      const saved = JSON.parse(read.content);
      if (saved.id === target.id && saved.instructions === target.instructions) return true;
    } catch { /* An incomplete read cannot authorize a replacement. */ }
  }
  throw new Error("Call read_bot_instructions for this teammate first. Use the current text and retry if it changed.");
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
