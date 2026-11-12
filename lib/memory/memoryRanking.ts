/** Cheap, local candidate ranking. Semantic selection is a separate, bounded optional request. */
const STOP = new Set("a an and are as at be by can do for from how i in is it me my of on or please that the this to we with you your prosim muzes muzeme bych chci jak je jsem mi na nebo pro se si tak to tu v ve za ze".split(" "));
export function memoryTerms(text: string): string[] {
  return [...new Set((text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])
    .filter(term => term.length > 1 && !STOP.has(term)))].slice(0, 64);
}
export function rankMemory<T>(items: readonly T[], query: string, text: (item: T) => string): { item: T; score: number }[] {
  const terms = memoryTerms(query), documents = items.map(item => ({ item, words: memoryTerms(text(item)) }));
  const frequency = new Map(terms.map(term => [term, documents.filter(doc => doc.words.includes(term)).length]));
  return documents.map(({ item, words }) => ({ item, score: terms.reduce((score, term) => {
    const exact = words.includes(term), prefix = !exact && term.length >= 5 && words.some(word => word.length >= 5 && (word.startsWith(term) || term.startsWith(word)));
    return score + (exact ? 1 : prefix ? 0.3 : 0) * Math.log(1 + items.length / (1 + (frequency.get(term) ?? 0)));
  }, 0) })).sort((a, b) => b.score - a.score);
}
