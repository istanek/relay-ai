import { createHash } from "node:crypto";
import { posix } from "node:path";
import { RECALL_PAGE_BYTES } from "./observations";

type RecordValue = Record<string, any>;
const object = (value: unknown): RecordValue => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const pathKey = (value: unknown) => {
  const path = posix.normalize(String(value ?? ".").replaceAll("\\", "/"));
  return process.platform === "win32" ? path.toLowerCase() : path;
};
const stableResult = (value: unknown): unknown => Array.isArray(value) ? value.map(stableResult) : value && typeof value === "object"
  ? Object.fromEntries(Object.entries(value).filter(([key]) => !["ms", "checkedAt", "elapsedMs"].includes(key)).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stableResult(item)])) : value;

export const PROGRESS_CORRECTION = "The harness observed repeated inspection of already-seen evidence without a changed output or new check result. Stop repeating the same reads/searches. For research or email review, summarize the evidence already retrieved with source links and precise coverage, or fetch a genuinely missing message/body/page; a different query or observation handle is not new evidence. For a file repair, use the current bytes already returned: choose one concrete failed check, make one small targeted edit, and run that check. If required content was compacted, one relevant read/recall is valid; genuinely new pages and changed sources remain available. Do not change the acceptance criteria. If an exact prerequisite is missing, explain that blocker and the unfinished work instead of claiming completion.";

type EvidenceField = { key: string; entity: RecordValue; field: string; value: unknown };
type SourceRange = { key: string; from: number; to: number };
const MAX_CONTEXT_RECOVERIES = 4;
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
  private stalled = 0;
  private warned = false;
  private stopped = false;
  private recent: string[] = [];
  private archives = new Map<string, { pages: number[]; lines: { start: number; end: number; key: string }[] }>();
  private recalled = new Map<string, [number, number][]>();
  private recovered = new Map<string, [number, number][]>();
  private recoveryCalls = 0;
  private recoveryBytes = 0;
  private browserScope = "unrecorded";
  private browserUrl = "";

  /** Restoring genuinely evicted evidence is useful, but it is not new evidence.
   * One bounded pass over canonical source bytes survives compaction without
   * resetting the loop guard or granting another pass for a renamed archive. */
  private restoredContext(name: string, result: RecordValue): boolean {
    if (!["omitted", "packed"].includes(result.contextRecovery?.reason) || typeof result.contextRecovery?.sourceMessageId !== "string") return false;
    const ranges: SourceRange[] = [];
    let bytes = 0;
    if (name === "read_file" && typeof result.content === "string" && /^[a-f0-9]{64}$/i.test(result.sha256)) {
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
    if (!ranges.length || this.recoveryCalls >= MAX_CONTEXT_RECOVERIES || this.recoveryBytes + bytes > MAX_CONTEXT_RECOVERY_BYTES) return false;
    // Overlapping re-reads do not buy more allowance, even when their handle,
    // path spelling, requested range or compaction generation changes.
    if (ranges.some(range => (this.recovered.get(range.key) ?? []).some(([from, to]) => range.from < to && range.to > from))) return false;
    for (const range of ranges) this.recovered.set(range.key, [...(this.recovered.get(range.key) ?? []), [range.from, range.to]]);
    this.recoveryCalls++; this.recoveryBytes += bytes;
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

  observe(name: string, args: Record<string, unknown>, value: unknown, state: string) {
    const result = object(value);
    if (name === "browser" && state === "done") {
      if (typeof result.browserSession?.id === "string") this.browserScope = result.browserSession.id;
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
        this.lines.set(key, digest); fresh = true;
        if (this.lines.size > 50000) this.lines.delete(this.lines.keys().next().value!);
      }
    };
    const google = googleEvidence(name, result, args);
    if (state === "done" && google) {
      for (const field of google.fields) add(`google:${field.key}`);
      if (!google.fields.length) add(`google-empty:${google.scope}:${name}`);
    } else if (state === "done" && name === "read_file" && typeof result.content === "string") {
      const path = pathKey(result.path ?? args.path), start = Number(result.startLine) || 1;
      // A changed complete-file hash is new evidence even if the chosen range
      // stayed the same. Repeated ranges at the same hash are not new progress.
      if (typeof result.sha256 === "string") add(`file:${path}:${result.sha256}`);
      result.content.split(/\r?\n/).forEach((text: string, index: number) => line(path, start + index, text));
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
      const scope = `${this.browserScope}:${this.browserUrl}`;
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
    } else if (state === "done" && name === "obs_recall") {
      // Image recall carries pixels separately, not result.text. Stable image
      // content matters; attachment IDs, archive aliases and timestamps do not.
      if (typeof result.attachment_id === "string") {
        if (typeof result.sha256 === "string" && /^[a-f0-9]{64}$/i.test(result.sha256)) add(`image:${result.sha256.toLowerCase()}`);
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
      add(`history:${String(args.query ?? "").toLowerCase()}:${result.page}`);
    } else if (state === "done" && name === "session_search") {
      for (const match of Array.isArray(result.matches) ? result.matches : []) add(`session:${hash(match)}`);
    } else if (name === "update_plan") {
      add("initial-plan"); // Cosmetic plan rewrites cannot hide an inspection loop.
    } else if (state === "done" && (name === "view_shared_screen" || name === "read_chrome_tab")) {
      // A newer delivery time is not new evidence when the actual pixels did not change.
      add(`screen:${result.source}:${result.sha256}`);
    } else if (state === "done" && ["write_file", "edit_file", "generate_image", "view_image"].includes(name)) {
      add(`artifact:${pathKey(result.path ?? args.path)}:${result.sha256 ?? hash(stableResult(result))}`);
    } else if (["verify_task", "run_command"].includes(name)) {
      add(`check:${name}:${name === "run_command" ? String(args.command).trim() : ""}:${hash(stableResult(result))}`);
    } else if (state === "done" && ["handoff_to_bot", "set_task_contract", "delegate_tasks", "schedule_task"].includes(name)) {
      add(`control:${name}:${hash(stableResult(result))}`);
    } else if (state === "done") {
      const evidence = name === "web_search" ? result.results : result;
      add(`evidence:${name}:${hash(stableResult(evidence))}`);
    }
    const restored = !fresh && state === "done" && this.restoredContext(name, result);
    this.stalled = fresh ? 0 : restored ? this.stalled : this.stalled + 1;
    this.recent.push(`${name}${args.path ? ` ${String(args.path).slice(0, 120)}` : ""}: ${fresh ? "new evidence" : restored ? "restored evicted evidence" : "no new evidence"}`);
    this.recent = this.recent.slice(-5);
    const warning = !this.warned && this.stalled >= 4;
    if (warning) this.warned = true;
    if (this.warned && this.stalled >= 7) this.stopped = true;
    return { fresh, warning, stop: this.stopped, stalled: this.stalled, ...(restored ? { restored: true } : {}) };
  }

  /** A message from the user during the run changes what counts as progress; earlier stalls no longer apply. */
  resetForUserMessage() { this.stalled = 0; this.warned = false; }

  instruction() { return this.warned && this.stalled > 0 ? `\n\n${PROGRESS_CORRECTION}\nRecent measured activity: ${JSON.stringify(this.recent)}` : ""; }
  reason() { return "Stopped repeated inspections after a bounded correction because they produced no new evidence or changed result. Report the verified findings and their coverage; any unverified or unfinished work remains unfinished."; }
}
