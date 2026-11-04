const normalized = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Local action evidence only. This never chooses a bot or calls a model. */
export function explicitCodingAction(message: string): boolean {
  const text = normalized(message);
  return /\b(debug|implement|refactor|naprogramuj|implementuj|refaktoruj)\b/.test(text)
    || /\b(fix|write|build|repair|create|make|oprav|napis|vytvor|udelej)\b[^.!?\n]{0,65}\b(code|bug|test|function|script|component|html|css|javascript|typescript|website|webpage|web app|web page|app|application|kod\w*|chybu|skript\w*|funkci|komponent\w*|aplikac\w*|webov\w*)\b/.test(text);
}

/**
 * A saved team is ownership, not a demand to implement something on every turn.
 * New scopes with a clear edit request use that team; ordinary questions remain
 * with its coordinator and normal tools. Ambiguous requests are not forced
 * through artifact acceptance. Explicit Continue does not use this heuristic.
 */
export function codingFollowUpAction(message: string): boolean {
  const text = normalized(message).trim();
  // These ask for an explanation of an action, rather than authorizing it.
  if (/^(?:please\s+|prosim\s+)?(?:explain\b|vysvetli\b|how (?:do|does|did|can|would|should)\b|what (?:does|is|are|would)\b|why\b|can i\b|should i\b|jak (?:mam|muzu|funguje)\b|co znamena\b|proc\b)/.test(text)
    && !/\b(?:and|then|a pak|potom)\s+(?:please\s+|prosim\s+)?(?:fix|change|add|remove|implement|update|oprav|uprav|pridej|zmen)\b/.test(text)) return false;
  return explicitCodingAction(text)
    || /\b(change|add|remove|update|edit|replace|redesign|improve|fix|repair|make|build|create|implement|refactor|oprav(?:it)?|uprav(?:it)?|zmen(?:it)?|pridej|pridat|odeber|odstran(?:it)?|nahrad(?:it)?|predel(?:ej|at)|vylepsi|udelej|vytvor(?:it)?|implementuj)\b/.test(text);
}
