const QUOTE_CLOSERS: Readonly<Record<string, string>> = { '"': '"”“', "„": '“”"', "“": '”"', "«": "»" };
const TERMINAL = /[.!?。！？]/u;

function opensQuote(text: string, index: number): boolean {
  return !!QUOTE_CLOSERS[text[index]] && /\S/u.test(text[index + 1] ?? "")
    && (index === 0 || /[\s([{>—–:*_~]/u.test(text[index - 1]));
}

/** Preserve closing Markdown decoration in its sentence, without treating a filename/glob as emphasis. */
function afterClosingEmphasis(text: string, index: number, start: number): number {
  const open: string[] = [];
  const prefix = text.slice(start, index);
  for (const match of prefix.matchAll(/\*+|_+|~+/gu)) {
    const marker = match[0], at = match.index;
    if ((marker[0] === "~" && marker !== "~~") || marker.length > 3) continue;
    const before = prefix[at - 1] ?? "", after = prefix[at + marker.length] ?? "";
    // Match complete runs, and consume an existing close before considering a new opener.
    // Earlier **closed text** cannot license a later filename glob ending in .*.
    if (open.at(-1) === marker && /\S/u.test(before)) open.pop();
    else if ((!before || /[\s([{>„“"«*_~]/u.test(before)) && /\S/u.test(after)) open.push(marker);
  }
  let end = index;
  for (;;) {
    const marker = /^(\*+|_+|~+)/u.exec(text.slice(end))?.[1];
    if (!marker || open.at(-1) !== marker) return end;
    open.pop();
    end += marker.length;
  }
}

/** Uppercase names can introduce attribution too: “Done.” Alice said is still one sentence. */
function followsAttribution(text: string): boolean {
  return /^(?:[\p{L}\p{M}'’-]+\s+){1,3}(?:said|says|stated|states|wrote|writes|reported|reports|noted|notes|added|adds|explained|explains|uvedl[aoiy]?|uvádí|napsal[aoiy]?|píše|řekl[aoiy]?|říká|dodal[aoiy]?|vysvětlil[aoiy]?)(?=$|[\s.,;:!?])/iu.test(text);
}

/** Conservative sentence spans. Input has links and inline code masked; offsets stay unchanged. */
export function researchSentences(text: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  const quotes: string[] = [];
  let start = 0, depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    let quotedEnding = false;
    if (quotes.length) {
      if (opensQuote(text, index)) { quotes.push(char); continue; }
      if (!QUOTE_CLOSERS[quotes.at(-1)!].includes(char)) continue;
      quotes.pop();
      if (quotes.length) continue;
      quotedEnding = /[.!?。！？][*_~]*$/u.test(text.slice(start, index));
    } else if (opensQuote(text, index)) {
      quotes.push(char);
      continue;
    }
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
    if (depth || (!quotedEnding && !TERMINAL.test(char))) continue;
    let end = index + 1;
    while (TERMINAL.test(text[end] ?? "")) end += 1;
    end = afterClosingEmphasis(text, end, start);
    if (end < text.length && !/\s/u.test(text[end])) continue;
    while (end < text.length && /\s/u.test(text[end])) end += 1;
    if (end === text.length) break;
    const next = text.slice(end).replace(/^[*_~]+(?=\S)/u, "");
    if (quotedEnding && (!/[\p{Lu}\d]/u.test(next[0] ?? "") || followsAttribution(next))) continue;
    if (char === ".") {
      const token = /([\p{L}\p{N}.]+)$/u.exec(text.slice(start, index))?.[1] ?? "";
      // Ordinal dates, titles, initialisms and ordinary abbreviations are not complete sentences.
      if (/^(?:e\.g|i\.e|etc|vs|approx|fig|no|mr|mrs|ms|dr|prof|např|tj|tzn|tzv|resp|č|obr)$/iu.test(token)
        || /^(?:\p{L}\.)*\p{L}$/u.test(token)
        || (/^\d+$/.test(token) && /[\p{Ll}\d]/u.test(text[end]))) continue;
    }
    ranges.push({ start, end }); start = end; index = end - 1;
  }
  if (text.slice(start).trim()) ranges.push({ start, end: text.length });
  return ranges.length ? ranges : [{ start: 0, end: text.length }];
}
