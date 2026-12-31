import { createHash } from "node:crypto";
import { posix, win32 } from "node:path";
import { RECALL_PAGE_BYTES } from "../prompt/observations";
import { BOOKKEEPING_TOOLS, FILE_WRITERS } from "../tools/toolRegistry";

const MAX_NEUTRAL_BOOKKEEPING = 2;
const CONTRACT_STALLS = 2;
const CONTRACT_CORRECTION = "Repeated contract calls saved no changes. Stop resending the batch. Read the saved requirements and the last refusal. "
  + "Send one corrected revise_checks item. Set ref to the requirement id to add a check or the check id to replace it. "
  + "Give a reason and only the fields for this kind. "
  + "If already saved, use the existing checks. If blocked, state what remains unverified. Never weaken a requirement.";
/** Calls without new evidence before the correction is shown, and after its delivery before the run closes. */
const STALLS_BEFORE_CORRECTION = 4, STALLS_AFTER_CORRECTION = 3;
/** How many of the latest calls the correction quotes. */
const RECENT_ACTIVITY = 5;

export const INSPECTION_STALL_REASON = "Stopped repeated inspections after a bounded correction because they produced no new evidence or changed result. Report the verified findings and their coverage; any unverified or unfinished work remains unfinished.";

type RecordValue = Record<string, any>;
const object = (value: unknown): RecordValue => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** A sha256 in hex, as tools report a file's or an image's content. */
export const isSha256 = (value: unknown): boolean => /^[a-f0-9]{64}$/i.test(String(value));
/** One key per file however its path is spelled: forward slashes, normalized, and lower case on Windows. */
export const pathKey = (value: unknown) => {
  const path = posix.normalize(String(value ?? ".").replaceAll("\\", "/"));
  return process.platform === "win32" ? path.toLowerCase() : path;
};
const transportFields = new Set(["ms", "checkedAt", "elapsedMs", "capturedAt", "requestId", "observationId", "runId", "conversationId", "handle", "attachment_id", "attachmentId", "browserSession", "contextRecovery", "recordRequirements"]);
// Process identity proves containment, not task progress. Preserve the proof's
// actual outcome (started/empty/kind) and all output; never mutate its ledger.
const stableResult = (value: unknown, parent = ""): unknown => Array.isArray(value) ? value.map(item => stableResult(item, parent)) : value && typeof value === "object"
  ? Object.fromEntries(Object.entries(value).filter(([key]) => !transportFields.has(key) && !(parent === "terminationProof" && key === "primaryPid"))
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stableResult(item, key)])) : value;
/** A new diagnostic report location is not a new check outcome. Interpret only
 * complete JSON outcome records with explicit facts; leave ordinary output and
 * nested source/proof data literal. This projection never changes saved output. */
