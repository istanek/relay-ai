import { createHash } from "node:crypto";
import { excerpt } from "./limits";
import { splitHandle } from "./observations";
import { botToolText } from "./botImage";
import { reviewGaps } from "./reviewCoverage";
import type { CoverageGap, EvidenceIndexEntry } from "./types";
type Row = { id: string; name: string; content: string; created: number; state: string; role: string; tool_calls?: string; tool_call_id?: string };
/** What Jev sees per tool result: a stable label to refer to, the action and its outcome. Provenance stays in the index next to the judgment. */
export type StateEvidenceItem = { id: string; tool: string; state: string; requested_action: string | null; action_excerpted: boolean; result: string; excerpted: boolean; superseded_by?: string };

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

/** Share a bounded budget across observations instead of clipping every source at 1.8 KB. */
export function reviewEvidence(rows: Row[], budget = 18000, redact: (text: string) => string = text => text): { evidence: StateEvidenceItem[]; index: EvidenceIndexEntry[]; gaps: CoverageGap[]; suppliedBytes: number; originalBytes: number; omittedTools: number } {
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
  const all = rows.filter(row => row.role === "tool" && row.name !== "review_answer");
  const selected = all.slice(-24).map(row => ({ row, original: splitHandle(row.content).content, result: redact(botToolText(row.name, splitHandle(row.content).content)) }));
  const allocated = selected.map(() => 0); let remaining = budget;
  // Water filling keeps short results whole and redistributes their unused space.
  for (;;) {
    const pending = selected.map((item, index) => ({ index, bytes: Buffer.byteLength(item.result) })).filter(item => item.bytes > allocated[item.index]);
    if (!pending.length || remaining < pending.length) break;
    const share = Math.floor(remaining / pending.length);
    for (const item of pending) { const extra = Math.min(share, item.bytes - allocated[item.index]); allocated[item.index] += extra; remaining -= extra; }
  }
  let suppliedBytes = 0, truncated = false, actionsTruncated = false, argumentBudget = 6000;
  const evidence: StateEvidenceItem[] = [], index: EvidenceIndexEntry[] = [];
  selected.forEach(({ row, original, result }, position) => {
    // excerpt() adds a marker; reserve its bytes to keep the actual payload bounded.
    const whole = allocated[position] >= Buffer.byteLength(result);
    const text = whole ? result : allocated[position] > 100 ? evidenceExcerpt(result, allocated[position] - 80) : "[Evidence omitted: review input budget]";
    if (!whole) truncated = true;
    suppliedBytes += Buffer.byteLength(text);
    const call = calls.get(row.tool_call_id || "");
    // Associate by call ID AND tool name; assistant requests are intent, not proof.
    const args = call?.name === row.name ? redact(call.arguments) : null;
    const requestedAction = args === null ? null : argumentBudget > 100 ? excerpt(args, Math.min(2400, argumentBudget)) : "";
    argumentBudget -= Buffer.byteLength(requestedAction || "");
    const actionExcerpted = args !== requestedAction;
    if (actionExcerpted) actionsTruncated = true;
    evidence.push({ id: `evidence_${position + 1}`, tool: row.name, state: row.state, requested_action: requestedAction, action_excerpted: actionExcerpted, result: text, excerpted: !whole });
    index.push({ tool: row.name, message_id: row.id, tool_call_id: row.tool_call_id || null, created: row.created, state: row.state, original_bytes: Buffer.byteLength(original), original_sha256: createHash("sha256").update(original).digest("hex"), supplied_bytes: Buffer.byteLength(text), excerpted: !whole, action_excerpted: actionExcerpted });
  });
  // A retried action supersedes its earlier attempt; the reviewer is told which entry replaces which instead of being asked to order the list.
  evidence.forEach((item, position) => {
    if (item.requested_action === null) return;
    const later = evidence.slice(position + 1).reverse().find(candidate => candidate.tool === item.tool && candidate.requested_action === item.requested_action);
    if (later) item.superseded_by = later.id;
  });
  return { evidence, index, gaps: reviewGaps({ tools_omitted: selected.length !== all.length, evidence_truncated: truncated, actions_truncated: actionsTruncated }), suppliedBytes,
    originalBytes: all.reduce((sum, row) => sum + Buffer.byteLength(splitHandle(row.content).content), 0), omittedTools: all.length - selected.length };
}
