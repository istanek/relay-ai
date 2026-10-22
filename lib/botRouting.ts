import { bots, getBot } from "./bots";
import { botIdentity, type BotIdentity, type BotProfile } from "./botTypes";
import { db, getConversation, getConversationDelegation, listMessages } from "./db";
import { judgeSpecialist } from "./typesafe";
import { assertGoogleConversationAccess, inheritGoogleSources } from "./googleWorkspacePolicy";
import type { AgentRun } from "./types";

type Specialty = "images" | "code" | "research" | "review" | "science" | "writing";
export type BotSuggestion = { bot: BotIdentity; reason: string };
export type BotRoutingRequest = { botId: string; message: string; hasImages?: boolean; conversationId?: string; endpoint?: string; model?: string };
const normalized = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const specialtyWords: Record<Specialty, RegExp> = {
  images: /\b(artist|illustrat\w*|graphic designer|image generat\w*|visual art\w*|digital art\w*|malir\w*|ilustr\w*|grafik\w*|vytvar\w*|generov\w* obraz\w*)\b/,
  code: /\b(coder|coding|programmer|programming|software|debugg\w*|implementation|engineering|programator\w*|programovan\w*|vyvoj\w*|implement\w*)\b/,
  research: /\b(research\w*|fact.check\w*|primary sources|investigat\w*|reserse|vyzkum\w*|overovan\w* fakt\w*|zdroj\w*)\b/,
  review: /\b(reviewer|review|critique|critic\w*|second opinion|independent review|recenz\w*|kritik\w*|oponent\w*|posud\w*)\b/,
  science: /\b(scientist|scientific|physic\w*|mathematic\w*|science|vedec\w*|veda|fyzik\w*|matematik\w*)\b/,
  writing: /\b(writer|writing|copywrit\w*|editor|proofread\w*|spisovatel\w*|redaktor\w*|korektur\w*|psani\w*)\b/,
};
const labels: Record<Specialty, string> = { images: "image creation", code: "coding and debugging", research: "research and source checking", review: "independent review", science: "science and mathematics", writing: "writing and editing" };

/** Words that make a message a continuation of work already in this chat, in both the languages this app is used in. */
const FOLLOW_UP = /\b(this|that|it|these|those|above|earlier|previous|again|continue|same|to|toto|ten|tuhle|predchozi|znovu|pokracuj|stejn\w*)\b/;
const mentionsXResearch = (text: string) => /\b(?:x\.com|twitter|x search)\b|\b(?:on|na)\s+x\b/.test(text);

function specialtyScore(bot: BotProfile, specialty: Specialty, xResearch = false) {
  const description = normalized(bot.description), instructions = normalized(bot.instructions);
  // A coordinator's broad list of services should not identify it as a specialist.
  if (/\b(coordinator|generalist|all.purpose|koordinator|univerzalni)\b/.test(description + " " + instructions)) return 0;
  return (specialtyWords[specialty].test(description) ? 3 : 0) + (specialtyWords[specialty].test(instructions) ? 1 : 0)
    + (xResearch && mentionsXResearch(description + " " + instructions) ? 4 : 0);
}

function taskSpecialties(message: string, hasImages: boolean): Specialty[] {
  const text = normalized(message);
  const found: Specialty[] = [];
  if (/\b(draw|paint|illustrate|nakresli|namaluj|ilustruj)\b/.test(text)
    || /\b(create|generate|make|design|vytvor|vygeneruj|navrhni|udelej)\b[^.!?\n]{0,65}\b(image|picture|illustration|logo|poster|artwork|obraz\w*|fotk\w*|ilustr\w*|plakat\w*)\b/.test(text)) found.push("images");
  if (/\b(debug|implement|refactor|naprogramuj|implementuj|refaktoruj)\b/.test(text)
    || /\b(fix|write|build|repair|create|make|oprav|napis|vytvor|udelej)\b[^.!?\n]{0,65}\b(code|bug|test|function|script|component|html|css|javascript|typescript|website|webpage|web app|web page|app|application|kod\w*|chybu|skript\w*|funkci|komponent\w*|aplikac\w*|webov\w*)\b/.test(text)) found.push("code");
  if (/\b(research|investigate|fact.check|prozkoumej|over|vyhledej)\b/.test(text)
    || /\b(find|search|look up|najdi|hledej)\b[^.!?\n]{0,65}\b(sources|evidence|latest|news|papers|studies|zdroj\w*|dukaz\w*|novink\w*|zprav\w*|studie)\b/.test(text)
    || /\b(udelej|proved|zpracuj|napis)\b[^.!?\n]{0,65}\bresers\w*\b/.test(text)) found.push("research");
  if (/\b(review|critique|audit|zhodnot|posud|zkritizuj|recenzuj)\b/.test(text)
    || hasImages && /\b(assess|evaluate|criticism|hodnoceni|kritika)\b/.test(text)) found.push("review");
  if (/\b(solve|derive|prove|explain|vypocitej|vyres|odvod|dokaz|vysvetli)\b[^.!?\n]{0,65}\b(equation|theorem|integral|quantum|relativity|physics|mathematic\w*|rovnic\w*|teorem\w*|integral\w*|kvantov\w*|relativit\w*|fyzik\w*|matematik\w*)\b/.test(text)) found.push("science");
  if (/\b(proofread|copyedit|rewrite|prepis|zrediguj)\b/.test(text)
    || /\b(write|draft|edit|napis|uprav)\b[^.!?\n]{0,65}\b(article|essay|story|copy|speech|clan\w*|esej|povid\w*|text|projev)\b/.test(text)) found.push("writing");
  return found;
}

