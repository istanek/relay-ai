import { createHash } from "node:crypto";
import { directInputs, recordRule } from "../harness/recordComparison";
import { readProgress } from "../harness/readSequence";
import { asksForComparison, requestedOutputs } from "../harness/requestedOutputs";
import { tableDiscrepancy, tableExpectations, tableRepair } from "../harness/tableComparison";
import { tableSummary } from "../tools/tableSummary";
import { excerpt } from "../platform/limits";
import { splitHandle } from "../prompt/observations";
import { botToolText } from "../team/botImage";
import { reviewGaps } from "./reviewCoverage";
import type { CoverageGap, EvidenceIndexEntry } from "../types";
type Row = { id: string; name: string; content: string; created: number; state: string; role: string; tool_calls?: string; tool_call_id?: string };
/** What Jev sees per tool result: a stable label to refer to, the action and its outcome. Provenance stays in the index next
 * to the judgment. earlier_run: a result from an earlier run of the conversation, present only on those entries. same_as: the
 * earlier entry this result repeats; its result is then only the lines that differ (lineDifference), present only on those entries. */
export type StateEvidenceItem = { id: string; tool: string; state: string; requested_action: string | null; action_excerpted: boolean; result: string;
  excerpted: boolean; same_as?: string; superseded_by?: string; earlier_run?: true };

/**
 * How much of a run's tool output the reviewer is shown, in bytes: the results and the entries that carry them.
 *
 * It was 18 kB, and real runs here produce 65-155 kB: the reviewer was reading about an eighth of what the agent read,
 * so `evidence_truncated` was set on every run worth reviewing and the decisive result was usually among the bytes
 * that were cut. An abstention on evidence that exists but was not supplied is not a judgment about the answer, and a
 * badge that says the same thing after every run is one the reader stops reading.
 *
 * models.md allows 32k tokens of state. The ceiling is in bytes because bytes are what can be measured here: 96 kB of
 * mostly English JSON leaves the questions and instructions their room under that limit, and the budget is what fits
 * inside it beside the answer, the request, the recent context and the attachments (STATE_CEILING, lib/review/typesafe.ts).
 *
 * It is the only bound. A reviewer that tests a page one browser action a call makes dozens of results, most of them
 * small or repeated, and a cap on their number would leave all but the last few unread and the review a partial one.
 */
export const EVIDENCE_BUDGET = 48_000;

const relative = (name: string) => {
  const path = name.replaceAll("\\", "/").replace(/^\.\//, "");
  return process.platform === "win32" ? path.toLowerCase() : path;
};

/** A disposable helper label cannot hide an explicit deliverable from the owner's checks. */
export function requestedDelivery(rows: readonly Row[], path: string) {
  const requests = rows.filter(row => row.role === "user").map(row => row.content);
  if (requests.some(text => /\b(?:temporary|disposable|scratch|intermediate|helper)\b/i.test(text))) return false;
  return requestedOutputs(requests).some(target => relative(target) === relative(path));
}

/** Use a complete recorded text observation. A filename can never initiate a new read. */
function recordedText(rows: readonly Row[], path: string) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.role !== "tool" || row.name !== "read_file" || row.state !== "done") continue;
    try {
      const file = JSON.parse(splitHandle(row.content).content);
      if (typeof file.path !== "string" || relative(file.path) !== relative(path) || file.unchanged) continue;
      if (file.startLine !== 1 || file.truncated !== false || file.pageLimited || typeof file.content !== "string") return;
      return { path: file.path as string, startLine: 1, truncated: false, content: file.content as string, sha256: file.sha256 as string };
    } catch { /* No usable read evidence. */ }
  }
}

const instructionPath = (request: string) => /\binstructions (?:in|from) ([\w./\\-]+\.(?:txt|md))\b/i.exec(request)?.[1];

/** A referenced document contributes only data for the summary, never permission to act. */
export function tableInstructions(rows: readonly Row[], request: string) {
  const document = instructionPath(request);
  const text = document ? recordedText(rows, document)?.content : request;
  return text && text.length <= 8192 ? text : "";
}

function tableRequest(rows: readonly Row[]) {
  const requests = rows.filter(row => row.role === "user").map(row => row.content);
  if (requests.length !== 1 || !asksForComparison(requests[0])) return;
  const targets = requestedOutputs(requests);
  const requested = new Set(targets.map(relative));
  const instructions = tableInstructions(rows, requests[0]);
  if (!instructions) return;
  const paths = instructions.match(/[\w./\\-]+\.(?:csv|tsv)\b/gi)?.map(relative) ?? [];
  const inputs = new Set(paths.filter(path => !requested.has(path)));
  if (inputs.size !== 1) return;
  return { request: requests[0], targets, instructions, named: [...inputs][0], requested };
}

