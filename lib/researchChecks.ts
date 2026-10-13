import type { StateEvidenceItem } from "./reviewEvidence";
import { sourcePassage } from "./researchPassages";
import { researchSentences } from "./researchSentences";
import { githubDocumentIdentity } from "./sourceUrlIdentity";
import { sourcePageIssue } from "./sourcePageQuality";

export type ResearchSourceKind = "page" | "search_snippet" | "provider_report";
export type ResearchSource = {
  url: string; title: string; kind: ResearchSourceKind; text: string; excerpted: boolean; evidenceId: string;
};
export type ResearchContextSource = ResearchSource & { reference: string; provenance: "previous_paragraph" | "earlier_sentence" };
export type ResearchClaimCheck = { id: string; claim: string; sources: ResearchSource[]; reason?: string;
  answer_context?: string; contextual_sources?: ResearchContextSource[] };
export type ResearchChecks = { checks: ResearchClaimCheck[]; omittedClaims: number; unlinkedClaims: number };

const MAX_CHECKS = 6, MAX_CLAIM = 1200, MAX_SOURCES = 4, MAX_SOURCE_TEXT = 3000, MAX_BYTES = 24_000;
const MAX_CONTEXT = 2400;
const PRIORITY: Record<ResearchSourceKind, number> = { page: 3, search_snippet: 2, provider_report: 1 };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Keep path/query distinctions. Fragments address the same fetched page; only exact X/Twitter post aliases merge. */
function urlKey(value: string): string | null {
  if (value.length > 2048 || /[\s\\\u0000-\u001f\u007f]/u.test(value)) return null;
  // Reject path normalization before parsing, including mixed literal/encoded
  // dot segments. Otherwise a noncanonical citation becomes an eligible GitHub
  // document alias before sourceForUrl can inspect its original spelling.
  const address = value.split(/[?#]/u, 1)[0];
  if (!/^https?:\/\/[^/?#]+(?:\/|$)/iu.test(address)
    || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/iu.test(address)) return null;
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    // Keep the same conservative eligibility across URL serialization (notably
    // percent-encoded hostnames). Exact non-GitHub matching is unchanged.
    if (githubDocumentIdentity(url.href) && !githubDocumentIdentity(value)) return null;
    if (/^(?:www\.)?(?:x|twitter)\.com$/.test(url.hostname) && /^\/[^/]+\/status\/\d+\/?$/.test(url.pathname)) {
      url.hostname = "x.com";
      url.pathname = url.pathname.replace(/\/$/, "").replace(/^\/[^/]+/, name => name.toLowerCase());
    }
    return url.href;
  } catch { return null; }
}

function sourcesByUrl(evidence: StateEvidenceItem[]): Map<string, ResearchSource> {
  const sources = new Map<string, ResearchSource>();
  const add = (item: StateEvidenceItem, value: Record<string, unknown>, kind: ResearchSourceKind, text: unknown, truncated: boolean, aliases: string[] = []) => {
    if (typeof value.url !== "string" || typeof text !== "string" || !text.trim()) return;
    const key = urlKey(value.url);
    if (!key) return;
    const source: ResearchSource = { url: value.url, title: typeof value.title === "string" ? value.title.slice(0, 240) : "",
      kind, text, excerpted: item.excerpted || truncated || kind === "search_snippet", evidenceId: item.id };
    for (const candidate of new Set([key, ...aliases.map(urlKey).filter((url): url is string => url !== null)])) {
      const prior = sources.get(candidate);
      if (!prior || PRIORITY[kind] > PRIORITY[prior.kind]
        || (PRIORITY[kind] === PRIORITY[prior.kind] && (prior.excerpted || !source.excerpted))) sources.set(candidate, source);
    }
    // Only a successfully fetched actual GitHub document gets this fallback.
    // Do not manufacture identities from search snippets or requested redirect
    // aliases: the actual destination and evidence ID remain visible.
    const identity = kind === "page" ? githubDocumentIdentity(value.url) : null;
    if (identity) {
      const candidate = `github-document:${identity}`, prior = sources.get(candidate);
      if (!prior || prior.excerpted || !source.excerpted) sources.set(candidate, source);
    }
  };
  for (const item of evidence) {
    if (item.state !== "done" || item.superseded_by) continue;
    let result: unknown;
    try { result = JSON.parse(item.result); } catch { continue; }
    if (!object(result) || result.error) continue;
    const truncated = result.truncated === true;
    if (item.tool === "fetch_page") {
      if (sourcePageIssue(result)) continue;
      // reviewEvidence pairs requested_action with the result only by matching call ID AND tool name.
      // A successful fetch proves this requested URL led to this final URL; it does not prove other
      // .html/slash, query or host variants are aliases. Keep the final URL as the visible provenance.
      const aliases: string[] = [];
      if (!item.action_excerpted && item.requested_action) {
        try {
          const requested: unknown = JSON.parse(item.requested_action);
          if (object(requested) && typeof requested.url === "string") aliases.push(requested.url);
        } catch { /* Incomplete or legacy arguments cannot establish a redirect. */ }
      }
      add(item, result, "page", result.text, truncated, aliases);
    }
    if (item.tool === "web_search" && Array.isArray(result.results)) {
      for (const row of result.results) if (object(row)) add(item, row, "search_snippet", row.snippet, truncated || row.truncated === true);
    }
    if (item.tool === "x_search" && Array.isArray(result.sources)) {
      // Citation metadata says only that this report cited a URL. It does not make the report an original post.
      for (const row of result.sources) if (object(row)) add(item, row, "provider_report", result.report, truncated);
    }
  }
  return sources;
}

function sourceForUrl(sources: Map<string, ResearchSource>, url: string): ResearchSource | undefined {
  const exact = sources.get(url);
  // A recorded successful fetch/redirect is stronger than an inferred alternate
  // view. A valid original page can still improve a matching search snippet.
  if (exact?.kind === "page") return exact;
  const identity = githubDocumentIdentity(url);
  return (identity ? sources.get(`github-document:${identity}`) : undefined) ?? exact;
}

/** Block code is an example rather than answer prose. Inline code is protected separately to retain facts. */
function prose(markdown: string): string {
  const lines: string[] = [];
  let fence = "";
  for (const line of markdown.split(/\r?\n/)) {
    if (fence) {
      if (new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(line)) fence = "";
      lines.push("\0");
      continue;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) { fence = opening[1]; lines.push("\0"); }
    else if (/^(?: {4}|\t)/.test(line)) lines.push("\0");
    else lines.push(line);
  }
  return lines.join("\n");
}

function protectInlineCode(markdown: string): { text: string; literals: Map<string, string> } {
  // Choose a marker absent from the answer, so user/source text cannot impersonate a protected literal.
  let marker = "\uE000";
  while (markdown.includes(marker)) marker += "\uE000";
  const literals = new Map<string, string>();
  const text = markdown.replace(/(`+)([\s\S]*?)(?:\1|$)/g, (_span, _ticks: string, literal: string) => {
    const token = `${marker}${literals.size}${marker}`;
    literals.set(token, literal);
    return token;
  });
  return { text, literals };
}

type CitationAnchor = { start: number; end: number; url: string | null; generic: boolean };
type CitationText = { text: string; outside: string; urls: string[]; labels: string[]; cited: boolean; anchors: CitationAnchor[] };
const referenceKey = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

/** A small conservative scanner handles balanced URL parentheses, reference links and bare HTTP(S) URLs. */
function citations(block: string, references: Map<string, string>, literals: Map<string, string>): CitationText {
  let text = "", outside = "", cited = false;
  const urls: string[] = [], labels: string[] = [], anchors: CitationAnchor[] = [];
  const add = (value: string) => { cited = true; const key = urlKey(value); if (key && !urls.includes(key)) urls.push(key); };
  for (let index = 0; index < block.length;) {
    // CommonMark backslash escapes cover ASCII punctuation only; ordinary Windows path separators stay literal.
    if (block[index] === "\\" && index + 1 < block.length && /[!-/:-@\[-`{-~]/.test(block[index + 1])) {
      text += block[index + 1]; outside += block[index + 1]; index += 2; continue;
    }
    const image = block[index] === "!" && block[index + 1] === "[";
    if (block[index] === "[" || image) {
      const labelAt = index + (image ? 2 : 1);
      let end = labelAt, depth = 1;
      for (; end < block.length && depth; end += 1) {
        if (block[end] === "\\") { end += 1; continue; }
        if (block[end] === "[") depth += 1;
        if (block[end] === "]") depth -= 1;
      }
      if (!depth) {
        const label = block.slice(labelAt, end - 1);
        let target: string | undefined, finish = end;
        if (block[end] === "(") {
          depth = 1; finish = end + 1;
          for (; finish < block.length && depth; finish += 1) {
            if (block[finish] === "\\") { finish += 1; continue; }
            if (block[finish] === "(") depth += 1;
            if (block[finish] === ")") depth -= 1;
          }
          if (!depth) {
            const destination = block.slice(end + 1, finish - 1).trim();
            target = destination.startsWith("<") ? /^<([^>]+)>/.exec(destination)?.[1]
              : destination.replace(/\s+["'][\s\S]*["']$/, "").replace(/\\([()])/g, "$1");
          }
        } else if (block[end] === "[") {
          const referenceEnd = block.indexOf("]", end + 1);
          if (referenceEnd >= 0) {
            target = references.get(referenceKey(block.slice(end + 1, referenceEnd) || label));
            if (target !== undefined) finish = referenceEnd + 1;
          }
        } else target = references.get(referenceKey(label));
        if (target !== undefined) {
          if (!image) {
            const start = text.length;
            add(target);
            labels.push(plain(label, literals));
            const generic = genericCitationLabel(label, literals);
            text += generic ? " " : label;
            anchors.push({ start, end: text.length, url: urlKey(target), generic });
          }
          else text += " ";
          outside += " "; index = finish; continue;
        }
        // Unfinished Markdown cannot supply a citation, and an image label is not a claim.
        if (image) { index = finish; continue; }
      }
    }
    const bare = /^https?:\/\/[^\s<>"\[\]]+/i.exec(block.slice(index));
    if (bare) {
      let value = bare[0].replace(/[.,;:!?]+$/, "");
      while (value.endsWith(")") && (value.match(/\)/g)?.length || 0) > (value.match(/\(/g)?.length || 0)) value = value.slice(0, -1);
      add(value); anchors.push({ start: text.length, end: text.length + 1, url: urlKey(value), generic: true });
      text += " "; outside += " "; index += bare[0].length; continue;
    }
    text += block[index]; outside += block[index]; index += 1;
  }
  return { text, outside, urls, labels, cited, anchors };
}

function plain(value: string, literals: Map<string, string>, stripBlockMarkers = true): string {
  let text = stripBlockMarkers ? value.replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, "") : value;
  // Preserve inline Markdown and literal punctuation: ~10, foo_bar, globs and struck-out corrections carry meaning.
  for (const [token, literal] of literals) text = text.replaceAll(token, literal);
  return text.replace(/\s+/g, " ").replace(/\s+([.,;:!?])/g, "$1").trim();
}

/** Paired emphasis may decorate a generic citation label, but never rewrites the claim itself. */
function genericCitationLabel(value: string, literals: Map<string, string>): boolean {
  let label = plain(value, literals);
  for (let depth = 0; depth < 3; depth += 1) {
    const wrapped = /^(\*{1,3}|_{1,3})(\S(?:.*\S)?)\1$/u.exec(label);
    if (!wrapped) break;
    label = wrapped[2];
  }
  return /^(?:\^?\d+(?:\s*[,;–-]\s*\d+)*|(?:sources?|zdroje?|references?|citace)(?:\s*(?:#|č\.?)?\s*\d+)?)\.?$/iu.test(label);
}

const SOURCE_HEADING = /^(?:\d+[.)]?\s*)?(?:(?:official|primary|used|oficiální|primární|použité)\s+)?(?:sources?|references?|bibliography|zdroje?|citace)(?:\s+(?:and references|a odkazy))?\s*:?[ \t]*$/iu;

/** Only a labelled bibliography entry, never an ordinary factual sentence or an implicit citation. */
function sourceListEntry(parsed: CitationText, literals: Map<string, string>): boolean {
  if (!parsed.cited) return false;
  // A link label can itself make a factual claim. Only obvious bibliographic metadata
  // is ignored; prose, qualifications and unfamiliar labels still receive a check.
  const metadata = /^(?:\d+|docs?|documentation|dokumentace|releases?(?: API| notes| workflow)?|quickstart|GPU instalace|Instalace WSL|PR\s*#?\d+|issue\s*#?\d+|commit\s+[a-f\d]{7,40}|tag\s+[\w.-]+|[\w.-]+(?:\/[\w.-]+)+(?:\s*\(main\))?|[\w-]+\.(?:md|mdx|ya?ml))$/iu;
  if (parsed.labels.some(label => !metadata.test(label))) return false;
  const outside = plain(parsed.outside, literals);
  // A short bold publisher/topic followed only by link separators, e.g. **Ollama:** [docs] · [release].
  // Sentence-shaped prefixes remain claims even inside a Sources section.
  const topic = String.raw`[\p{L}\p{N}][\p{L}\p{N}._/+\-]{0,79}`;
  const labelled = new RegExp(String.raw`^(?:\*\*${topic}:\*\*|\*\*${topic}\*\*:)[\s·,;|/–—-]*$`, "u");
  return labelled.test(outside);
}

/** Short snippets keep only the space they need; longer cited pages share the rest. */
function passageBudgets(sources: ResearchSource[]): number[] {
  const budgets = sources.map(() => 0);
  let remaining = MAX_SOURCE_TEXT;
  for (;;) {
    const pending = sources.map((source, index) => ({ index, length: source.text.length }))
      .filter(source => source.length > budgets[source.index]);
    if (!pending.length || remaining < pending.length) return budgets;
    const share = Math.floor(remaining / pending.length);
    for (const source of pending) {
      const extra = Math.min(share, source.length - budgets[source.index]);
      budgets[source.index] += extra; remaining -= extra;
    }
  }
}

type ClaimUnit = { claim: string; referenceText: string; urls: string[]; cited: boolean };

/** These labels name documents, not factual assertions. Never infer a destination from a label. */
function citationMetadata(label: string, literals: Map<string, string>): boolean {
  if (genericCitationLabel(label, literals)) return true;
  const value = plain(label, literals).replace(/^(\*\*|__)(.*)\1$/u, "$2");
  return /^(?:https?:\/\/)?[\w.-]+\.[a-z]{2,}(?:\/[^\s]*)?$/iu.test(value)
    || /^(?:docs?|documentation|dokumentace|releases?(?: API| notes)?|quickstart|PR\s*#?\d+|issue\s*#?\d+|[\w.-]+(?:\/[\w.-]+)+|[\w-]+\.(?:md|mdx|ya?ml))$/iu.test(value);
}

/** Only a physical citation-only line can extend the preceding paragraph's scope. */
function citationTrailer(block: string, references: Map<string, string>, literals: Map<string, string>, table = false): CitationText | null {
  if (/^\s{0,3}(?:#{1,6}\s|>)/m.test(block)) return null;
  const parsed = citations(block, references, literals);
  if (!parsed.cited || parsed.labels.some(label => !citationMetadata(label, literals))) return null;
  let outside = plain(parsed.outside, literals);
  if (table) {
    const prefix = /^(?:table sources?|sources? for (?:the )?table|zdroje? (?:pro )?tabulky|zdroje? (?:pro )?tabulku)\s*:/iu;
    if (!prefix.test(outside)) return null;
    outside = outside.replace(prefix, "");
  } else outside = outside.replace(/^(?:sources?|references?|zdroje?|citace)\s*:/iu, "");
  return /^[\s\p{P}\p{S}]*$/u.test(outside) ? parsed : null;
}

type ResearchBlock = { text: string; table?: { headers: string[]; rows: string[][] } };

/** Inline code is already protected. Escaped pipes remain part of their original cell. */
function tableCells(line: string): string[] | null {
  const cells: string[] = [];
  let cell = "", separators = 0;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === "\\" && index + 1 < line.length) { cell += char + line[++index]; continue; }
    if (char === "|") { cells.push(cell.trim()); cell = ""; separators += 1; }
    else cell += char;
  }
  if (!separators) return null;
  cells.push(cell.trim());
  if (cells[0] === "") cells.shift();
  if (cells.at(-1) === "") cells.pop();
  return cells;
}

function researchBlocks(text: string): ResearchBlock[] {
  const blocks: ResearchBlock[] = [];
  // Quoted material and surrounding prose have separate citation scope even
  // when Markdown contains no blank line between them.
  const sourceLines = text.split("\n");
  text = sourceLines.map((line, index) => index > 0
    && /^ {0,3}>/.test(line) !== /^ {0,3}>/.test(sourceLines[index - 1]) ? `\n${line}` : line).join("\n");
  for (const block of text.replace(/^( {0,3}#{1,6}\s[^\n]*)$/gm, "\n\n$1\n\n")
    .replace(/\0+/g, "\n\n\0\n\n").split(/\n\s*\n|\n(?=\s{0,3}(?:[-*+]\s|\d+[.)]\s))/)) {
    if (!block.trim()) continue;
    const lines = block.split("\n");
    let start = 0;
    for (let index = 0; index + 1 < lines.length; index += 1) {
      const headers = tableCells(lines[index]), separator = tableCells(lines[index + 1]);
      if (!headers || headers.length < 2 || !separator || headers.length !== separator.length
        || !separator.every(cell => /^:?-{3,}:?$/.test(cell))) continue;
      if (index > start) blocks.push({ text: lines.slice(start, index).join("\n") });
      const rows: string[][] = [];
      let end = index + 2;
      for (; end < lines.length; end += 1) {
        const row = tableCells(lines[end]);
        if (!row || row.length !== headers.length) break;
        rows.push(row);
      }
      blocks.push({ text: lines.slice(index, end).join("\n"), table: { headers, rows } });
      start = end; index = end - 1;
    }
    if (start < lines.length) blocks.push({ text: lines.slice(start).join("\n") });
  }
  return blocks;
}

const withTrailers = (unit: ClaimUnit, trailers: CitationText[]): ClaimUnit => ({ ...unit,
  cited: unit.cited || trailers.some(trailer => trailer.cited),
  urls: [...new Set([...unit.urls, ...trailers.flatMap(trailer => trailer.urls)])],
});
type PreparedClaims = { claim: string; units: ClaimUnit[]; urls: string[]; referenceText: string };

function tableClaims(table: NonNullable<ResearchBlock["table"]>, trailers: CitationText[], references: Map<string, string>, literals: Map<string, string>): PreparedClaims[] {
  const headers = table.headers.map(header => plain(citations(header, references, literals).text, literals));
  const sourceColumns = headers.map(header => SOURCE_HEADING.test(header.replace(/\*\*|__/g, "")));
  return table.rows.map(row => {
    const cells = row.map(cell => citations(cell, references, literals));
    const rowSources = cells.filter((_cell, index) => sourceColumns[index]);
    const facts = cells.map((cell, index) => ({ cell, index })).filter(({ index }) => !sourceColumns[index]);
    const label = ({ cell, index }: typeof facts[number]) => `${headers[index]}: ${plain(cell.text, literals)}`;
    const hasText = (cell: CitationText) => !!plain(cell.text, literals);
    const claim = facts.filter(({ cell }) => hasText(cell)).map(label).join("; ");
    const makeUnit = (text: string, citedCells: CitationText[]): ClaimUnit => withTrailers({ claim: text,
      referenceText: releaseReferenceText(text, literals), urls: citedCells.flatMap(cell => cell.urls),
      cited: citedCells.some(cell => cell.cited) }, [...rowSources, ...trailers]);
    // A dedicated Sources column explicitly scopes its citations to the row.
    // Otherwise each data cell keeps its own citations and the first column is its row key.
    const sharedRow = (rowSources.some(cell => cell.cited) || trailers.length > 0) && facts.every(({ cell }) => !cell.cited);
    const key = facts[0], keyLabel = key && hasText(key.cell) ? label(key) : "";
    const units = sharedRow ? (claim ? [makeUnit(claim, [])] : []) : facts.flatMap((fact, index) => {
      if (!hasText(fact.cell) || (index === 0 && !fact.cell.cited)) return [];
      // A directly cited first column may itself be an assertion, not merely an identity.
      // Retain it independently without lending its citation to the other cells.
      return [makeUnit(index > 0 && keyLabel ? `${keyLabel}; ${label(fact)}` : label(fact), [fact.cell])];
    });
    return { claim, units, urls: units.flatMap(unit => unit.urls), referenceText: claim };
  });
}

function claimUnits(parsed: CitationText, literals: Map<string, string>): ClaimUnit[] {
  // Mask link labels only for boundary detection. Their exact text remains in the claim.
  let mask = parsed.text, claimText = parsed.text;
  for (const anchor of [...parsed.anchors].reverse()) {
    mask = mask.slice(0, anchor.start) + " ".repeat(anchor.end - anchor.start) + mask.slice(anchor.end);
  }
  // Parenthesized citation clusters after a period belong to the preceding sentence too.
  for (const match of Array.from(mask.matchAll(/\([\s·,;]*\)/gu)).reverse()) {
    const start = match.index!, end = start + match[0].length;
    if (!parsed.anchors.some(anchor => anchor.start > start && anchor.end < end)) continue;
    mask = mask.slice(0, start) + " ".repeat(end - start) + mask.slice(end);
    if (/^\([\s·,;]*\)$/.test(claimText.slice(start, end))) {
      claimText = claimText.slice(0, start) + " ".repeat(end - start) + claimText.slice(end);
    }
  }
  const first = parsed.anchors[0];
  // A factual link label at the end of a sentence is not a paragraph-wide citation.
  const sharedTrailer = first && parsed.anchors.every(anchor => anchor.generic) && /^[\s\p{P}\p{S}]*$/u.test(mask.slice(first.start));
  return researchSentences(mask).map(({ start, end }) => {
    const anchors = sharedTrailer ? parsed.anchors : parsed.anchors.filter(anchor => anchor.start >= start && anchor.start < end);
    return { claim: plain(claimText.slice(start, end), literals, start === 0), referenceText: releaseReferenceText(parsed.text.slice(start, end), literals), cited: !!anchors.length,
      urls: Array.from(new Set(anchors.flatMap(anchor => anchor.url ? [anchor.url] : []))) };
  }).filter(unit => /[\p{L}]/u.test(unit.claim));
}

const uniqueSources = (sources: ResearchSource[]) => Array.from(new Map(sources
  .map(source => [JSON.stringify([source.evidenceId, source.url]), source])).values());

/** Known repository identities, never keyword similarity or a guessed redirect. */
function repository(url: string): string | null {
  try {
    const parsed = new URL(url), parts = parsed.pathname.split("/").filter(Boolean);
    if (["github.com", "raw.githubusercontent.com"].includes(parsed.hostname) && parts.length >= 2) {
      return `github:${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
    }
  } catch { /* Invalid URLs cannot establish identity. */ }
  return null;
}

function releaseReferences(text: string): string[] {
  return Array.from(new Set(Array.from(text.matchAll(/(?<![\p{L}\p{N}_.-])(?:v\d+(?:\.\d+){1,3}(?:[-+][\w.-]+)?|b\d{4,})(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}_])/giu), match => match[0].toLowerCase().replace(/\.+$/, ""))));
}

function releaseReferenceText(text: string, literals: Map<string, string>): string {
  for (const [token, literal] of literals) {
    // A version formatted as code is a reference; a version embedded in example code is not.
    const references = releaseReferences(literal);
    text = text.replaceAll(token, references.length === 1 && references[0] === literal.trim().toLowerCase() ? literal : " ");
  }
  return text;
}

type CitationContext = { claim: string; sources: ResearchSource[]; provenance: ResearchContextSource["provenance"] };

function contextualSources(claim: string, direct: ResearchSource[], previous: CitationContext[]): ResearchContextSource[] {
  if (!previous.length || !direct.length) return [];
  const repos = new Set(direct.map(source => repository(source.url)).filter(Boolean));
  const extra: ResearchContextSource[] = [];
  for (const reference of releaseReferences(claim)) {
    // Bind the reference to the sentence/paragraph that actually cited the source.
    // Do not combine an uncited version mention with an unrelated earlier citation.
    const candidates = previous.filter(context => releaseReferences(context.claim).includes(reference))
      .flatMap(context => context.sources.filter(source => repos.has(repository(source.url))
        && releaseReferences(`${source.title} ${source.url}`).includes(reference))
        .map(source => ({ ...source, reference, provenance: context.provenance })));
    const matches = uniqueSources(candidates);
    // Even matching text cannot resolve two candidate sources for the same named release.
    if (matches.length !== 1 || direct.some(source => source.url === matches[0].url)
      || extra.some(source => source.url === matches[0].url)) continue;
    // If the same source occurs in both places, report the nearest actual citation.
    extra.push(candidates[candidates.length - 1]);
  }
  return extra;
}

/** Pure preparation of bounded, cited claim/source pairs. Missing evidence stays missing; no truth decision is made. */
export function prepareResearchChecks(answer: string, evidence: StateEvidenceItem[]): ResearchChecks {
  const result: ResearchChecks = { checks: [], omittedClaims: 0, unlinkedClaims: 0 };
  const available = sourcesByUrl(evidence), references = new Map<string, string>();
  const { text, literals } = protectInlineCode(prose(answer));
  const withoutDefinitions = text.replace(/^ {0,3}\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))(?:[^\n]*)$/gm, (_line, label: string, angle: string | undefined, bare: string | undefined) => {
    if (!references.has(referenceKey(label))) references.set(referenceKey(label), angle || bare || "");
    return "";
  });
  // Explicit citations stay inside their paragraph/list item. Sentence boundaries retain parent qualifications.
  const blocks = researchBlocks(withoutDefinitions);
  let bibliographyLevel: number | null = null;
  let previous: { claim: string; sources: ResearchSource[] } | null = null;
  const groups: Omit<ResearchClaimCheck, "id">[][] = [];
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const entry = blocks[blockIndex];
    let block = entry.text;
    if (block.includes("\0")) { previous = null; continue; }
    const heading = /^\s{0,3}(#{1,6})\s+([^\n]*)$/.exec(block.trim());
    if (heading) {
      previous = null;
      const level = heading[1].length;
      if (bibliographyLevel !== null && level <= bibliographyLevel) bibliographyLevel = null;
      if (SOURCE_HEADING.test(heading[2].replace(/\s+#+\s*$/, ""))) bibliographyLevel = level;
      continue;
    }
    if (SOURCE_HEADING.test(block.trim().replace(/^\*\*(.*)\*\*$/, "$1"))) { bibliographyLevel = 7; previous = null; continue; }
    if (bibliographyLevel === 7 && /^\*\*[^\n]+\*\*$/.test(block.trim())) bibliographyLevel = null;
    const trailers: CitationText[] = [];
    if (bibliographyLevel === null) {
      if (!entry.table) {
        const lines = block.split("\n");
        while (lines.length > 1) {
          const trailer = citationTrailer(lines.at(-1)!, references, literals);
          if (!trailer) break;
          trailers.unshift(trailer); lines.pop();
        }
        block = lines.join("\n");
      }
      // A clearly cited continuation may be separated by a blank line. Headers,
      // code and factual list items are hard boundaries; bibliographies never lend citations.
      while (blockIndex + 1 < blocks.length && !blocks[blockIndex + 1].table) {
        const trailer = citationTrailer(blocks[blockIndex + 1].text, references, literals, !!entry.table);
        if (!trailer) break;
        trailers.push(trailer); blockIndex += 1;
      }
    }
    const parsed = citations(block, references, literals), claim = plain(parsed.text, literals);
    const prior = previous;
    previous = null;
    if (bibliographyLevel !== null && sourceListEntry(parsed, literals)) continue;
    let outsideCode = parsed.outside;
    for (const token of literals.keys()) outsideCode = outsideCode.replaceAll(token, " ");
    const outside = plain(outsideCode, literals).replace(/[\s\p{P}\p{S}\d]+/gu, " ").trim();
    if (!entry.table && (!outside || /^(?:sources?|references?|zdroje?|citace|see also|viz)$/i.test(outside))) continue;
    if (!/[\p{L}]/u.test(claim)) continue;
    const preparations: PreparedClaims[] = entry.table ? tableClaims(entry.table, trailers, references, literals)
      : [{ claim, units: claimUnits(parsed, literals).map(unit => withTrailers(unit, trailers)),
        referenceText: releaseReferenceText(parsed.text, literals), urls: [...parsed.urls, ...trailers.flatMap(trailer => trailer.urls)] }];
    for (const preparation of preparations) {
      const { units, claim } = preparation, group: Omit<ResearchClaimCheck, "id">[] = [];
      if (!entry.table) previous = { claim: preparation.referenceText, sources: uniqueSources(preparation.urls.flatMap(url => sourceForUrl(available, url) ?? [])) };
      const earlier: CitationContext[] = !entry.table && prior ? [{ ...prior, provenance: "previous_paragraph" }] : [];
      for (const unit of units) {
        if (!unit.cited) { result.unlinkedClaims += 1; continue; }
        const paired = unit.urls.map(url => sourceForUrl(available, url));
        const matched = uniqueSources(paired.filter((source): source is ResearchSource => !!source));
        const selected = matched.slice(0, MAX_SOURCES), reasons: string[] = [];
        const related = contextualSources(unit.referenceText, selected, earlier);
        // Only original, explicitly paired sources enter subsequent context; never
        // contextual sources or a later sentence. Review slot limits do not erase citations.
        earlier.push({ claim: unit.referenceText, sources: matched, provenance: "earlier_sentence" });
        if (unit.claim.length > MAX_CLAIM || claim.length > MAX_CONTEXT) { result.omittedClaims += 1; continue; }
        const missing = paired.filter(source => !source).length;
        if (!unit.urls.length) reasons.push("The citation has no usable HTTP(S) URL.");
        else if (missing) reasons.push(`${missing} cited source(s) have no usable matching tool evidence.`);
        if (matched.length > selected.length) reasons.push(`${matched.length - selected.length} matching cited source(s) omitted by the source limit.`);
        const contextual = related.slice(0, MAX_SOURCES - selected.length);
        if (related.length) reasons.push("Additional evidence was cited earlier in the same paragraph or in the previous paragraph, not explicitly cited for this claim. Citation coverage remains incomplete.");
        if (related.length > contextual.length) reasons.push(`${related.length - contextual.length} related source(s) omitted by the source limit.`);
        const allSources = [...selected, ...contextual], budgets = passageBudgets(allSources);
        const passages = allSources.map((source, index) => {
          const text = sourcePassage(source.text, unit.claim, budgets[index]);
          return { ...source, text, excerpted: source.excerpted || text !== source.text };
        });
        group.push({ claim: unit.claim, sources: passages.slice(0, selected.length),
          ...(units.length > 1 ? { answer_context: claim } : {}),
          ...(contextual.length ? { contextual_sources: passages.slice(selected.length) as ResearchContextSource[] } : {}),
          ...(reasons.length ? { reason: reasons.join(" ") } : {}) });
      }
      if (group.length) groups.push(group);
    }
  }
  // First check one sentence from each section, then a second: a long introduction must not occupy every slot.
  for (let round = 0; groups.some(group => group.length > round); round += 1) for (const group of groups) {
    const candidate = group[round];
    if (!candidate) continue;
    if (result.checks.length >= MAX_CHECKS) { result.omittedClaims += 1; continue; }
    const check: ResearchClaimCheck = { id: `source_claim_${result.checks.length + 1}`, ...candidate };
    // Leave room for the counters to grow after the last included check.
    if (bytes({ ...result, checks: [...result.checks, check], omittedClaims: result.omittedClaims + 1 }) > MAX_BYTES - 64) result.omittedClaims += 1;
    else result.checks.push(check);
  }
  return result;
}
