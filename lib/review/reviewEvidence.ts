import { createHash } from "node:crypto";
import { excerpt } from "../platform/limits";
import { splitHandle } from "../prompt/observations";
import { botToolText } from "../team/botImage";
import { reviewGaps } from "./reviewCoverage";
import type { CoverageGap, EvidenceIndexEntry } from "../types";
type Row = { id: string; name: string; content: string; created: number; state: string; role: string; tool_calls?: string; tool_call_id?: string };
/** What Jev sees per tool result: a stable label to refer to, the action and its outcome. Provenance stays in the index next
 * to the judgment. earlier_run: a result from an earlier run of the conversation, present only on those entries. */
export type StateEvidenceItem = { id: string; tool: string; state: string; requested_action: string | null; action_excerpted: boolean; result: string; excerpted: boolean; superseded_by?: string; earlier_run?: true };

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
/**
 * A long tool result keeps its head and tail, and the lines in between that name
 * a failure, so a FAIL at line 191 of a 25 KB log is not what the excerpt drops
 * (phase C found exactly that case). Results are JSON text, so escaped newlines
 * count as line breaks too. Falls back to the plain head-and-tail excerpt when
 * nothing in the middle is salient or the result would still not fit.
 */
export function evidenceExcerpt(text: string, budget: number): string {
  if (Buffer.byteLength(text) <= budget) return text;
  const separator = text.includes("\\n") ? "\\n" : "\n";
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
    const line = Buffer.byteLength(item.line) > 300 ? excerpt(item.line, 300) : item.line;
    if (used + size(line) + 48 > middleBudget) { dropped++; continue; }
    if (item.index > previous + 1) middle.push(`[… ${item.index - previous - 1} lines omitted …]`);
    middle.push(line); used += size(line) + 48; previous = item.index;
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

export type PreparedEvidence = { evidence: StateEvidenceItem[]; index: EvidenceIndexEntry[]; gaps: CoverageGap[]; suppliedBytes: number; originalBytes: number; omittedTools: number;
  /** Earlier runs' results supplied, and those considered but left out. */
  earlierRuns: number; earlierOmitted: number };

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
 * Local source inventory, independent of the general review's last-24-results and byte limits.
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
 * Share a bounded budget across observations instead of clipping every source at 1.8 KB. rows: this run's; earlierRows:
 * the conversation's earlier runs' (tool calls and results), used only when this run has at most FEW_TOOL_ROWS results.
 * suppliedBytes counts every result sent; originalBytes and omittedTools are this run's, as before earlier runs came in.
 */
export function reviewEvidence(rows: Row[], budget = 18000, redact: (text: string) => string = text => text, earlierRows: Row[] = []): PreparedEvidence {
  const calls = reviewToolCalls([...earlierRows, ...rows]);
  const results = (list: Row[]) => list.filter(row => row.role === "tool" && row.name !== "review_answer");
  const prepare = (row: Row) => ({ row, original: splitHandle(row.content).content, result: redact(botToolText(row.name, splitHandle(row.content).content)) });
  const all = results(rows), selected = all.slice(-24).map(prepare);
  const current = waterFill(selected.map(item => Buffer.byteLength(item.result)), budget);
  // Earlier runs' newest results share what this run's results leave, in the slots they leave. One too small to excerpt
  // is left out rather than sent as a placeholder: the gap says so, and it never limits the verdict.
  const earlierAll = all.length <= FEW_TOOL_ROWS ? results(earlierRows).filter(row => !EARLIER_SKIPPED.has(row.name)) : [], slots = Math.min(EARLIER_ROWS, 24 - selected.length);
  const candidates = (slots > 0 ? earlierAll.slice(-slots) : []).map(prepare);
  const shares = waterFill(candidates.map(item => Buffer.byteLength(item.result)), current.left).allocated;
  const items = [...candidates.map((item, position) => ({ ...item, allocated: shares[position], earlier: true }))
    .filter(item => item.allocated >= Buffer.byteLength(item.result) || item.allocated > 100),
    ...selected.map((item, position) => ({ ...item, allocated: current.allocated[position], earlier: false }))];
  let suppliedBytes = 0, truncated = false, actionsTruncated = false, earlierShortened = false, argumentBudget = 6000;
  // This run's requested actions get the argument budget first, in the order they ran; earlier runs' get what is left,
  // the newest first, since a follow-up usually recounts how the previous run ended.
  const positions = items.map((item, position) => ({ item, position }));
  const byBudget = [...positions.filter(({ item }) => !item.earlier), ...positions.filter(({ item }) => item.earlier).reverse()];
  const actions = new Map(byBudget.map(({ item, position }) => {
    const call = calls.get(item.row.tool_call_id || "");
    // Associate by call ID AND tool name; assistant requests are intent, not proof.
    const paired = call?.name === item.row.name ? call : undefined, args = paired ? redact(paired.arguments) : null;
    const requestedAction = args === null ? null : argumentBudget > 100 ? excerpt(args, Math.min(2400, argumentBudget)) : "";
    argumentBudget -= Buffer.byteLength(requestedAction || "");
    return [position, { requestedAction, actionExcerpted: args !== requestedAction, key: paired ? actionKey(paired.arguments) : null }];
  }));
  const evidence: StateEvidenceItem[] = [], index: EvidenceIndexEntry[] = [];
  items.forEach(({ row, original, result, allocated, earlier }, position) => {
    // excerpt() adds a marker; reserve its bytes to keep the actual payload bounded.
    const whole = allocated >= Buffer.byteLength(result);
    const text = whole ? result : allocated > 100 ? evidenceExcerpt(result, allocated - 80) : "[Evidence omitted: review input budget]";
    const { requestedAction, actionExcerpted } = actions.get(position)!;
    // An earlier run's shortened result or action is the informational gap, never one of this run's evidence gaps.
    if (!whole) { if (earlier) earlierShortened = true; else truncated = true; }
    if (actionExcerpted) { if (earlier) earlierShortened = true; else actionsTruncated = true; }
    suppliedBytes += Buffer.byteLength(text);
    evidence.push({ id: `evidence_${position + 1}`, tool: row.name, state: row.state, requested_action: requestedAction, action_excerpted: actionExcerpted, result: text, excerpted: !whole, ...(earlier ? { earlier_run: true as const } : {}) });
    index.push({ tool: row.name, message_id: row.id, tool_call_id: row.tool_call_id || null, created: row.created, state: row.state, original_bytes: Buffer.byteLength(original), original_sha256: createHash("sha256").update(original).digest("hex"), supplied_bytes: Buffer.byteLength(text), excerpted: !whole, action_excerpted: actionExcerpted, ...(earlier ? { earlier_run: true } : {}) });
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
  return { evidence, index, gaps: reviewGaps({ tools_omitted: selected.length !== all.length, evidence_truncated: truncated, actions_truncated: actionsTruncated, earlier_runs_omitted: earlierOmitted > 0 || earlierShortened }),
    suppliedBytes, originalBytes: all.reduce((sum, row) => sum + Buffer.byteLength(splitHandle(row.content).content), 0), omittedTools: all.length - selected.length, earlierRuns, earlierOmitted };
}
