/**
 * Turns an answer into the pieces a voice reads one after another.
 *
 * Two problems, one answer. A synthesiser is paid per request and answers when the whole request is done, so asking it
 * for a six-paragraph reply means silence for as long as it takes to make six paragraphs of audio - which is the wait
 * somebody sitting in front of the screen reads as "it is not working". And an answer is markdown: fences, hashes and
 * asterisks that a voice either reads out loud or stumbles over.
 *
 * So the text is cleaned, then cut at sentence ends into pieces small enough that the first one comes back quickly.
 * The first piece is deliberately the shortest - it is the one standing between the user and the first sound.
 */
const FIRST_CHUNK = 160, LATER_CHUNK = 420, HARD_CAP = 700;

/**
 * The most text one reading will ask a voice for. It is a whole-answer limit, not a per-request one: the pieces below
 * are a way of starting sooner, not a way around the ceiling - a paid synthesiser charges per character, and an answer
 * this long is a document somebody wanted to read, not hear. It lives here rather than in lib/integrations/speak.ts because the
 * browser has to apply it too, and lib/integrations/speak.ts cannot be loaded there.
 */
export const MAX_SPOKEN = 20_000;

function withoutFencedCode(markdown: string): string {
  let fence = "";
  const lines: string[] = [];
  for (const line of markdown.split("\n")) {
    if (fence) {
      if (new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(line)) fence = "";
      continue;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) fence = opening[1];
    else lines.push(line);
  }
  return lines.join("\n");
}

/**
 * Markdown as it should be heard. Fenced code is dropped rather than spelled out: a voice reading a shell command is
 * noise, and the block is on screen anyway. Everything else keeps its words and loses its punctuation.
 */