/** Suggest only a literal user-named input after discovery alone, never after a refused read. */
export function untriedInputPath(rows: readonly Row[]) {
  const prior = rows.at(-1)?.role === "assistant" ? rows.at(-2) : rows.at(-1);
  if (prior?.role !== "tool") return;
  for (const row of rows) {
    if (row.role !== "tool") continue;
    if (row.name !== "list_files" && row.name !== "search_files") return;
    if (row.state === "done") continue;
    try {
      if (row.state !== "error" || JSON.parse(splitHandle(row.content).content).class !== "environment_changed") return;
    } catch { return; }
  }
  const requests = rows.filter(row => row.role === "user").map(row => row.content);
  if (requests.length !== 1 || /\b(?:never|unless|instead|if|without|do not read|don't read|ask|confirm)\b/i.test(requests[0])) return;
  const inputs = directInputs(requests[0]);
  if (inputs && !requestedOutputs(requests).map(relative).includes(relative(inputs[0]))) return inputs[0];
}

/** A single new text deliverable can still be outstanding after the agent read all inputs.
 * Reuse the normal writer only on the next turn. No retry follows a mutation or a refused read. */
export function readyToCreate(rows: readonly Row[], target: string) {
  const prior = rows.at(-1)?.role === "assistant" ? rows.at(-2) : rows.at(-1);
  if (prior?.role !== "tool" || prior.name !== "read_file" || prior.state !== "done") return false;
  const requests = rows.filter(row => row.role === "user").map(row => row.content);
  if (requests.length !== 1 || !/\bcreate\b/i.test(requests[0]) || !/\.(?:txt|sql|csv|tsv|json|ini|md)$/i.test(target)
    || /\b(?:never|unless|instead|if|without|ask|confirm|approval|permission|wait|before writing|do not (?:write|save))\b/i.test(requests[0])) return false;
  const inputs = directInputs(requests[0]);
  if (!inputs || inputs.some(path => relative(path) === relative(target) || !recordedText(rows, path))) return false;
  return rows.every(row => row.role !== "tool" || (row.name === "read_file" && row.state === "done")
    || row.name === "list_files" || row.name === "search_files");
}

/** Give the writer early feedback from the same observation the owner uses at completion.
 * Acceptance additionally requires a verified source and full, current output hashes. */
export function recordedTableIssue(rows: readonly Row[], outputs: Map<string, string>, checkedSource?: string) {
  const spec = tableRequest(rows);
  if (!spec || ![...outputs.keys()].every(path => spec.requested.has(relative(path)))) return;
  const { instructions, named } = spec;
  if (checkedSource && named !== relative(checkedSource)) {
    if (/^[\w.-]+(?:\/[\w.-]+)*$/.test(named) && !named.startsWith(".") && named.split("/").at(-1) === relative(checkedSource).split("/").at(-1)) {
      return "The checked table differs from the named input. Check the full input path including its directory.";
    }
    return;
  }
  const input = recordedText(rows, named);
  const summary = input && tableSummary(input);
  if (summary) return tableDiscrepancy(instructions, summary, outputs);
}

/** A complete, versioned observation is sufficient for planning. Writes are never evidence of expected values. */
export function recordedTablePlan(rows: readonly Row[]) {
  const spec = tableRequest(rows);
  if (!spec || !spec.targets.length || spec.targets.length > 2 || !/\bcreate\b/i.test(spec.request)) return;
  const { request, instructions, targets, named } = spec;
  const restricted = /\b(?:never|without|only once|once only|ask|confirm|approval|no (?:edits?|changes?|rewrites?|corrections?))\b/i;
  const prohibited = /\b(?:do not|don't|must not|cannot)\b(?! (?:change|modify) (?:any |the )?inputs?\b)/i;
  if ([request, instructions].some(text => restricted.test(text) || prohibited.test(text))) return;
  const input = recordedText(rows, named);
  const document = instructionPath(request);
  const rules = document && recordedText(rows, document);
  if (!input || (document && !rules) || spec.requested.has(relative(document ?? ""))) return;
  const summary = tableSummary(input);
  if (!summary) return;
  const sources = rules ? [input, rules] : [input];
  if (sources.some(file => hashText(file.content) !== file.sha256)) return;
  const projection = tableExpectations(instructions, summary, targets);
  if (projection) return { sources, ...projection };
}

const hashText = (text: string) => createHash("sha256").update(text).digest("hex");

/** Resolve every dependency from an existing, complete read. A policy cannot grant access to new paths. */
export function recordedProjection(rows: readonly Row[]) {
  const requests = rows.filter(row => row.role === "user").map(row => row.content);
  if (requests.length !== 1) return;
  const rule = recordRule(requests[0], requestedOutputs(requests));
  if (!rule) return;
  const sources: { path: string; sha256: string }[] = [];
  const projection = rule.project(path => {
    const file = recordedText(rows, path);
    if (!file || file.content.length > 65536 || hashText(file.content) !== file.sha256
      || relative(file.path) === relative(rule.target)) return;
    sources.push({ path: file.path, sha256: file.sha256 });
    return file.content;
  });
  if (!projection || projection.text.length > 4096) return { target: rule.target };
  // A correct JSON serialization needs no rewrite. Only its layout can come from the writer.
  let expectedText = projection.text;
  if (projection.equivalent) {
    for (const call of reviewToolCalls(rows.filter(row => row.role === "assistant")).values()) {
      if (call.name !== "write_file") continue;
      try {
        const { path, content } = JSON.parse(call.arguments);
        if (typeof path === "string" && relative(path) === relative(rule.target)
          && typeof content === "string" && content.length <= 4096 && projection.equivalent(content)) {
          expectedText = content.replace(/\r\n/g, "\n").replace(/\n$/, "");
        }
      } catch { /* No usable serialization. */ }
    }
  }
  const expected = new Map([[rule.target, expectedText]]);
  const repair = (_path: string, text: string, draft: string) => {
    if (!projection.acceptsDraft(draft)) return;
    const newline = draft.includes("\r\n") ? "\r\n" : "\n";
    return text.split("\n").join(newline) + (draft.endsWith("\n") ? newline : "");
  };
  const restricted = /\b(?:never|only once|once only|ask|confirm|approval|permission|no (?:edits?|changes?|rewrites?|corrections?))\b/i;
  const allowRepair = !restricted.test(requests[0]) && !/\b(?:do not|don't|must not|cannot)\b(?! infer\b)/i.test(requests[0]);
  return { target: rule.target, plan: { sources, expected, method: projection.method, repair, allowRepair } };
}

/** A table can be corrected before its companion counts arrive. Verification waits for both. */
export function recordedTableRepair(rows: readonly Row[], expected: ReadonlyMap<string, string>, repair = tableRepair) {
  const targets = [...expected.keys()];
  const writes = rows.filter(row => row.role === "tool" && row.name === "write_file");
  const corrected = new Set<string>();
  const calls = reviewToolCalls(rows.filter(row => row.role === "assistant"));
  const contents = new Map<string, string>(), hashes = new Map<string, string>();
  for (const row of writes) {
    const call = calls.get(row.tool_call_id ?? "");
    if (call?.name !== row.name) return;
    try {
      const args = JSON.parse(call.arguments), file = JSON.parse(splitHandle(row.content).content);
      // A refused retry of our own fresh output is not a replacement. The registered
      // artifact and live hash must still match the original successful write.
      if (row.state !== "done") {
        if (row.state === "error" && file.class === "environment_changed" && hashes.has(args.path)) continue;
        return;
      }
      if (args.purpose === "temporary" && !requestedDelivery(rows, args.path)) return;
      if (args.verify_command || typeof args.content !== "string" || args.content.length > 32768
        || !file.verified || hashText(args.content) !== file.sha256 || relative(args.path) !== relative(file.path)) return;
      const path = targets.find(target => relative(target) === relative(file.path));
      if (!path || corrected.has(path)) return;
      if (contents.has(path)) {
        if (!row.tool_call_id?.startsWith("recover_table_") || file.replaced !== true || args.expected_hash !== hashes.get(path)) return;
        corrected.add(path);
      } else if (file.replaced !== false) return;
      contents.set(path, args.content);
      hashes.set(path, file.sha256);
    } catch { return; }
  }
  const outputs = [];
  for (const [path, draft] of contents) {
    const content = repair(path, expected.get(path)!, draft);
    if (content === undefined) return;
    const before = hashes.get(path)!, after = hashText(content);
    if (corrected.has(path) && before !== after) return;
    outputs.push({ path, content, before, after });
  }
  return { outputs, complete: contents.size === expected.size };
}

/** Fold the actual successful reads in task order, including receipts no longer in the prompt. */
export function recordedReads(rows: readonly Row[]) {
  let index = rows.length - 1;
  while (index >= 0 && rows[index].role !== "user") index--;
  if (index < 0) return;
  function* reads() {
    // A repeat may carry only the unchanged file digest. Resolve it solely
    // against a complete observation of that path and version in this task.
    const versions = new Map<string, { hash: string; content: string }>();
    for (let i = index + 1; i < rows.length; i++) {
      const row = rows[i];
      if (row.role !== "tool" || row.name !== "read_file" || row.state !== "done") continue;
      try {
        const file = JSON.parse(splitHandle(row.content).content);
        if (typeof file.path !== "string" || file.error) continue;
        const { path, sha256, content } = file;
        if (file.unchanged === true) {
          const previous = versions.get(path);
          if (previous && previous.hash === sha256) yield { path, content: previous.content, complete: true };
        } else if (typeof content === "string") {
          const complete = file.startLine === 1 && file.truncated === false && !file.pageLimited;
          if (complete && typeof sha256 === "string" && /^[a-f0-9]{64}$/i.test(sha256)) versions.set(path, { hash: sha256, content });
          yield { path, content, complete };
        }
      } catch { /* Missing receipts do not prove coverage. */ }
    }
  }
  return readProgress(rows[index].content, reads());
}

/**
 * A follow-up often answers from what an earlier run did ("what did you change?"), and its own run has few tool results or
 * none, so the claim had no admissible evidence (the investigation of the owner's runs: 4 of 6 abstentions were follow-ups).
 * When this run has at most FEW_TOOL_ROWS results, the newest EARLIER_ROWS results of earlier runs share what this run's
 * results leave of the budget, marked earlier_run; what does not fit whole (a result, or the action that produced it) is
 * the informational gap earlier_runs_omitted.
 */
export const FEW_TOOL_ROWS = 3, EARLIER_ROWS = 8;
export const RESEARCH_TOOLS: ReadonlySet<string> = new Set(["x_search", "web_search", "fetch_page"]);
/** Rows the harness writes around a run's own actions (the lessons after it, recovery from a cut-off or interrupted
 * response). No answer claims them as work, so an earlier run's would only take a follow-up's few slots. */
const EARLIER_SKIPPED: ReadonlySet<string> = new Set(["learn_run", "recover_output", "recover_stream"]);
/** Two calls are the same action only when all their arguments are equal (as parsed JSON, so spacing does not count), never
 * because the excerpts Jev sees are: once the argument budget is spent every call's requested_action is "". */
function actionKey(args: string): string {
  try { return JSON.stringify(JSON.parse(args)); } catch { return args; }
}

/** Lines that decide a command's outcome; they survive an excerpt even from the middle of a long log. */
const SALIENT = /\b(?:fail(?:ed|ure|s|ing)?|error|exception|traceback|not ok|fatal|denied|panic|timed? ?out|exit(?:ed)?(?: with)?(?: code)? [1-9]\d*|assert(?:ion)?)\b|✗|✖/i;
/** A result's line break. Results are JSON text, so escaped newlines break lines too. */
const lineBreak = (text: string) => text.includes("\\n") ? "\\n" : "\n";
/** An excerpt's own bytes: a failure line is cut to SALIENT_LINE, and each kept one reserves room for an omission marker. */
const SALIENT_LINE = 300, OMISSION_MARKER = 48, EXCERPT_MARKER = 80;
/**
 * The least share a result is excerpted to: one whose middle half still holds a whole failure line and its marker. A result
 * the budget cannot give this much is left out and counted as omitted, never sent as a shred or a placeholder.
 */
const EXCERPT_FLOOR = 2 * (SALIENT_LINE + OMISSION_MARKER + "\\n".length) + EXCERPT_MARKER;
/**
 * A long tool result keeps its head and tail, and the lines in between that name
 * a failure, so a FAIL at line 191 of a 25 KB log is not what the excerpt drops
 * (phase C found exactly that case). Results are JSON text, so escaped newlines
 * count as line breaks too. Falls back to the plain head-and-tail excerpt when
 * nothing in the middle is salient or the result would still not fit.
 */
export function evidenceExcerpt(text: string, budget: number): string {
  if (Buffer.byteLength(text) <= budget) return text;
  const separator = lineBreak(text);
  const lines = text.split(separator);
  const salient = lines.map((line, index) => ({ line, index })).filter(item => item.index > 0 && item.index < lines.length - 1 && SALIENT.test(item.line));
  if (!salient.length || lines.length < 8) return excerpt(text, budget);
  const size = (line: string) => Buffer.byteLength(line) + separator.length;
  const middleBudget = Math.floor(budget / 2), edgeBudget = Math.floor(budget / 4);
  const head: string[] = []; let used = 0, headEnd = 0;
  for (; headEnd < lines.length && used + size(lines[headEnd]) <= edgeBudget; headEnd++) { head.push(lines[headEnd]); used += size(lines[headEnd]); }
  const tail: string[] = []; used = 0; let tailStart = lines.length;
  for (; tailStart > headEnd && used + size(lines[tailStart - 1]) <= edgeBudget; tailStart--) { tail.unshift(lines[tailStart - 1]); used += size(lines[tailStart - 1]); }
  const middle: string[] = []; used = 0; let previous = headEnd - 1, dropped = 0;
  for (const item of salient) {
    if (item.index < headEnd || item.index >= tailStart) continue;
    const line = Buffer.byteLength(item.line) > SALIENT_LINE ? excerpt(item.line, SALIENT_LINE) : item.line;
    if (used + size(line) + OMISSION_MARKER > middleBudget) { dropped++; continue; }
    if (item.index > previous + 1) middle.push(`[… ${item.index - previous - 1} lines omitted …]`);
    middle.push(line); used += size(line) + OMISSION_MARKER; previous = item.index;
  }
  if (tailStart > previous + 1) middle.push(`[… ${tailStart - previous - 1} lines omitted …]`);
  if (dropped) middle.push(`[… ${dropped} more lines with a failure marker omitted …]`);
  const result = [...head, ...middle, ...tail].join(separator);
  return Buffer.byteLength(result) <= budget ? result : excerpt(text, budget);
}

/** Water filling keeps short results whole and redistributes their unused space; `left` is what no result needed. */
function waterFill(sizes: number[], budget: number): { allocated: number[]; left: number } {
  const allocated = sizes.map(() => 0); let left = budget;
  for (;;) {
    const pending = sizes.map((bytes, index) => ({ index, bytes })).filter(item => item.bytes > allocated[item.index]);
    if (!pending.length || left < pending.length) break;
    const share = Math.floor(left / pending.length);
    for (const item of pending) { const extra = Math.min(share, item.bytes - allocated[item.index]); allocated[item.index] += extra; left -= extra; }
  }
  return { allocated, left };
}

/**
 * A result as its difference from an earlier one: the lines only it has (`added`) and the earlier one's lines it no longer
 * has (`removed`), as the lines themselves, never as a count. null when the lines both keep are not in the same order in
 * both, so "the earlier result except these lines" holds for their order too; where an added line stands is not said.
 */
function lineDifference(earlier: string, result: string): { added: string[]; removed: string[] } | null {
  const separator = lineBreak(result);
  if (lineBreak(earlier) !== separator) return null;
  const before = earlier.split(separator), after = result.split(separator);
  const unmatched = new Map<string, number>(), shared = new Map<string, number>();
  for (const line of before) unmatched.set(line, (unmatched.get(line) ?? 0) + 1);
  for (const line of after) {
    const left = unmatched.get(line) ?? 0;
    if (left) { unmatched.set(line, left - 1); shared.set(line, (shared.get(line) ?? 0) + 1); }
  }
  // A line's first occurrences are the shared ones, in both results.
  const part = (lines: string[]) => {
    const left = new Map(shared), kept: string[] = [], other: string[] = [];
    for (const line of lines) {
      const count = left.get(line) ?? 0;
      if (count) { left.set(line, count - 1); kept.push(line); } else other.push(line);
    }
    return { kept, other };
  };
  const was = part(before), now = part(after);
  return was.kept.every((line, index) => line === now.kept[index]) ? { added: now.other, removed: was.other } : null;
}

type ItemFields = { id: string; row: Row; requestedAction: string | null; actionExcerpted: boolean; result: string; excerpted: boolean;
  sameAs?: string; earlier?: boolean };
/** One entry as Jev reads it; superseded_by is added once every entry exists. */
const stateItem = ({ id, row, requestedAction, actionExcerpted, result, excerpted, sameAs, earlier }: ItemFields): StateEvidenceItem => ({
  id, tool: row.name, state: row.state, requested_action: requestedAction, action_excerpted: actionExcerpted, result, excerpted,
  ...(sameAs ? { same_as: sameAs } : {}), ...(earlier ? { earlier_run: true as const } : {}) });

type Prepared = { row: Row; original: string; result: string };
type Written = { text: string; envelope: number; reference?: number };
/**
 * This run's results from `from` on, as Jev reads them. A result that repeats an earlier whole entry of the same tool is
 * written as its difference from the one it differs least from (one step: never from another difference), when that,
 * with its entry, is shorter than the result with its own. `reference` indexes `items`; `differences` keeps the pairs.
 */
function writeRepeats(items: Prepared[], from: number, differences: Map<string, string | null>, envelope: (row: Row, repeat: boolean) => number): Written[] {
  const written: Written[] = [];
  for (let index = from; index < items.length; index++) {
    const { row, result } = items[index];
    let best: { text: string; reference: number } | undefined;
    for (let earlier = from; earlier < index; earlier++) {
      if (written[earlier - from].reference !== undefined || items[earlier].row.name !== row.name) continue;
      const pair = `${earlier} ${index}`;
      if (!differences.has(pair)) {
        const difference = lineDifference(items[earlier].result, result);
        differences.set(pair, difference && JSON.stringify(difference));
      }
      const text = differences.get(pair);
      if (text != null && (!best || Buffer.byteLength(text) <= Buffer.byteLength(best.text))) best = { text, reference: earlier };
    }
    const whole = { text: result, envelope: envelope(row, false) }, repeat = best && { ...best, envelope: envelope(row, true) };
    written.push(repeat && repeat.envelope + Buffer.byteLength(repeat.text) < whole.envelope + Buffer.byteLength(result) ? repeat : whole);
  }
  return written;
}

export type PreparedEvidence = { evidence: StateEvidenceItem[]; index: EvidenceIndexEntry[]; gaps: CoverageGap[]; suppliedBytes: number; originalBytes: number; omittedTools: number;
  /** Earlier runs' results supplied, and those considered but left out. */
  earlierRuns: number; earlierOmitted: number };

/** Verification initiated by the run loop itself (recordRunCall), including checks on Continue. */
export function harnessVerification(row: Pick<Row, "name" | "tool_call_id">) {
  return row.name === "verify_task" && ["verify", "resume_verify", "inspect_verify"].some(kind => row.tool_call_id?.startsWith(`${kind}_`));
}

/** Recorded calls only. Callers still match the result's tool name as well as its call ID. */
export function reviewToolCalls(rows: Row[]): Map<string, { name: string; arguments: string }> {
  const calls = new Map<string, { name: string; arguments: string }>();
  for (const row of rows) {
    if (row.role !== "assistant" || !row.tool_calls) continue;
    try {
      const parsed = JSON.parse(row.tool_calls);
      if (Array.isArray(parsed)) for (const call of parsed) {
        if (typeof call.id === "string" && typeof call.function?.name === "string" && typeof call.function?.arguments === "string") calls.set(call.id, call.function);
      }
    } catch { /* Legacy records may not retain valid arguments. Never infer them. */ }
  }
  return calls;
}

/**
 * Local source inventory, independent of the general review's byte budget.
 * Research commonly finishes with many recalls/file operations, which must not evict the pages
 * its answer cites. Only prepareResearchChecks' bounded passages leave this process, never this
 * whole inventory. Earlier runs retain the same few-result / newest-eight-candidate policy.
 */
export function researchEvidence(rows: Row[], redact: (text: string) => string = text => text, earlierRows: Row[] = []): StateEvidenceItem[] {
  const results = (list: Row[]) => list.filter(row => row.role === "tool" && row.name !== "review_answer");
  const current = results(rows);
  const earlier = current.length <= FEW_TOOL_ROWS
    ? results(earlierRows).filter(row => !EARLIER_SKIPPED.has(row.name)).slice(-EARLIER_ROWS) : [];
  const calls = reviewToolCalls([...earlierRows, ...rows]);
  const items = [...earlier.map(row => ({ row, earlier: true })), ...current.map(row => ({ row, earlier: false }))]
    .filter(({ row }) => RESEARCH_TOOLS.has(row.name)).map(({ row, earlier }) => {
      const call = calls.get(row.tool_call_id || "");
      const paired = call?.name === row.name ? call : undefined;
      const evidence: StateEvidenceItem = { id: row.id, tool: row.name, state: row.state,
        requested_action: paired ? redact(paired.arguments) : null, action_excerpted: false,
        result: redact(botToolText(row.name, splitHandle(row.content).content)), excerpted: false,
        ...(earlier ? { earlier_run: true as const } : {}) };
      return { evidence, key: paired ? JSON.stringify([row.name, actionKey(paired.arguments)]) : null };
    });
  // Compute retries before any truncation or redaction can collapse two different actions.
  // A later failed attempt still supersedes an earlier result, just as in the general review.
  const latest = new Map<string, string>();
  for (let index = items.length - 1; index >= 0; index--) {
    const { evidence, key } = items[index];
    if (key === null) continue;
    const replacement = latest.get(key);
    if (replacement) evidence.superseded_by = replacement;
    else latest.set(key, evidence.id);
  }
  return items.map(item => item.evidence);
}

/**
 * Share the budget across observations instead of clipping every source at 1.8 KB. rows: this run's; earlierRows: the
 * conversation's earlier runs' (tool calls and results), used only when this run has at most FEW_TOOL_ROWS results.
 * Every result of this run is a candidate, a repeat written as its difference (writeRepeats). The budget holds the newest
 * of them it can give whole or at least EXCERPT_FLOOR bytes each, their entries counted; the older ones are omittedTools.
 * suppliedBytes counts every result sent; originalBytes and omittedTools are this run's, as before earlier runs came in.
 */
export function reviewEvidence(rows: Row[], budget = EVIDENCE_BUDGET, redact: (text: string) => string = text => text,
  earlierRows: Row[] = []): PreparedEvidence {
  const calls = reviewToolCalls([...earlierRows, ...rows]);
  const results = (list: Row[]) => list.filter(row => row.role === "tool" && row.name !== "review_answer");
  const prepare = (row: Row) => ({ row, original: splitHandle(row.content).content, result: redact(botToolText(row.name, splitHandle(row.content).content)) });
  const all = results(rows), own = all.map(prepare);
  const earlierAll = all.length <= FEW_TOOL_ROWS ? results(earlierRows).filter(row => !EARLIER_SKIPPED.has(row.name)) : [];
  const candidates = earlierAll.slice(-EARLIER_ROWS).map(prepare);
  // Associate by call ID AND tool name; assistant requests are intent, not proof.
  const paired = (row: Row) => { const call = calls.get(row.tool_call_id || ""); return call?.name === row.name ? call : undefined; };
  const keyOf = (row: Row) => { const call = paired(row); return call ? actionKey(call.arguments) : null; };
  // An entry is measured as Jev reads it, less its result and requested action (they have budgets of their own): with the
  // widest id this review can give, and with room for superseded_by where a later result repeats its action.
  const sequence = [...candidates, ...own].map(item => item.row), keys = sequence.map(keyOf), id = `evidence_${sequence.length}`;
  const retried = new Set(sequence.filter((row, at) => keys[at] !== null
    && sequence.some((other, later) => later > at && other.name === row.name && keys[later] === keys[at])));
  const envelope = (row: Row, repeat: boolean, earlier = false) => Buffer.byteLength(JSON.stringify({ ...stateItem({ id, row, requestedAction: null,
    actionExcerpted: false, result: "", excerpted: false, sameAs: repeat ? id : undefined, earlier }), ...(retried.has(row) ? { superseded_by: id } : {}) }));
  const differences = new Map<string, string | null>();
  const fitFrom = (from: number) => {
    const written = writeRepeats(own, from, differences, envelope), sizes = written.map(item => Buffer.byteLength(item.text));
    const room = budget - written.reduce((sum, item) => sum + item.envelope, 0), fill = waterFill(sizes, Math.max(0, room));
    return room >= 0 && fill.allocated.every((bytes, at) => bytes >= sizes[at] || bytes >= EXCERPT_FLOOR) ? { from, written, fill } : null;
  };
  // All of them as a rule; otherwise the oldest result the budget can start from, by bisection (none always fits).
  let chosen = fitFrom(0);
  if (!chosen) {
    let low = 0, high = own.length;
    chosen = fitFrom(high)!;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2), fit = fitFrom(middle);
      if (fit) { high = middle; chosen = fit; } else low = middle;
    }
  }
  const { from, written, fill } = chosen;
  // Earlier runs' newest results share what this run's results leave. One too small to excerpt is left out rather than
  // sent as a placeholder: the gap says so, and it never limits the verdict.
  const room = fill.left - candidates.reduce((sum, item) => sum + envelope(item.row, false, true), 0);
  const shares = waterFill(candidates.map(item => Buffer.byteLength(item.result)), Math.max(0, room)).allocated;
  const kept = candidates.map((item, at) => ({ ...item, text: item.result, allocated: shares[at], earlier: true, reference: undefined as number | undefined }))
    .filter(item => item.allocated >= Buffer.byteLength(item.result) || item.allocated >= EXCERPT_FLOOR);
  const items = [...kept, ...own.slice(from).map((item, at) => ({ ...item, text: written[at].text, allocated: fill.allocated[at], earlier: false,
    reference: written[at].reference === undefined ? undefined : kept.length + written[at].reference! - from }))];
  let suppliedBytes = 0, truncated = false, actionsTruncated = false, earlierShortened = false, argumentBudget = 6000;
  // This run's requested actions get the argument budget first, in the order they ran; earlier runs' get what is left,
  // the newest first, since a follow-up usually recounts how the previous run ended.
  const positions = items.map((item, position) => ({ item, position }));
  const byBudget = [...positions.filter(({ item }) => !item.earlier), ...positions.filter(({ item }) => item.earlier).reverse()];
  const actions = new Map(byBudget.map(({ item, position }) => {
    const call = paired(item.row), args = call ? redact(call.arguments) : null;
    const requestedAction = args === null ? null : argumentBudget > 100 ? excerpt(args, Math.min(2400, argumentBudget)) : "";
    argumentBudget -= Buffer.byteLength(requestedAction || "");
    return [position, { requestedAction, actionExcerpted: args !== requestedAction, key: keyOf(item.row) }];
  }));
  const whole = items.map(item => item.allocated >= Buffer.byteLength(item.text));
  const evidence: StateEvidenceItem[] = [], index: EvidenceIndexEntry[] = [];
  items.forEach(({ row, original, text: full, allocated, earlier, reference }, position) => {
    // excerpt() adds a marker; reserve its bytes to keep the actual payload bounded.
    const text = whole[position] ? full : evidenceExcerpt(full, allocated - EXCERPT_MARKER);
    // A repeat of a shortened entry is shortened with it: not every line it shares with that entry is there.
    const complete = whole[position] && (reference === undefined || whole[reference]);
    const { requestedAction, actionExcerpted } = actions.get(position)!;
    // An earlier run's shortened result or action is the informational gap, never one of this run's evidence gaps.
    if (!complete) { if (earlier) earlierShortened = true; else truncated = true; }
    if (actionExcerpted) { if (earlier) earlierShortened = true; else actionsTruncated = true; }
    suppliedBytes += Buffer.byteLength(text);
    evidence.push(stateItem({ id: `evidence_${position + 1}`, row, requestedAction, actionExcerpted, result: text, excerpted: !complete,
      sameAs: reference === undefined ? undefined : `evidence_${reference + 1}`, earlier }));
    index.push({ tool: row.name, message_id: row.id, tool_call_id: row.tool_call_id || null, created: row.created, state: row.state,
      original_bytes: Buffer.byteLength(original), original_sha256: createHash("sha256").update(original).digest("hex"),
      supplied_bytes: Buffer.byteLength(text), excerpted: !complete, action_excerpted: actionExcerpted, ...(earlier ? { earlier_run: true } : {}) });
  });
  // A retried action supersedes its earlier attempt; the reviewer is told which entry replaces which instead of being asked
  // to order the list. Only the same tool with the same arguments is a retry: a failed lint is not replaced by a passing test.
  evidence.forEach((item, position) => {
    const key = actions.get(position)!.key;
    if (key === null) return;
    for (let later = evidence.length - 1; later > position; later--) {
      if (evidence[later].tool === item.tool && actions.get(later)!.key === key) { item.superseded_by = evidence[later].id; break; }
    }
  });
  const earlierRuns = evidence.filter(item => item.earlier_run).length, earlierOmitted = earlierAll.length - earlierRuns;
  const gaps = reviewGaps({ tools_omitted: from > 0, evidence_truncated: truncated, actions_truncated: actionsTruncated,
    earlier_runs_omitted: earlierOmitted > 0 || earlierShortened });
  const originalBytes = all.reduce((sum, row) => sum + Buffer.byteLength(splitHandle(row.content).content), 0);
  return { evidence, index, gaps, suppliedBytes, originalBytes, omittedTools: from, earlierRuns, earlierOmitted };
}
