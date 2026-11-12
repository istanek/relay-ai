/**
 * Which language the reply should be in, decided here instead of by the model.
 *
 * The prompt used to say "answer in the language of the user's latest request" and leave the rest to
 * judgment. That holds on a large model and fails on a small one: a three-word English turn ("yes, go
 * ahead") after a long Czech history came back in Czech, because the instruction was true but
 * outvoted. Naming the language in the prompt - "Write in English." - is not a hint a model weighs
 * against context, it is an instruction.
 *
 * Only Czech and English are decided here, because those are the two this is known to get right.
 * Anything else returns null and the prompt falls back to asking the model, which is today's
 * behaviour: never worse, and a new language is a row in MARKERS plus its own test.
 */
import { isContinuePrompt } from "../agent/continuePrompt";

export type ResponseLanguage = { code: "cs" | "en"; name: string };

/**
 * Function words, not vocabulary: they are frequent, short and hard to avoid. Every word that exists
 * in both languages is left out on purpose - "a", "to", "do", "by", "on", "no", "i", "me" all mean
 * something in each, and one of them in a short message would decide it the wrong way.
 * Czech is matched with diacritics removed, so "můžeš" and "muzes" both count.
 */
const MARKERS: { code: "cs" | "en"; name: string; words: string[] }[] = [
  { code: "cs", name: "Czech", words: [
    "ale", "ano", "aby", "az", "bude", "budes", "byl", "bylo", "chci", "chtel", "ci", "dej", "diky", "ho",
    "jak", "jako", "je", "jeste", "jsem", "jsi", "jsou", "kde", "kdy", "kdyz", "ktery", "ktera", "mam",
    "mas", "mame", "mi", "mne", "muj", "muze", "muzes", "muzu", "na", "nebo", "nejde", "neni", "nez",
    "od", "pak", "pokud", "pro", "proc", "prosim", "pres", "pri", "se", "si", "snad", "tak", "take",
    "tam", "ted", "teda", "tohle", "ty", "udelej", "udelal", "uz", "ve", "vsechno", "za", "ze", "zda",
  ] },
  { code: "en", name: "English", words: [
    "ahead", "also", "an", "and", "any", "anything", "are", "because", "been", "both", "but", "can",
    "check", "could", "did", "does", "each", "every", "for", "from", "give", "goes", "going", "has",
    "have", "how", "into", "is", "it", "its", "just", "let", "like", "make", "many", "much", "must",
    "need", "not", "now", "of", "only", "please", "put", "same", "should", "show", "some", "tell",
    "than", "that", "the", "their", "them", "then", "there", "these", "they", "this", "those", "use",
    "was", "were", "what", "when", "where", "which", "why", "will", "with", "would", "yes", "you", "your",
  ] },
];

const DIACRITICS = /[ěščřžýáíéůúďťňĚŠČŘŽÝÁÍÉŮÚĎŤŇ]/;

/** The user's own words: fenced code, inline code, URLs and paths are not a language choice. */
function prose(text: string): string {
  // A pasted terminal transcript is evidence, not the user's choice of language.
  // Keep prose before/after it; a blank line ends a recognized terminal block.
  let terminal = false;
  const withoutTerminal = text.replace(/```[\s\S]*?```/g, " ").split(/\r?\n/).map(line => {
    if (!line.trim()) { terminal = false; return line; }
    if (/^\s*(?:PS\s+[A-Z]:\\[^>]*>|[A-Z]:\\[^>]*>|\$\s+\S|[\w.-]+@[^\s]+[:~].*[$#]\s|(?:npm|pnpm)\s+(?:ERR!|error\b|WARN\b)|Traceback \(most recent call last\):|\S+\s*:\s*The term .+ is not recognized|(?:Error|Exception|ModuleNotFoundError|ImportError|CommandNotFoundException):)/i.test(line)) terminal = true;
    return terminal ? "" : line;
  }).join("\n");
  return withoutTerminal
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/\b[a-z][\w.+-]*:\/\/\S+/gi, " ")
    .replace(/\S*[\\/]\S*/g, " ");
}

const WORDS = MARKERS.map(marker => ({ ...marker, set: new Set(marker.words) }));

/** Quoted examples belong to the task's data, not its surrounding instructions. */
function requestProse(text: string): string {
  const body = prose(text).replace(/^\s*>[^\n]*(?:\n|$)/gm, " ");
  const unquoted = body
    .replace(/"[^"\n]*"|“[^”]*”|„[^“]*“|‘[^’]*’|‚[^‘]*‘/g, " ")
    .replace(/(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gu, " ");
  // A user can quote their whole request. Keep that request, but do not let a
  // quoted passage decide the language of prose such as: Translate "...".
  return /\p{L}/u.test(unquoted) ? unquoted : body;
}

/**
 * The language of one message, or null when it says nothing either way - "ok", a bare file name, a
 * number. Dominant function words identify the surrounding language; Czech diacritics are a
 * fallback for short requests, not an override for English containing a Czech name or sample.
 */
export function detectLanguage(text: string): ResponseLanguage | null {
  const body = requestProse(text || "");
  const plain = body.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const tokens = plain.match(/[a-z]+/g) ?? [];
  if (!tokens.length) return null;
  const scores = WORDS.map(marker => ({ marker, hits: tokens.filter(token => marker.set.has(token)).length }));
  scores.sort((a, b) => b.hits - a.hits);
  const [best, rest] = scores;
  if (best.hits >= 2 && best.hits > rest.hits) return { code: best.marker.code, name: best.marker.name };
  return DIACRITICS.test(body) ? { code: "cs", name: "Czech" } : null;
}

/**
 * The language to answer in, given the conversation's user messages oldest first. The newest message
 * that says anything decides; "ok" or a pasted path keeps whatever the user was speaking before it,
 * which is the rule the prompt always stated and never enforced. Continue's own English sentence is
 * the app speaking, not the user, so it decides nothing (lib/agent/continuePrompt.ts).
 */
export function responseLanguage(userMessages: string[]): ResponseLanguage | null {
  for (let index = userMessages.length - 1; index >= 0; index--) {
    if (isContinuePrompt(userMessages[index] ?? "")) continue;
    const found = detectLanguage(userMessages[index]);
    if (found) return found;
  }
  return null;
}