export function speakableText(markdown: string): string {
  return withoutFencedCode(markdown)
    .replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, " ") // images have nothing to say
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, "$1") // a link is read as its text, never as its URL
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")             // heading marks
    .replace(/^\s{0,3}>\s?/gm, "")                  // quote marks
    .replace(/^\s{0,3}[-*+]\s+/gm, "")              // bullets
    .replace(/^\s{0,3}([0-9]+)[.)]\s+/gm, "$1. ")   // numbered items keep their number
    .replace(/^\s*\|?\s*[-:| ]{6,}\s*\|?\s*$/gm, " ") // table rules
    .replace(/[`*_~]+/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .split("\n").map(line => line.trim()).filter(Boolean).join("\n")
    .trim();
}

/**
 * A "." after one of these never ends a sentence: the words after it belong to the same one. English titles and
 * Latin abbreviations, and the Czech ones a Czech answer is full of - "např.", "tj.", "s.r.o." - which used to cut a
 * reply into separate synthesis requests with a pause after each (audit 2026-10-21).
 */
const NEVER_ENDS = /(?<![\p{L}\p{N}])(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|např|tzv|tj|resp|popř|mj|př|č|čj|str|odst|písm|Ing|Mgr|Bc|MUDr|JUDr|PhDr|RNDr|doc|s\.r\.o|a\.s|spol)$/iu;
/**
 * A "." after these may end a sentence or not - "21. října", "atd. a další" - so the next word decides. A single
 * letter is here because a stream can stop inside "s.r.o." or "e.g." with only "s." or "e." written so far.
 */
const MAY_END = /(?:\p{N}|(?<![\p{L}\p{N}])(?:\p{L}|atd|apod|aj|obr|tab|kap))$/iu;

/**
 * Whether the "." that ends `before` closes a sentence, given `after`, the text after the punctuation. A lowercase
 * word or a number after it continues the sentence: a Czech ordinal date ("21. října"), "např. tohle", "č. 5". Null
 * means the word that decides has not arrived yet, so a stream waits for it rather than guess.
 */
function periodEnds(before: string, after: string, done: boolean): boolean | null {
  if (NEVER_ENDS.test(before)) return false;
  // An initial ("J. Novák") or a list number on its own ("1. První krok").
  if (/(?:^|\s)\p{Lu}$/u.test(before) || /^\s*\d+$/.test(before)) return false;
  const next = /\S/.exec(after)?.[0];
  if (next) return !/[\p{Ll}\p{N}]/u.test(next);
  return done || !MAY_END.test(before) ? true : null;
}

/** One line cut after each sentence end; a "." ends one only when periodEnds says so. */
function lineSentences(line: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  for (const match of line.matchAll(/(?<=[.!?…:;])\s+/g)) {
    const at = match.index;
    if (line[at - 1] === "." && !periodEnds(line.slice(start, at - 1), line.slice(at), true)) continue;
    pieces.push(line.slice(start, at));
    start = at + match[0].length;
  }
  pieces.push(line.slice(start));
  return pieces;
}

/** Sentence ends, newlines, and - only for a sentence longer than the cap - a comma or a space. */
function sentences(text: string): string[] {
  const parts: string[] = [];
  for (const line of text.split("\n")) {
    for (const piece of lineSentences(line)) {
      let rest = piece.trim();
      if (!rest) continue;
      while (rest.length > HARD_CAP) {
        const window = rest.slice(0, HARD_CAP);
        const at = Math.max(window.lastIndexOf(", "), window.lastIndexOf(" - "), window.lastIndexOf(" "));
        const cut = at > HARD_CAP / 3 ? at + 1 : HARD_CAP;
        parts.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      if (rest) parts.push(rest);
    }
  }
  return parts;
}

/**
 * The pieces to synthesise, in order. An empty answer gives an empty list, which the caller reports rather than
 * sending a request for silence.
 */
export function speechChunks(markdown: string): string[] {
  const spoken = speakableText(markdown);
  if (!spoken) return [];
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences(spoken)) {
    const target = chunks.length === 0 ? FIRST_CHUNK : LATER_CHUNK;
    if (current && current.length + 1 + sentence.length > target) { chunks.push(current); current = sentence; }
    else current = current ? `${current} ${sentence}` : sentence;
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * The next synthesis request from a queue of finished sentences. A stream hands sentences over one at a time, and a
 * request per sentence meant a pause after each and a synthesis that took longer than the clip it made (audit
 * 2026-10-21). The first request stays one sentence, because it stands between the user and the first sound; after
 * it, the sentences that arrived while a piece played go out together, up to the size speechChunks uses.
 */
export function nextSpeechRequest(queue: string[], first = false): string | undefined {
  let text = queue.shift();
  while (!first && text !== undefined && queue.length && text.length + 1 + queue[0].length <= LATER_CHUNK) text += ` ${queue.shift()}`;
  return text;
}

/** The prefix whose Markdown structure can no longer be changed by the next token. */
function stableMarkdown(markdown: string, done: boolean): string {
  for (let index = 0; index < markdown.length; index += 1) {
    if (markdown[index] === "\\") { index += 1; continue; }
    if (!done && markdown[index] === "!" && index === markdown.length - 1
      && (index === 0 || /\s/.test(markdown[index - 1]))) return markdown.slice(0, index);
    if (index === 0 || markdown[index - 1] === "\n") {
      const opening = /^( {0,3})(`{3,}|~{3,})[^\n]*(?:\n|$)/.exec(markdown.slice(index));
      if (opening) {
        const marker = opening[2];
        const closing = new RegExp(`^ {0,3}${marker[0]}{${marker.length},}[^\\S\\n]*(?:\\n|$)`, "gm");
        closing.lastIndex = index + opening[0].length;
        const end = closing.exec(markdown);
        if (!end) return markdown.slice(0, index);
        index = end.index + end[0].length - 1;
        continue;
      }
      if (!done && /^ {0,3}[`~]{1,2}$/.test(markdown.slice(index))) return markdown.slice(0, index);
    }
    if (markdown[index] === "`") {
      const marker = /^`+/.exec(markdown.slice(index))![0];
      const end = markdown.indexOf(marker, index + marker.length);
      if (end < 0) return done ? markdown : markdown.slice(0, index);
      index = end + marker.length - 1;
      continue;
    }
    const image = markdown[index] === "!" && markdown[index + 1] === "[";
    if (markdown[index] !== "[" && !image) continue;
    let end = index + (image ? 2 : 1), depth = 1;
    for (; end < markdown.length && depth; end += 1) {
      if (markdown[end] === "\\") { end += 1; continue; }
      if (markdown[end] === "[") depth += 1;
      if (markdown[end] === "]") depth -= 1;
    }
    if (depth || (!done && end === markdown.length)) return markdown.slice(0, index);
    if (markdown[end] === "(") {
      depth = 1; end += 1;
      for (; end < markdown.length && depth; end += 1) {
        if (markdown[end] === "\\") { end += 1; continue; }
        if (markdown[end] === "(") depth += 1;
        if (markdown[end] === ")") depth -= 1;
      }
      if (depth) return markdown.slice(0, index);
    }
    index = end - 1;
  }
  return markdown;
}

export class SpeechSourceChangedError extends Error {
  constructor() { super("The answer changed while it was being read."); this.name = "SpeechSourceChangedError"; }
}

/**
 * Whole-text snapshots in, newly completed sentences out. The unfinished tail stays here until punctuation,
 * a complete line, or finalization arrives. Keeping the emitted prefix also makes repeated snapshots idempotent.
 */
export class StreamingSpeechChunks {
  private source = "";
  private committed = "";
  private total = 0;
  private finished = false;

  update(markdown: string, { done = false }: { done?: boolean } = {}): string[] {
    if (this.finished) return [];
    if (!markdown.startsWith(this.source)) throw new SpeechSourceChangedError();
    this.source = markdown;
    const spoken = speakableText(stableMarkdown(markdown, done));
    if (!spoken.startsWith(this.committed)) throw new SpeechSourceChangedError();
    const tail = spoken.slice(this.committed.length);
    const pieces: string[] = [];
    let start = 0;
    const emit = (end: number) => {
      pieces.push(...sentences(tail.slice(start, end)).filter(piece => /[\p{L}\p{N}]/u.test(piece)));
      start = end;
    };
    for (let index = 0; index < tail.length; index += 1) {
      const char = tail[index];
      if (char === "\n") { emit(index + 1); continue; }
      if (!/[.!?…]/.test(char)) continue;
      let end = index + 1;
      while (end < tail.length && /[.!?…"'”’)]/.test(tail[end])) end += 1;
      // A decimal, an abbreviation, an ordinal date or a list number is not a completed sentence, and a "." whose
      // deciding word has not arrived yet waits for it. The whole run of punctuation is skipped either way, so its
      // second "." is not judged again on its own.
      if ((end < tail.length && !/\s/.test(tail[end])) || (char === "." && !periodEnds(tail.slice(start, index), tail.slice(end), done))) {
        index = end - 1;
        continue;
      }
      emit(end);
      index = end - 1;
    }
    if (done) { emit(tail.length); this.finished = true; }
    this.committed = spoken.slice(0, this.committed.length + start);
    this.total += pieces.reduce((sum, piece) => sum + piece.length, 0);
    if (this.total > MAX_SPOKEN) throw new Error("That is too long to read aloud.");
    return pieces;
  }
}
