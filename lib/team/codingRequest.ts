const normalized = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Local action evidence only. This never chooses a bot or calls a model. */
export function explicitCodingAction(message: string): boolean {
  const text = normalized(message);
  return /\b(debug|implement|refactor|naprogramuj|implementuj|refaktoruj)\b/.test(text)
    || /\b(fix|write|build|repair|create|make|oprav|napis|vytvor|udelej)\b[^.!?\n]{0,65}\b(code|bug|test|function|script|component|html|css|javascript|typescript|website|webpage|web app|web page|app|application|kod\w*|chybu|skript\w*|funkci|komponent\w*|aplikac\w*|webov\w*)\b/.test(text);
}

/** The words that ask for a change, in English and Czech without accents. */
const ACTION = "change|add|remove|update|edit|replace|redesign|improve|fix|repair|make|build|create|implement|refactor|oprav(?:it)?|uprav(?:it)?"
  + "|zmen(?:it)?|pridej|pridat|odeber|odstran(?:it)?|nahrad(?:it)?|predel(?:ej|at)|vylepsi|udelej|vytvor(?:it)?|implementuj";
/** Words that mean code only with what follows them, which explicitCodingAction decides. */
const CODE_VERB = "write|debug|napis|naprogramuj|refaktoruj";
/** Before one of those words: it names a thing ("the fix", "your last change", "bez oprav") or is denied ("don't change"). */
const NAMED_OR_DENIED = new RegExp("(?:\\b(?:the|a|an|this|that|these|those|your|my|our|its|their|his|her|any|no|each|every|another)\\s+"
  + "(?:last|latest|previous|next|quick|small|minor|major|new|old|good|bad|first|second)?\\s*"
  + "|\\b\\w+n['’]t\\s+|\\b(?:not|never|without|cannot|no\\s+need\\s+to|bez|kolik|nekolik|par|\\d+)\\s+)$");
/** After one of them, when it is not the sentence's first word: the sentence goes on about it ("the change broke it", "nice fix!"). */
const SPOKEN_OF = new RegExp("^\\s*(?:$|[.!?,;:)]"
  + "|(?:is|was|are|were|did|does|do|has|have|had|will|would|should|can|could|failed|broke|works?|worked|looks?|seems?|helped)\\b)");
/** A question that asks for the work itself: "can you add…", "můžeš to opravit?", "would it be possible to…". */
const REQUEST = new RegExp("^(?:(?:please|prosim|ok|okay|hey|ahoj|diky|thanks)[,!]?\\s+)*"
  + "(?:(?:can|could|would|will)\\s+(?:you|we)|(?:is\\s+it|would\\s+it\\s+be)\\s+possible\\s+to"
  + "|muzes|muzete|mohl(?:a|i)?\\s+by(?:s|ste|ch)?|slo\\s+by|dalo\\s+by\\s+se|da\\s+se|je\\s+mozne|bylo\\s+by\\s+mozne)\\s+"
  + "(?:(?:please|also|just|now|then|maybe|quickly|prosim|mi|to|tam|tu|ted|jeste|nam|taky|take|tedy)\\s+)*");

/** One of the words is used to ask: it is not named or denied before it, and the sentence does not go on about it. */
function asks(sentence: string, words: string): boolean {
  return [...sentence.matchAll(new RegExp(`\\b(?:${words})\\b`, "g"))].some(match => {
    const before = sentence.slice(0, match.index), after = sentence.slice(match.index + match[0].length);
    return !NAMED_OR_DENIED.test(before) && !(before.trim() && SPOKEN_OF.test(after));
  });
}

/** A sentence that asks for work on the project. A question does only as a request ("can you…"), not by a word in it. */
function asksForWork(sentence: string): boolean {
  if (/\?["')\]]*$/.test(sentence)) {
    const rest = sentence.replace(REQUEST, "");
    if (rest === sentence) return false;
    return new RegExp(`^(?:${ACTION})\\b`).test(rest) || (new RegExp(`^(?:${CODE_VERB})\\b`).test(rest) && explicitCodingAction(sentence));
  }
  return asks(sentence, ACTION) || (asks(sentence, CODE_VERB) && explicitCodingAction(sentence));
}

/**
 * A saved team is ownership, not a demand to implement something on every turn.
 * New scopes with a clear edit request use that team; ordinary questions remain
 * with its coordinator and normal tools. Ambiguous requests are not forced
 * through artifact acceptance. Explicit Continue does not use this heuristic.
 *
 * Until 2026-12-17 one of the words anywhere in the message was enough, so "Does this make sense?", "Could you tell me
 * why the fix failed?" and "Můžeš mi říct, proč to nejde opravit?" each started a coding run with its contract and
 * verification (the owner's bot reported it). Now a sentence has to ask for the work: a question only as a request,
 * and a word that names a thing or is denied does not count. Everything that was an ordinary request still is.
 */
export function codingFollowUpAction(message: string): boolean {
  const text = normalized(message).trim();
  // These ask for an explanation of an action, rather than authorizing it.
  if (/^(?:please\s+|prosim\s+)?(?:explain\b|vysvetli\b|how (?:do|does|did|can|would|should)\b|what (?:does|is|are|would)\b|why\b|can i\b|should i\b|jak (?:mam|muzu|funguje)\b|co znamena\b|proc\b)/.test(text)
    && !/\b(?:and|then|a pak|potom)\s+(?:please\s+|prosim\s+)?(?:fix|change|add|remove|implement|update|oprav|uprav|pridej|zmen)\b/.test(text)) return false;
  return text.split(/(?<=[.!?])\s+|\n+/).map(sentence => sentence.trim()).filter(Boolean).some(asksForWork);
}