function diagnosticOutput(text: unknown): unknown {
  if (typeof text !== "string") return text;
  const record = (value: string): string | undefined => {
    let result: RecordValue;
    try { result = object(JSON.parse(value)); } catch { return; }
    if (typeof result.passed !== "boolean" || ![result.failures, result.results].some(Array.isArray)) return;
    let changed = false;
    const copy = { ...result };
    for (const key of ["proof", "report", "proofPath", "reportPath"]) {
      const path = copy[key];
      if (typeof path !== "string" || !path || /[\r\n\x00]/.test(path) || /^[a-z][a-z\d+.-]*:\/\//i.test(path)) continue;
      const relativeFile = /[\\/]/.test(path) && /^[^<>:"|?*]+\.[a-z][a-z\d]{0,15}$/i.test(path);
      if (!posix.isAbsolute(path) && !win32.isAbsolute(path) && !relativeFile) continue;
      copy[key] = "[diagnostic report path]"; changed = true;
    }
    return changed ? JSON.stringify(copy) : undefined;
  };
  return record(text) ?? text.split(/(\r?\n)/).map(line => record(line) ?? line).join("");
}
/**
 * How long a command took is not its outcome: test runners print durations ("Time: 2.134 s", "duration_ms 41.3"), so
 * the same failing run looked new every time. For comparison only; the saved output is untouched.
 */
function withoutTimings(text: unknown): unknown {
  return typeof text === "string"
    ? text.replace(/\bduration_ms:? [\d.]+/g, "duration_ms [time]").replace(/\b\d+(?:[.,]\d+)?\s?(?:ms|s|sec|secs|seconds|min)\b/g, "[time]") : text;
}
/**
 * The evidence key of a verify_task or run_command call, or null when the call ran nothing. Only a check that ran has
 * an outcome: a refused call is recorded as { error } without results or an exit code, and its wording changes with
 * what it lists (the review gate names the lines still to read), so ten refused verify_task calls each looked like new
 * evidence (live run 2026-11-10; audit 2026-11-11).
 */
function checkOutcomeKey(name: string, args: RecordValue, result: RecordValue): string | null {
  const ran = name === "verify_task" ? Array.isArray(result.results) : "exitCode" in result;
  if (typeof result.error === "string" && !ran) return null;
  const { pid: _pid, ...command } = result;
  const evidence = name === "run_command"
    ? { ...command, stdout: withoutTimings(diagnosticOutput(command.stdout)), stderr: withoutTimings(diagnosticOutput(command.stderr)) }
    : verificationProgress(result);
  return `check:${name}:${name === "run_command" ? String(args.command).trim() : ""}:${hash(stableResult(evidence))}`;
}
/** Compare typed verification outcomes, not diagnostic delivery details.
 * Command reports share the ordinary command projection; successful versioned
 * browser assertions exclude samples only. Failures and ordinary browser text stay literal. */
function verificationProgress(result: RecordValue): RecordValue {
  if (!Array.isArray(result.results)) return result;
  const complete = result.passed === true && result.checksPassed !== false && !result.cancelled && result.acceptanceCoverage?.complete !== false
    && result.results.length > 0 && result.results.every((item: unknown) => object(item).passed === true);
  const versioned = typeof result.evidenceVersion === "string" && isSha256(result.evidenceVersion);
  const sourcePaths = new Set(result.results.flatMap((value: unknown) => {
    const evidence = object(object(value).evidence);
    return typeof evidence.path === "string" && typeof evidence.sha256 === "string" && isSha256(evidence.sha256) ? [pathKey(evidence.path)] : [];
  }));
  return { ...result, results: result.results.map((value: unknown) => {
    const item = object(value), check = object(item.check), evidence = item.evidence;
    if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) return value;
    if (check.kind === "command") return { ...item, evidence: { ...evidence, stdout: diagnosticOutput(evidence.stdout), stderr: diagnosticOutput(evidence.stderr) } };
    if (complete && check.kind === "browser" && item.passed === true && object(evidence.assertion).passed === true
      && (versioned || typeof check.target === "string" && sourcePaths.has(pathKey(check.target)))) {
      // A passing assertion on the same verified inputs is the same outcome.
      // Diagnostic DOM samples/canvas counters remain in the saved receipt;
      // arbitrary browser observations and all failed/partial checks stay literal.
      const { elements: _elements, resources: _resources, ...assertion } = evidence.assertion;
      return { ...item, evidence: { ...evidence, assertion } };
    }
    return value;
  }) };
}
const browserText = (value: unknown) => typeof value === "string" ? value.replace(/\be\d+\b/g, "ref") : value;

export const PROGRESS_CORRECTION = "The harness observed repeated inspection of already-seen evidence without a changed output or new check result. Stop repeating the same reads/searches. If your existing role obligations are current and no unresolved findings remain, deliver the supported final result with its limitations; do not rerun unchanged passing checks. Otherwise, for research or email review summarize retrieved evidence with source links and precise coverage, or fetch a genuinely missing message/body/page; a different query or receipt ID is not new evidence. For a file repair, choose one concrete failed check and use your permitted role: coding coordinators dispatch repairs and verify the handback; implementation workers repair their assigned batch; read-only consultants return findings to the parent. Other owners may repair directly with current bytes and verify the result. If required content was compacted, a relevant read/recall is valid; genuinely new pages and changed sources remain available. Do not change acceptance criteria. If an exact prerequisite is missing, explain that blocker and unfinished work instead of claiming completion.";

type EvidenceField = { key: string; entity: RecordValue; field: string; value: unknown };
type SourceRange = { key: string; from: number; to: number };
const MAX_CONTEXT_IMAGE_RECOVERIES = 4;
const MAX_CONTEXT_RECOVERY_BYTES = 32 * 1024;
/** Only source content counts: queries, handles, estimates and cursor changes are
 * transport metadata. Search snippets and newly read bodies share message identity. */
function googleEvidence(name: string, result: RecordValue, args: RecordValue = {}): { scope: string; fields: EvidenceField[] } | undefined {
  const service = name.startsWith("gmail_") ? "gmail" : name.startsWith("drive_") ? "drive" : name.startsWith("calendar_") ? "calendar" : undefined;
  if (!service) return;
  const data = result.data && typeof result.data === "object" ? object(result.data) : result;
  const scope = `${service}:${String(result.sourceAccount ?? data.accountId ?? args.account_id ?? "")}:${String(data.calendarId ?? "")}`;
  const fields: EvidenceField[] = [];
  const collect = (entity: RecordValue, id: unknown, names: string[]) => {
    if (typeof id !== "string" || !id) return;
    for (const field of names) if (entity[field] !== undefined) fields.push({ key: `${scope}:${id}:${field}:${hash(stableResult(entity[field]))}`, entity, field, value: entity[field] });
  };
  const messageFields = ["id", "threadId", "subject", "from", "to", "date", "snippet", "labels", "text", "truncated", "attachments", "unavailableBody"];
  for (const message of Array.isArray(data.messages) ? data.messages : []) collect(object(message), object(message).id, messageFields);
  for (const thread of Array.isArray(data.threads) ? data.threads : []) for (const message of Array.isArray(object(thread).messages) ? thread.messages : []) collect(object(message), object(message).id, messageFields);
  for (const file of Array.isArray(data.files) ? data.files : []) collect(object(file), object(file).id, ["id", "name", "mimeType", "modifiedTime", "size"]);
  if (service === "drive" && data.fileId) collect(data, data.fileId, ["name", "mimeType", "text", "truncated"]);
  for (const event of Array.isArray(data.events) ? data.events : []) collect(object(event), object(event).id, ["id", "title", "description", "location", "start", "end", "status", "organizer", "attendees", "attendeesTruncated"]);
  for (const calendar of Array.isArray(data.calendars) ? data.calendars : []) collect(object(calendar), object(calendar).id, ["id", "name", "timeZone", "accessRole", "enabled"]);
  return { scope, fields };
}

/** Measures newly observed content, not varying tool spelling or model claims.
 * New read ranges/pages remain progress, and this never caches/guesses file bytes. */
export class RunProgress {
  private seen = new Set<string>();
  private lines = new Map<string, string>();
  private sourceColumns = new Map<string, [number, number][]>();
  private stalled = 0;
  private bookkeeping = 0;
  private unchangedContracts = 0;
  private correction?: "contract" | "inspection" | "mcp";
  private lastMcpFailure = "";
  private correctedAt: number | null = null;
  private recent: string[] = [];
  private archives = new Map<string, { pages: number[]; lines: { start: number; end: number; key: string }[] }>();
  private recalled = new Map<string, [number, number][]>();
  private recovered = new Map<string, [number, number][]>();
  private recoveryImages = 0;
  private recoveryBytes = 0;
  private version = 0;
  private browserUrl = "";

  /** Restoring genuinely evicted evidence is useful, but it is not new evidence.
   * One bounded pass per progress episode survives compaction without granting
   * another pass for a renamed archive or a new compaction generation. */
  private restoredContext(name: string, result: RecordValue): boolean {
    if (!["omitted", "packed"].includes(result.contextRecovery?.reason) || typeof result.contextRecovery?.sourceMessageId !== "string") return false;
    const ranges: SourceRange[] = [];
    let bytes = 0, image = false;
    const imageHash = result.sourceSha256 ?? result.sha256;
    if ((name === "view_image" || (name === "obs_recall" && typeof result.attachment_id === "string"))
      && typeof imageHash === "string" && isSha256(imageHash)) {
      // Images have bounded decoded dimensions and a separate count allowance;
      // text restoration is bounded by bytes, independent of its page sizes.
      image = true;
      ranges.push({ key: `image:${imageHash.toLowerCase()}`, from: 0, to: 1 });
    } else if (name === "read_file" && typeof result.content === "string" && isSha256(result.sha256)) {
      bytes = Buffer.byteLength(result.content);
      const start = Number(result.startLine) || 1, source = `${pathKey(result.path)}:${result.sha256}`;
      result.content.split(/\r?\n/).forEach((line: string, index: number) => {
        const length = Buffer.byteLength(JSON.stringify(line).slice(1, -1));
        if (length) ranges.push({ key: `${source}:${start + index}`, from: 0, to: length });
      });
    } else if (name === "obs_recall" && typeof result.text === "string") {
      const archive = this.archives.get(String(result.handle)), start = archive?.pages[Number(result.page) - 1];
      if (!archive || start === undefined) return false;
      bytes = Buffer.byteLength(result.text);
      const end = start + bytes;
      for (const line of archive.lines) if (line.start < end && line.end > start) {
        ranges.push({ key: line.key, from: Math.max(start, line.start) - line.start, to: Math.min(end, line.end) - line.start });
      }
    }
    if (!ranges.length || image && this.recoveryImages >= MAX_CONTEXT_IMAGE_RECOVERIES || this.recoveryBytes + bytes > MAX_CONTEXT_RECOVERY_BYTES) return false;
    // Overlapping re-reads do not buy more allowance, even when their handle,
    // path spelling, requested range or compaction generation changes.
    if (ranges.some(range => (this.recovered.get(range.key) ?? []).some(([from, to]) => range.from < to && range.to > from))) return false;
    for (const range of ranges) this.recovered.set(range.key, [...(this.recovered.get(range.key) ?? []), [range.from, range.to]]);
    if (image) this.recoveryImages++;
    this.recoveryBytes += bytes;
    return true;
  }

  /** Map archived JSON bytes back to original file lines. A new archive ID or
   * shifted JSON/page boundary must not turn the same source bytes into progress.
   * Recall coverage is separate from read coverage: one initial paging pass after
   * compaction is useful, even though the full result was originally recorded. */
  registerArchive(handle: string, name: string, payload: string) {
    if (this.archives.has(handle)) return;
    let result: RecordValue;
    try { result = object(JSON.parse(payload)); } catch { return; }
    const evidence = googleEvidence(name, result);
    if (name !== "read_file" && !evidence) return;
    const buffer = Buffer.from(payload), pages: number[] = [];
    for (let start = 0; start < buffer.length; start += RECALL_PAGE_BYTES) {
      let boundary = start;
      while (boundary > 0 && (buffer[boundary] & 0xc0) === 0x80) boundary--;
      pages.push(boundary);
    }
    if (evidence) {
      const lines: { start: number; end: number; key: string }[] = [];
      const locations = new Map<RecordValue, number>();
      for (const item of evidence.fields) {
        // Offsets are local to the stable field, so different query wrappers or
        // page boundaries cannot make its already recalled bytes new again.
        let entityStart = locations.get(item.entity);
        if (entityStart === undefined) { entityStart = payload.indexOf(JSON.stringify(item.entity)); locations.set(item.entity, entityStart); }
        if (entityStart < 0) continue;
        const fieldMarker = `${JSON.stringify(item.field)}:`, encoded = JSON.stringify(item.value);
        const relative = JSON.stringify(item.entity).indexOf(fieldMarker + encoded);
        if (relative < 0) continue;
        const start = Buffer.byteLength(payload.slice(0, entityStart + relative + fieldMarker.length));
        lines.push({ start, end: start + Buffer.byteLength(encoded), key: `google:${item.key}` });
      }
      this.archives.set(handle, { pages, lines });
      if (this.archives.size > 1000) this.archives.delete(this.archives.keys().next().value!);
      return;
    }
    if (typeof result.content !== "string" || typeof result.sha256 !== "string") return;
    const encoded = JSON.stringify(result.content), marker = `"content":${encoded}`, index = payload.indexOf(marker);
    if (index < 0) return;
    let offset = Buffer.byteLength(payload.slice(0, index) + '"content":"'), lineNumber = Number(result.startLine) || 1;
    const lines: { start: number; end: number; key: string }[] = [];
    const parts = result.content.split(/(\r?\n)/);
    for (let part = 0; part < parts.length; part++) {
      const length = Buffer.byteLength(JSON.stringify(parts[part]).slice(1, -1));
      if (part % 2) lineNumber++;
      else if (length) lines.push({ start: offset, end: offset + length, key: `${pathKey(result.path)}:${result.sha256}:${lineNumber}` });
      offset += length;
    }
    this.archives.set(handle, { pages, lines });
    if (this.archives.size > 1000) this.archives.delete(this.archives.keys().next().value!);
  }

  private recallIsNew(result: RecordValue): boolean | undefined {
    const archive = this.archives.get(String(result.handle));
    if (!archive || typeof result.text !== "string") return undefined;
    const start = archive.pages[Number(result.page) - 1];
    if (start === undefined) return undefined;
    const end = start + Buffer.byteLength(result.text);
    let newBytes = 0;
    for (const line of archive.lines) {
      if (line.end <= start || line.start >= end) continue;
      const range: [number, number] = [Math.max(start, line.start) - line.start, Math.min(end, line.end) - line.start];
      const known = this.recalled.get(line.key) ?? [];
      let unseen = range[1] - range[0];
      for (const [from, to] of known) unseen -= Math.max(0, Math.min(to, range[1]) - Math.max(from, range[0]));
      newBytes += Math.max(0, unseen);
      const merged: [number, number][] = [];
      for (const interval of [...known, range].sort((a, b) => a[0] - b[0])) {
        const previous = merged.at(-1);
        if (previous && interval[0] <= previous[1]) previous[1] = Math.max(previous[1], interval[1]);
        else merged.push([...interval]);
      }
      this.recalled.set(line.key, merged);
      if (this.recalled.size > 50000) this.recalled.delete(this.recalled.keys().next().value!);
    }
    return newBytes > 0;
  }

  observe(name: string, args: Record<string, unknown>, value: unknown, state: string, historySource?: { tool: string; value: unknown }) {
    const result = object(value);
    if (name === "browser" && state === "done") {
      if (typeof result.url === "string") this.browserUrl = result.url;
    }
    let fresh = false;
    const add = (key: string) => {
      if (!this.seen.has(key)) {
        this.seen.add(key); fresh = true;
        if (this.seen.size > 10000) this.seen.delete(this.seen.values().next().value!);
      }
    };
    const line = (path: string, number: number, text: string) => {
      const key = `${path}:${number}`, digest = hash(text);
      if (this.lines.get(key) !== digest) {
        this.lines.set(key, digest); add(`line:${key}:${digest}`);
        if (this.lines.size > 50000) this.lines.delete(this.lines.keys().next().value!);
      }
    };
    const google = googleEvidence(name, result, args);
    if (state === "done" && google) {
      for (const field of google.fields) add(`google:${field.key}`);
      if (!google.fields.length) add(`google-empty:${google.scope}:${name}`);
    } else if (state === "done" && name === "read_file") {
      const path = pathKey(result.path ?? args.path), start = Number(result.startLine) || 1;
      // A changed complete-file hash is new evidence even if the chosen range
      // stayed the same. Repeated ranges at the same hash are not new progress.
      if (typeof result.sha256 === "string") add(`file:${path}:${result.sha256}`);
      const columns = (number: number, from: number, to: number) => {
        const key = `${path}:${result.sha256}:${number}`, previous = this.sourceColumns.get(key) ?? [];
        let unseen = to - from;
        for (const [first, last] of previous) unseen -= Math.max(0, Math.min(to, last) - Math.max(from, first));
        const merged: [number, number][] = [];
        for (const range of [...previous, [from, to] as [number, number]].sort((a, b) => a[0] - b[0])) {
          const last = merged.at(-1);
          if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]); else merged.push([...range]);
        }
        this.sourceColumns.set(key, merged);
        if (this.sourceColumns.size > 50000) this.sourceColumns.delete(this.sourceColumns.keys().next().value!);
        return unseen > 0;
      };
      if (typeof result.content === "string") result.content.split(/\r?\n/).forEach((text: string, index: number) => {
        line(path, start + index, text); columns(start + index, 0, Array.from(text).length);
      });
      const fragment = object(result.fragment);
      if (typeof result.sha256 === "string" && isSha256(result.sha256) && fragment.line === start
        && Number.isSafeInteger(fragment.startColumn) && Number.isSafeInteger(fragment.endColumn) && Number.isSafeInteger(fragment.totalColumns)
        && fragment.startColumn >= 1 && fragment.endColumn <= fragment.totalColumns && fragment.endColumn >= fragment.startColumn
        && typeof fragment.text === "string" && Array.from(fragment.text).length === fragment.endColumn - fragment.startColumn + 1
        && columns(start, fragment.startColumn - 1, fragment.endColumn)) add(`source-columns:${path}:${result.sha256}:${start}:${fragment.startColumn}:${fragment.endColumn}`);
    } else if (state === "done" && name === "search_files") {
      for (const match of Array.isArray(result.matches) ? result.matches : []) {
        const item = object(match), path = pathKey(item.path);
        // Search excerpts can truncate a line already read in full.
        const known = this.lines.get(`${path}:${item.line}`);
        if (!known) line(path, Number(item.line), String(item.text ?? ""));
        else add(`search-line:${path}:${item.line}:${hash(item.text)}`);
      }
      if (!result.matches?.length) add(`empty-search:${pathKey(args.path)}`);
    } else if (state === "done" && name === "list_files") {
      for (const item of Array.isArray(result.entries) ? result.entries : []) add(`entry:${hash(item)}`);
      if (!result.entries?.length) add(`empty-list:${pathKey(args.path)}`);
    } else if (state === "done" && name === "browser" && args.action === "scroll") {
      // Identical scroll requests can make real progress down a page. Only the
      // observed result counts, never requested amount, ref IDs or elapsed time.
      const scope = this.browserUrl;
      const scroll = object(result.scroll);
      if ([scroll.x, scroll.y, scroll.width, scroll.height].every(value => typeof value === "number" && Number.isFinite(value))) {
        add(`browser-scroll:${scope}:${scroll.x}:${scroll.y}:${scroll.width}:${scroll.height}`);
      } else {
        // Older browser replies expose their observed position in the host
        // summary. Keep recorded results usable without treating arbitrary
        // changing wording (or renamed control refs) as movement.
        const position = typeof result.summary === "string" ? /\bscroll (-?\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)/.exec(result.summary) : null;
        if (position) add(`browser-scroll:${scope}:y:${position[1]}:${position[2]}`);
      }
      const canonical = (text: string) => text.replace(/\[e\d+\]/g, "[ref]");
      if (typeof result.changed === "string" && result.changed.trim()) add(`browser-scroll-text:${scope}:${hash(canonical(result.changed))}`);
      for (const element of Array.isArray(result.newElements) ? result.newElements : []) {
        if (typeof element === "string" && element.trim()) add(`browser-scroll-control:${scope}:${hash(canonical(element))}`);
      }
    } else if (state === "done" && name === "browser") {
      // Result facts, never requested refs or transport identities. Identical
      // increment clicks keep working when the observed count changes; empty
      // deltas, screenshot IDs and fresh sessions cannot invent progress.
      if (typeof result.sha256 === "string") add(`browser-pixels:${result.sha256}`);
      if (typeof result.page === "string" && result.page.trim()) add(`browser-page:${this.browserUrl}:${hash(browserText(result.page))}`);
      if (typeof result.changed === "string" && result.changed.trim()) add(`browser-text:${this.browserUrl}:${hash(browserText(result.changed))}`);
      for (const element of Array.isArray(result.newElements) ? result.newElements : []) {
        if (typeof element === "string" && element.trim()) add(`browser-control:${this.browserUrl}:${hash(browserText(element))}`);
      }
      if (result.element && typeof result.element === "object") {
        const { ref: _ref, ...element } = result.element;
        add(`browser-target:${this.browserUrl}:${hash(stableResult(element))}`);
      }
      // Removal and network outcomes may carry evidence without new page text.
      if (Number(result.removedLines) > 0) add(`browser-removed:${this.browserUrl}:${hash([browserText(result.changed),result.removedLines,(Array.isArray(result.newElements) ? result.newElements : []).map(browserText)])}`);
      for (const key of ["sent", "refused", "errors", "failedRequests"]) if (Array.isArray(result[key]) && result[key].length) add(`browser-${key}:${this.browserUrl}:${hash(stableResult(result[key]))}`);
    } else if (state === "done" && name === "obs_recall") {
      // Image recall carries pixels separately, not result.text. Stable image
      // content matters; attachment IDs, archive aliases and timestamps do not.
      if (typeof result.attachment_id === "string") {
        const source = result.sourceSha256 ?? result.sha256;
        if (typeof source === "string" && isSha256(source)) add(`image:${source.toLowerCase()}`);
      } else if (typeof result.text === "string" && result.text.length) {
        // Re-reading the same large result can create another archive handle.
        // Its identical page is still old evidence, regardless of that new ID.
        const sourceFresh = this.recallIsNew(result);
        if (sourceFresh === undefined) add(`recall:${result.tool ?? ""}:${result.page}:${hash(result.text)}`);
        else fresh = sourceFresh;
      }
      // Unknown handles and malformed/empty recall results are not evidence.
    } else if (state === "done" && name === "history_recall") {
      // Historical rows grow during a run. Do not mistake our own newer call
      // transcript for fresh task evidence on repeated reads of the same page.
      const source = object(historySource?.value);
      const identity = historySource?.tool === "verify_task" && typeof source.passed === "boolean" && Array.isArray(source.results)
        ? `verification:${hash(stableResult(verificationProgress(source)))}` : String(args.query ?? "").toLowerCase();
      add(`history:${identity}:${result.page}`);
    } else if (state === "done" && name === "session_search") {
      for (const match of Array.isArray(result.matches) ? result.matches : []) add(`session:${hash(match)}`);
    } else if (name === "update_plan") {
      add("initial-plan"); // Cosmetic plan rewrites cannot hide an inspection loop.
    } else if (state === "done" && (name === "view_shared_screen" || name === "read_chrome_tab")) {
      // A newer delivery time is not new evidence when the actual pixels did not change.
      add(`screen:${result.source}:${result.sha256}`);
    } else if (state === "done" && name === "view_image") {
      if (typeof result.sha256 === "string" && isSha256(result.sha256)) add(`image:${result.sha256.toLowerCase()}`);
    } else if (state === "done" && FILE_WRITERS.includes(name)) {
      add(`artifact:${pathKey(result.path ?? args.path)}:${result.sha256 ?? hash(stableResult(result))}`);
    } else if (state === "done" && name === "dispatch_coding_worker") {
      // A partial handback can contain real changes and failed checks. Measure
      // those recorded facts, never child IDs, answer wording or its completion
      // claim. The manifest is an observed file version, not proof of a write;
      // share the read-file key so an unchanged version already seen by the
      // parent cannot manufacture progress simply by returning from a worker.
      for (const artifact of Array.isArray(result.artifacts) ? result.artifacts : []) {
        const item = object(artifact);
        if (typeof item.path === "string" && item.path.trim() && typeof item.sha256 === "string" && isSha256(item.sha256)) {
          add(`file:${pathKey(item.path)}:${item.sha256.toLowerCase()}`);
        }
      }
      const evidence = object(result.workerEvidence), verification = object(evidence.verification);
      for (const check of Array.isArray(verification.results) ? verification.results : []) {
        const item = object(check);
        if (typeof item.passed !== "boolean" || typeof item.kind !== "string" || typeof item.description !== "string") continue;
        add(`worker-check:${hash({ kind: item.kind, description: item.description, passed: item.passed, detail: browserText(item.detail) })}`);
      }
      for (const observation of Array.isArray(evidence.browser?.observations) ? evidence.browser.observations : []) {
        const item = object(observation), facts: RecordValue = {};
        if (typeof item.observationExcerpt === "string" && item.observationExcerpt.trim()) facts.text = browserText(item.observationExcerpt);
        if (typeof item.error === "string" && item.error.trim()) facts.error = browserText(item.error);
        if (typeof item.errorCount === "number" && Number.isFinite(item.errorCount)) facts.errorCount = item.errorCount;
        for (const key of ["errors", "failedRequests"]) {
          const values = (Array.isArray(item[key]) ? item[key] : []).filter((value: unknown) => typeof value === "string" && value.trim()).map(browserText).sort();
          if (values.length) facts[key] = values;
        }
        // Summary contains host timing; refs/message IDs are delivery metadata.
        // Older/excerpted evidence remains subject to the normal review gate.
        if (Object.keys(facts).length) add(`worker-browser:${hash(facts)}`);
      }
    } else if (["verify_task", "run_command"].includes(name)) {
      const key = checkOutcomeKey(name, args, result);
      if (key) add(key);
    } else if (state === "done" && (name === "set_task_contract" || name === "revise_checks")) {
      // A new contract version is progress; a save that changed nothing is not.
      if (result.saved === true) add(`contract:${Number.isSafeInteger(result.version) ? result.version : hash(stableResult(result.contract))}`);
    } else if (state === "done" && ["handoff_to_bot", "delegate_tasks", "schedule_task"].includes(name)) {
      add(`control:${name}:${hash(stableResult(result))}`);
    } else if (state === "done") {
      const evidence = name === "web_search" ? result.results : result;
      add(`evidence:${name}:${hash(stableResult(evidence))}`);
    }
    const restored = !fresh && state === "done" && this.restoredContext(name, result);
    if (name === "mcp_call" && state === "error") {
      const signature = hash(JSON.stringify([args.server, args.tool, args.arguments]));
      if (this.lastMcpFailure === signature && !this.correction) {
        this.correction = "mcp";
        return { ...this.recordProgress(name, args, false, false), warning: true };
      }
      this.lastMcpFailure = signature;
    }
    return this.recordProgress(name, args, fresh, restored);
  }

  private recordProgress(name: string, args: RecordValue, fresh: boolean, restored: boolean) {
    if (fresh) this.newEpisode();
    // A refused batch can change wording or alternate with an unchanged verification.
    // Count attempts against the current evidence, regardless of the rejected payload.
    const contract = name === "revise_checks" || name === "set_task_contract";
    if (!fresh && contract) this.unchangedContracts++;
    const neutral = !fresh && !contract && BOOKKEEPING_TOOLS.includes(name) && ++this.bookkeeping <= MAX_NEUTRAL_BOOKKEEPING;
    this.stalled = fresh ? 0 : restored || neutral ? this.stalled : this.stalled + 1;
    this.recent.push(`${name}${args.path ? ` ${String(args.path).slice(0, 120)}` : ""}: ${fresh ? "new evidence" : restored ? "restored evicted evidence" : neutral ? "bookkeeping" : "no new evidence"}`);
    this.recent = this.recent.slice(-RECENT_ACTIVITY);
    const repeatedContract = this.unchangedContracts >= CONTRACT_STALLS;
    const warning = !this.correction && (repeatedContract || this.stalled >= STALLS_BEFORE_CORRECTION);
    if (warning) this.correction = repeatedContract ? "contract" : "inspection";
    return { fresh, warning, stop: this.shouldStop(), stalled: this.stalled, ...(restored ? { restored: true } : {}) };
  }

  /** A complete action-capable response to the retained correction, not a UI
   * warning, rejected request or partial stream. Re-delivery cannot renew it. */
  correctionDelivered() { if (this.correction && this.correctedAt === null) this.correctedAt = this.stalled; }
  /** Commit only after the whole tool batch: a later edit/new result in the
   * same response can still resolve its preceding repeated inspections. */
  shouldStop() {
    const allowance = this.correction === "contract" ? CONTRACT_STALLS : STALLS_AFTER_CORRECTION;
    return this.correctedAt !== null && this.stalled - this.correctedAt >= allowance;
  }

  /** A message from the user during the run changes what counts as progress; earlier stalls no longer apply. */
  resetForUserMessage() { this.stalled = 0; this.newEpisode(); }
  /** A new progress episode: the correction and the bounded restoring of evicted context start again. */
  private newEpisode() {
    this.lastMcpFailure = "";
    this.bookkeeping = this.unchangedContracts = 0;
    this.correction = undefined;
    this.version++; this.correctedAt = null; this.recovered.clear(); this.recoveryImages = 0; this.recoveryBytes = 0;
  }
  /** Changes only for measured evidence/output or an explicit new user instruction. */
  revision() { return this.version; }

  correctionText() {
    if (this.correction === "mcp") return "Repeated MCP failure. Inspect actual state and current schema. Change approach. Never replay uncertain writes.";
    return this.correction === "contract" ? CONTRACT_CORRECTION : PROGRESS_CORRECTION;
  }
  instruction() { return this.correction ? `\n\n${this.correctionText()}\nRecent measured activity: ${JSON.stringify(this.recent)}` : ""; }
  reason() {
    return this.correction === "contract"
      ? "Stopped repeated attempts to revise checks without a saved change or new evidence. Report the remaining verification gaps."
      : INSPECTION_STALL_REASON;
  }
}
