/** Cheap, local candidate ranking. Semantic selection is a separate, bounded optional request. */
const STOP = new Set("a an and are as at be by can do for from how i in is it me my of on or please that the this to we with you your prosim muzes muzeme bych chci jak je jsem mi na nebo pro se si tak to tu v ve za ze".split(" "));
function vocabulary(text: string) {
  const plain = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("\\", "/");
  const words = plain.match(/[\p{L}\p{N}_]+/gu) ?? [];
  // Preserve exact filenames, error codes and package names alongside their individual words.
  const identifiers = plain.match(/[\p{L}\p{N}_]+(?:[./-][\p{L}\p{N}_]+)+/gu) ?? [];
  return new Set([...identifiers, ...words].filter(term => term.length > 1 && !STOP.has(term)));
}
export function memoryTerms(text: string): string[] {
  const terms = [...vocabulary(text)];
  return terms.length <= 64 ? terms : [...terms.slice(0, 32), ...terms.slice(-32)];
}
export function rankMemory<T>(items: readonly T[], query: string, text: (item: T) => string): { item: T; score: number }[] {
  const terms = memoryTerms(query), documents = items.map(item => {
    const words = vocabulary(text(item));
    return { item, words, prefixes: [...words].filter(word => word.length >= 5) };
  });
  const frequency = new Map(terms.map(term => [term, documents.filter(doc => doc.words.has(term)).length]));
  return documents.map(({ item, words, prefixes }) => ({ item, score: terms.reduce((score, term) => {
    const exact = words.has(term), prefix = !exact && term.length >= 5 && prefixes.some(word => word.startsWith(term) || term.startsWith(word));
    const weight = /[./-]/.test(term) ? 2 : 1;
    return score + (exact ? weight : prefix ? 0.3 : 0) * Math.log(1 + items.length / (1 + (frequency.get(term) ?? 0)));
  }, 0) })).sort((a, b) => b.score - a.score);
}

/** Retain the run header and show the matching passage instead of always clipping off the solution. */
export function journalExcerpt(content: string, request: string, limit = 1000) {
  if (content.length <= limit) return content;
  const windows: number[] = [];
  for (let start = 0; start < content.length; start += 550) windows.push(start);
  const best = rankMemory(windows, request, start => content.slice(start, start + 680))[0];
  if (!best.score || !best.item) return content.slice(0, limit);
  const header = Math.floor(limit * 0.3);
  return content.slice(0, header) + "\n[…]\n" + content.slice(best.item, best.item + limit - header - 20);
}

/** For explicit recall, cover distinct names in prior user requests before filling
 * spare space by relevance. Newest first, never match names in model-generated prose. */
export function subjectMatches<T extends { content: string }>(recent: T[], query: string, allowed: (row: T) => boolean): T[] {
  if (!/\b(?:recall|remember|retrieve|previously|preferences|earlier|last time)\b/i.test(query)) return [];
  const names = new Set([...query.matchAll(/(?<![.!?]\s)\b[A-Z][a-z][\w-]*\b/g)]
    .filter(match => match.index > 0).map(match => match[0].toLowerCase()));
  const selected: T[] = [];
  if (names.size < 2) return selected;
  for (const row of recent) {
    const request = row.content.split("\n## Request\n")[1]?.split("\n## Recorded answer\n")[0];
    if (!request || /\?\s*$/.test(request)) continue;
    const words = vocabulary(request);
    const matches = [...names].filter(name => words.has(name));
    if (!matches.length || !allowed(row)) continue;
    selected.push(row);
    for (const name of matches) names.delete(name);
    if (!names.size || selected.length === 4) break;
  }
  return selected;
}