function explicitRecipient(message: string, roster: BotProfile[]): BotProfile | undefined {
  const text = normalized(message).trim();
  const named = roster.filter(bot => {
    const name = normalized(bot.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^(?:please\\s+|prosim\\s+)?${name}\\s*[,!:]`).test(text)
      || new RegExp(`\\b(?:switch to|transfer (?:this |the task )?to|hand (?:this |the task )?over to|predat (?:to )?|predej (?:to )?|prepni na)\\s+${name}(?=\\s|[,.!?:]|$)`).test(text);
  });
  return named.length === 1 ? named[0] : undefined;
}

function validId(value: unknown): value is string { return typeof value === "string" && value.length > 0 && value.length <= 100; }

/** Revalidate both identities and account grants at the actual transfer boundary. */
export function assertBotRoutingTransfer({ sourceConversationId, targetBotId }: { sourceConversationId: unknown; targetBotId: unknown }) {
  if (!validId(sourceConversationId) || !validId(targetBotId)) throw new Error("Choose an existing conversation and bot for this transfer.");
  const source = getConversation(sourceConversationId);
  if (!source) throw new Error("The original conversation no longer exists.");
  if (getConversationDelegation(source.id)) throw new Error("Delegated worker chats cannot be transferred. Continue the parent task instead.");
  const current = getBot(source.bot_id), target = getBot(targetBotId);
  if (current.computerAccess) throw new Error("Protected computer-assistance bots cannot transfer their task to another bot. Choose another bot in the interface.");
  if (target.id === current.id || !current.teammates.includes(target.id)) throw new Error("This bot is not an allowed teammate. Check the team settings.");
  assertGoogleConversationAccess(source.id, current.id);
  assertGoogleConversationAccess(source.id, target.id);
  return { source, current, target };
}

/** Record provenance only; transfer never copies previous messages or attachments. */
export function bindBotRoutingTransfer(sourceConversationId: string, targetConversationId: string) {
  const target = getConversation(targetConversationId);
  if (!target) throw new Error("The new conversation no longer exists.");
  assertBotRoutingTransfer({ sourceConversationId, targetBotId: target.bot_id });
  inheritGoogleSources(sourceConversationId, targetConversationId, target.bot_id);
}

/** Called before starting the first/next request, including after a grant changes. */
export function assertBotRoutingConversation(conversationId: string) {
  const target = getConversation(conversationId);
  if (!target) throw new Error("This conversation no longer exists.");
  assertGoogleConversationAccess(conversationId, target.bot_id);
}

/** A declined suggestion is an enforced per-run preference, never a profile edit. */
export function keepRunWithCurrentBot(run: AgentRun) {
  const bot: BotProfile = run.bot_snapshot ? JSON.parse(run.bot_snapshot) : getBot(getConversation(run.conversation_id)?.bot_id);
  run.bot_snapshot = JSON.stringify({ ...bot, handoffs: false, instructions: bot.instructions + "\nThe user explicitly chose to keep this request with you. Complete it yourself; do not transfer it to another bot. You may consult allowed teammates through bounded read-only delegation." });
  db().prepare("UPDATE runs SET bot_snapshot=? WHERE id=?").run(run.bot_snapshot, run.id);
}

/**
 * Who this request could be handed to at all: the current bot's teammates, minus the ones a transfer from this
 * conversation may not reach. The word matching below and the judgment that fills in for it (app/api/bots/suggest)
 * work from the same list, so a permission check can never apply to one and not the other.
 */
export function routingRoster(input: BotRoutingRequest): { current: BotProfile; permitted: BotProfile[]; followUp: boolean } {
  const current = getBot(input.botId), roster = current.computerAccess ? [] : bots().filter(bot => current.teammates.includes(bot.id) && bot.id !== current.id);
  if (input.conversationId) {
    const source = getConversation(input.conversationId);
    if (!source || source.bot_id !== current.id || getConversationDelegation(source.id)) throw new Error("Choose the current conversation's bot before checking a teammate.");
    assertGoogleConversationAccess(source.id, current.id);
  }
  const permitted = roster.filter(bot => {
    if (!input.conversationId) return true;
    try { assertBotRoutingTransfer({ sourceConversationId: input.conversationId, targetBotId: bot.id }); return true; } catch { return false; }
  });
  // References to earlier work need the current history; a fresh transfer would lose it.
  const followUp = Boolean(input.conversationId) && FOLLOW_UP.test(normalized(input.message));
  return { current, permitted, followUp };
}

/**
 * The same question, asked of the reviewer, where the words did not answer it.
 *
 * suggestBot matches literal words and deliberately says nothing whenever two specialities match, the scores tie, or
 * the current bot already looks right - which is most real messages. This fills that silence with a judgment over the
 * same permitted roster, and it is still only an offer: the user accepts it, nothing is transferred by a probability.
 * Unlike suggestBot this one reaches the network, so it never throws and never waits long (lib/typesafe.ts).
 */
export async function judgedSuggestion(input: BotRoutingRequest, signal?: AbortSignal): Promise<BotSuggestion | null> {
  const { current, permitted, followUp } = routingRoster(input);
  // The composer is held while this runs, so it is not worth up to 2.5 s on "ok" or "thanks": the audit that approved
  // this fallback drew the line at about forty characters, which is roughly where a request starts describing work.
  if (followUp || !permitted.length || input.message.trim().length < 40) return null;
  const context = input.conversationId
    ? listMessages(input.conversationId).filter(row => row.role === "user" || row.role === "assistant").slice(-4).map(row => ({ role: row.role, text: row.content }))
    : [];
  const judged = await judgeSpecialist({ request: input.message, context, signal, conversationId: input.conversationId,
    current: { id: current.id, name: current.name, description: current.description },
    roster: permitted.map(bot => ({ id: bot.id, name: bot.name, description: bot.description })) });
  if (!judged) return null;
  const chosen = permitted.find(bot => bot.id === judged.botId);
  if (!chosen) return null;
  return { bot: botIdentity(chosen), reason: `${chosen.name}'s role fits this request better than ${current.name}'s. This one is a reviewer's reading of the request, not a keyword match.` };
}

/** Conservative, local routing: no provider calls, prompt forwarding or side effects. */
export function suggestBot(input: BotRoutingRequest): BotSuggestion | null {
  const { current, permitted, followUp } = routingRoster(input);
  const named = explicitRecipient(input.message, permitted);
  if (named) return { bot: botIdentity(named), reason: `You named ${named.name} to take over this request.` };
  if (followUp) return null;
  const specialties = taskSpecialties(input.message, input.hasImages === true);
  if (specialties.length !== 1) return null;
  const specialty = specialties[0];
  const xResearch = specialty === "research" && mentionsXResearch(normalized(input.message));
  const currentScore = specialtyScore(current, specialty, xResearch);
  if (currentScore >= 3 && !xResearch) return null;
  const matches = permitted.map(bot => ({ bot, score: specialtyScore(bot, specialty, xResearch) })).filter(item => item.score >= 3).sort((a, b) => b.score - a.score);
  if (!matches.length || matches.length > 1 && matches[0].score === matches[1].score) return null;
  if (currentScore >= matches[0].score) return null;
  const label = xResearch && mentionsXResearch(normalized(matches[0].bot.description + " " + matches[0].bot.instructions)) ? "research on X.com and Twitter" : labels[specialty];
  return { bot: botIdentity(matches[0].bot), reason: `${matches[0].bot.name} specializes in ${label}, which matches this request.` };
}
