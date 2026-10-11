import type { StateEvidenceItem } from "./reviewEvidence";

export type ResearchSourceKind = "page" | "search_snippet" | "provider_report";
export type ResearchSource = {
  url: string; title: string; kind: ResearchSourceKind; text: string; excerpted: boolean; evidenceId: string;
};
export type ResearchClaimCheck = { id: string; claim: string; sources: ResearchSource[]; reason?: string };
export type ResearchChecks = { checks: ResearchClaimCheck[]; omittedClaims: number; unlinkedClaims: number };

const MAX_CHECKS = 6, MAX_CLAIM = 1200, MAX_SOURCE_TEXT = 3000, MAX_BYTES = 24_000;
const PRIORITY: Record<ResearchSourceKind, number> = { page: 3, search_snippet: 2, provider_report: 1 };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Keep path/query distinctions. Fragments address the same fetched page; only exact X/Twitter post aliases merge. */
function urlKey(value: string): string | null {
  if (value.length > 2048 || /[\s\u0000-\u001f\u007f]/u.test(value)) return null;
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    if (/^(?:www\.)?(?:x|twitter)\.com$/.test(url.hostname) && /^\/[^/]+\/status\/\d+\/?$/.test(url.pathname)) {
      url.hostname = "x.com";
      url.pathname = url.pathname.replace(/\/$/, "").replace(/^\/[^/]+/, name => name.toLowerCase());
    }
    return url.href;
  } catch { return null; }
}

function sourcesByUrl(evidence: StateEvidenceItem[]): Map<string, ResearchSource> {
  const sources = new Map<string, ResearchSource>();
  const add = (item: StateEvidenceItem, value: Record<string, unknown>, kind: ResearchSourceKind, text: unknown, truncated: boolean) => {
    if (typeof value.url !== "string" || typeof text !== "string" || !text.trim()) return;
    const key = urlKey(value.url);
    if (!key) return;
    const source: ResearchSource = { url: value.url, title: typeof value.title === "string" ? value.title.slice(0, 240) : "",
      kind, text, excerpted: item.excerpted || truncated || kind === "search_snippet", evidenceId: item.id };
    const prior = sources.get(key);
    if (!prior || PRIORITY[kind] > PRIORITY[prior.kind]
      || (PRIORITY[kind] === PRIORITY[prior.kind] && (prior.excerpted || !source.excerpted))) sources.set(key, source);
  };
  for (const item of evidence) {
    if (item.state !== "done" || item.superseded_by) continue;
    let result: unknown;
    try { result = JSON.parse(item.result); } catch { continue; }
    if (!object(result) || result.error) continue;
    const truncated = result.truncated === true;
    if (item.tool === "fetch_page") add(item, result, "page", result.text, truncated);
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

/** Block code is an example rather than answer prose. Inline code is protected separately to retain facts. */
function prose(markdown: string): string {
  const lines: string[] = [];
  let fence = "";
  for (const line of markdown.split(/\r?\n/)) {
    if (fence) {
      if (new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(line)) fence = "";
      lines.push("");
      continue;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) { fence = opening[1]; lines.push(""); }
    else if (/^(?: {4}|\t)/.test(line)) lines.push("");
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

type CitationText = { text: string; outside: string; urls: string[]; cited: boolean };
const referenceKey = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

/** A small conservative scanner handles balanced URL parentheses, reference links and bare HTTP(S) URLs. */
function citations(block: string, references: Map<string, string>, literals: Map<string, string>): CitationText {
  let text = "", outside = "", cited = false;
  const urls: string[] = [];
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
            add(target);
            text += genericCitationLabel(label, literals) ? " " : label;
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
      add(value); text += " "; outside += " "; index += bare[0].length; continue;
    }
    text += block[index]; outside += block[index]; index += 1;
  }
  return { text, outside, urls, cited };
}

function plain(value: string, literals: Map<string, string>): string {
  let text = value.replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, "");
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

const normalized = (value: string) => value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
const STOP_WORDS = new Set("the a an of to and or in on at for by with from is are was were be been this that it its as not no but do does did have has had according source sources see more také taky jsou jako který která které nebo podle zdroj zdroje tento tato bylo byla byl bude není jsou pro při jde se si na ve do od že je a i v s z o u k".split(" ").map(normalized));

/** Lexical overlap only selects a passage inside an already URL-matched source; it never establishes attribution. */
function passage(text: string, claim: string, limit: number): string {
  if (text.length <= limit) return text;
  const terms = new Set((claim.match(/[\p{L}\p{N}]+/gu) || []).map(normalized).filter(word => word.length >= 3 && !STOP_WORDS.has(word)));
  const hits: { at: number; end: number; term: string }[] = [];
  for (const match of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const term = normalized(match[0]);
    if (terms.has(term)) hits.push({ at: match.index!, end: match.index! + match[0].length, term });
  }
  let center = limit / 2, best = 0, right = 0;
  const counts = new Map<string, number>();
  for (let left = 0; left < hits.length; left += 1) {
    while (right < hits.length && hits[right].at - hits[left].at <= limit / 2) {
      counts.set(hits[right].term, (counts.get(hits[right].term) || 0) + 1); right += 1;
    }
    if (counts.size > best) { best = counts.size; center = (hits[left].at + hits[right - 1].end) / 2; }
    const count = counts.get(hits[left].term)! - 1;
    if (count) counts.set(hits[left].term, count); else counts.delete(hits[left].term);
  }
  let start = Math.max(0, Math.min(text.length - limit, Math.floor(center - limit / 2))), end = start + limit;
  // Preserve exact source bytes, while avoiding partial words and UTF-16 surrogate fragments at the edges.
  if (start > 0) { const space = text.slice(start, start + 100).search(/\s/u); if (space >= 0) start += space + 1; }
  if (end < text.length) { const tail = text.slice(Math.max(start, end - 100), end); const last = /\s\S*$/u.exec(tail); if (last) end -= tail.length - last.index; }
  if (/[\uDC00-\uDFFF]/.test(text[start] || "")) start += 1;
  if (/[\uD800-\uDBFF]/.test(text[end - 1] || "")) end -= 1;
  return text.slice(start, end);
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
  // A short paragraph is one conservative check: citations do not migrate across a blank line or list boundary.
  const blocks = withoutDefinitions.replace(/^ {0,3}#{1,6}\s[^\n]*$/gm, "\n")
    .split(/\n\s*\n|\n(?=\s{0,3}(?:[-*+]\s|\d+[.)]\s))/);
  for (const block of blocks) {
    if (!block.trim() || /^\s{0,3}#{1,6}\s/.test(block)) continue;
    const parsed = citations(block, references, literals), claim = plain(parsed.text, literals);
    let outsideCode = parsed.outside;
    for (const token of literals.keys()) outsideCode = outsideCode.replaceAll(token, " ");
    const outside = plain(outsideCode, literals).replace(/[\s\p{P}\p{S}\d]+/gu, " ").trim();
    if (!outside || /^(?:sources?|references?|zdroje?|citace|see also|viz)$/i.test(outside)) continue;
    if (!/[\p{L}]/u.test(claim)) continue;
    if (!parsed.cited) { result.unlinkedClaims += 1; continue; }
    if (claim.length > MAX_CLAIM || result.checks.length >= MAX_CHECKS) { result.omittedClaims += 1; continue; }
    const matched = parsed.urls.map(url => available.get(url)).filter((source): source is ResearchSource => !!source);
    const selected = matched.slice(0, 2), reasons: string[] = [];
    const missing = parsed.urls.length - matched.length;
    if (!parsed.urls.length) reasons.push("The citation has no usable HTTP(S) URL.");
    else if (missing) reasons.push(`${missing} cited source(s) have no usable matching tool evidence.`);
    if (matched.length > selected.length) reasons.push(`${matched.length - selected.length} matching cited source(s) omitted by the source limit.`);
    const sources = selected.map(source => {
      const text = passage(source.text, claim, Math.floor(MAX_SOURCE_TEXT / selected.length));
      return { ...source, text, excerpted: source.excerpted || text !== source.text };
    });
    const check: ResearchClaimCheck = { id: `source_claim_${result.checks.length + 1}`, claim, sources, ...(reasons.length ? { reason: reasons.join(" ") } : {}) };
    // Leave room for the counters to grow after the last included check.
    if (bytes({ ...result, checks: [...result.checks, check], omittedClaims: result.omittedClaims + 1 }) > MAX_BYTES - 64) result.omittedClaims += 1;
    else result.checks.push(check);
  }
  return result;
}
