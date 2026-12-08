import { db, getRun } from "./db";
import { splitHandle } from "../prompt/observations";
import { snapshotSecretMasker } from "../security/secretValues";
import { receiptReviewSummary } from "../review/reviewPresentation";
import { jevUsageForRun } from "../review/jevUsage";
import { runWithCurrentOperations } from "./runOperationView";

/** A user-requested diagnostic download, not a prompt, backup or replay format. */
export const RUN_EXPORT_LIMITS = { workers: 16, messagesPerRun: 1000, memoryBotsPerRun: 64,
  rawFieldBytes: 512 * 1024, fieldCharacters: 32000, payloadBytes: 4 * 1024 * 1024 } as const;
type Run = NonNullable<ReturnType<typeof getRun>>;
type Omission = { path: string; reason: string; original?: number; included?: number };
type StoredMessage = { id: string; role: string; created: number; state: string; name: string; detail: string;
  tool_call_id: string; content: string; tool_calls: string; content_bytes: number; calls_bytes: number; bot_id: string | null; bot_name: string | null };

const parse = (text: string | null | undefined): unknown => { try { return JSON.parse(text || "null"); } catch { return null; } };
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const credentialFile = (value: unknown) => typeof value === "string"
  && /(?:^|[\\/])(?:\.env[^\\/]*|config\.env|config\.secrets[^\\/]*|credentials[^\\/]*|[^\\/]+\.(?:pem|key|p12))$/i.test(value);
const bot = (snapshot?: string) => {
  const value = record(parse(snapshot));
  return { id: typeof value.id === "string" ? value.id : null, name: typeof value.name === "string" ? value.name : null };
};

/** Mask before excerpting: truncating a key first would leave a partial credential in the download. */
class ExportBudget {
  private readonly mask = snapshotSecretMasker();
  remaining = 3 * 1024 * 1024;
  omissions: Omission[] = [];
  omissionCount = 0;
  note(path: string, reason: string, original?: number, included?: number) {
    this.omissionCount++;
    if (this.omissions.length < 100) this.omissions.push({ path, reason, ...(original === undefined ? {} : { original }), ...(included === undefined ? {} : { included }) });
  }
  clean(value: unknown, path: string, depth = 0, nodes = { left: 10000 }): unknown {
    if (--nodes.left < 0 || depth > 16) { this.note(path, "structure limit"); return "[omitted: structure limit]"; }
    if (typeof value === "string") {
      const masked = this.mask(value).replace(/data:[\w.+/-]+(?:;[\w=.+-]+)*;base64,[A-Za-z0-9+/=\s]+/g, "[media data omitted]");
      if (masked.length > RUN_EXPORT_LIMITS.fieldCharacters) {
        this.note(path, "text excerpt", masked.length, RUN_EXPORT_LIMITS.fieldCharacters);
        return masked.slice(0, RUN_EXPORT_LIMITS.fieldCharacters) + "\n[truncated in diagnostic export]";
      }
      return masked;
    }
    if (Array.isArray(value)) {
      if (value.length > 1000) this.note(path, "array limit", value.length, 1000);
      return value.slice(0, 1000).map((item, index) => this.clean(item, `${path}[${index}]`, depth + 1, nodes));
    }
    if (value && typeof value === "object") {
      const entries = Object.entries(value);
      if (entries.length > 256) this.note(path, "object field limit", entries.length, 256);
      const object = value as Record<string, unknown>, media = ["image", "audio"].includes(String(object.type));
      const privateFile = [object.path, object.file, object.target].some(credentialFile);
      return Object.fromEntries(entries.slice(0, 256).map(([key, item]) => [key,
        /^(?:authorization|cookie|password|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)$/i.test(key)
          ? "[redacted]" : /^(?:reasoning|reasoning_content|avatarImage|imageData|image_base64|base64|screenshotData)$/i.test(key) || (media && key === "data")
            || (privateFile && /^(?:content|contents|text|data|old|new|patch|replacement)$/i.test(key)) ? "[omitted]"
            : this.clean(item, `${path}.${key}`, depth + 1, nodes)]));
    }
    return value;
  }
  take(value: unknown, path: string): unknown {
    const cleaned = this.clean(value, path), bytes = Buffer.byteLength(JSON.stringify(cleaned) ?? "null");
    if (bytes > this.remaining) { this.note(path, "export byte limit", bytes, 0); return { omitted: true, reason: "export byte limit" }; }
    this.remaining -= bytes;
    return cleaned;
  }
}

function runInfo(run: Run) {
  return { id: run.id, conversationId: run.conversation_id, started: run.started, ended: run.ended,
    status: run.status, error: run.error, endpoint: run.endpoint, model: run.model, bot: bot(run.bot_snapshot) };
}

/** Read only named fields, never reasoning, avatars, attachments, settings or account credentials. */
function messageSelect() {
  const cap = RUN_EXPORT_LIMITS.rawFieldBytes;
  return `SELECT id,role,created,state,name,detail,tool_call_id,
    CASE WHEN length(CAST(content AS BLOB))<=${cap} THEN content ELSE '' END AS content,
    CASE WHEN length(CAST(tool_calls AS BLOB))<=${cap} THEN tool_calls ELSE '' END AS tool_calls,
    length(CAST(content AS BLOB)) AS content_bytes,length(CAST(tool_calls AS BLOB)) AS calls_bytes,
    CASE WHEN json_valid(bot_snapshot) THEN json_extract(bot_snapshot,'$.id') END AS bot_id,
    CASE WHEN json_valid(bot_snapshot) THEN json_extract(bot_snapshot,'$.name') END AS bot_name FROM messages`;
}

function messageRecord(row: StoredMessage, run: Run, budget: ExportBudget) {
  const path = `${run.id}.messages.${row.id}`, split = splitHandle(row.content);
  let text = split.content, observation: Record<string, unknown> | undefined;
  if (row.content_bytes > RUN_EXPORT_LIMITS.rawFieldBytes) {
    budget.note(`${path}.content`, "stored field too large", row.content_bytes, 0);
    text = "[omitted: stored field too large]";
  }
  if (split.handle) {
    // A handle in imported/malformed text must never pull another chat's contents into this export.
    const original = db().prepare(`SELECT bytes,CASE WHEN length(CAST(content AS BLOB))<=? THEN content ELSE NULL END AS content
      FROM observations WHERE handle=? AND conversation_id=?`).get(RUN_EXPORT_LIMITS.rawFieldBytes, split.handle, run.conversation_id) as { bytes: number; content: string | null } | undefined;
    observation = { handle: split.handle, originalBytes: original?.bytes ?? null, resolved: typeof original?.content === "string" };
    if (typeof original?.content === "string") text = original.content;
    else budget.note(`${path}.observation`, original ? "observation too large; stored text retained" : "observation unavailable in this conversation");
  }
  if (row.calls_bytes > RUN_EXPORT_LIMITS.rawFieldBytes) budget.note(`${path}.toolCalls`, "stored arguments too large", row.calls_bytes, 0);
  const storedCalls = parse(row.tool_calls), calls = Array.isArray(storedCalls) ? storedCalls.slice(0, 64).map(call => {
    const item = record(call), fn = record(item.function), args = typeof fn.arguments === "string" ? fn.arguments : "";
    return { id: item.id, name: fn.name, arguments: parse(args) ?? args };
  }) : [];
  if (Array.isArray(storedCalls) && storedCalls.length > 64) budget.note(`${path}.toolCalls`, "tool call limit", storedCalls.length, 64);
  return budget.take({ id: row.id, runId: run.id, conversationId: run.conversation_id, created: row.created, role: row.role,
    bot: row.bot_id ? { id: row.bot_id, name: row.bot_name } : bot(run.bot_snapshot), state: row.state, detail: row.detail,
    ...(row.role === "tool" ? { name: row.name, toolCallId: row.tool_call_id, result: withoutThought(row.name, parse(text) ?? text) } : { content: text }),
    ...(calls.length ? { toolCalls: calls } : {}), ...(observation ? { observation } : {}) }, path);
}

function runDetail(run: Run, budget: ExportBudget) {
  const total = (db().prepare("SELECT count(*) AS n FROM messages WHERE run_id=?").get(run.id) as { n: number }).n;
  const last = db().prepare(`${messageSelect()} WHERE run_id=? AND role='assistant' AND content<>''
    AND state NOT IN ('rejected','withdrawn') AND (tool_calls='' OR tool_calls='[]') ORDER BY created DESC,rowid DESC LIMIT 1`).get(run.id) as StoredMessage | undefined;
  const finalAnswer = last ? messageRecord(last, run, budget) : null;
  const memoryRows = db().prepare(`SELECT bot_id,recall,learning,writes FROM agent_memory_activity WHERE run_id=? ORDER BY bot_id LIMIT ?`)
    .all(run.id, RUN_EXPORT_LIMITS.memoryBotsPerRun + 1) as { bot_id: string; recall: string; learning: string; writes: string }[];
  if (memoryRows.length > RUN_EXPORT_LIMITS.memoryBotsPerRun) budget.note(`${run.id}.memory`, "bot limit");
  const memory = memoryRows.slice(0, RUN_EXPORT_LIMITS.memoryBotsPerRun).map(row => budget.take({ runId: run.id, botId: row.bot_id,
    recall: parse(row.recall), learning: parse(row.learning), writes: parse(row.writes) }, `${run.id}.memory.${row.bot_id}`));
  const rows = db().prepare(`${messageSelect()} WHERE run_id=? ORDER BY created,rowid LIMIT ?`).all(run.id, RUN_EXPORT_LIMITS.messagesPerRun) as StoredMessage[];
  if (total > rows.length) budget.note(`${run.id}.messages`, "message limit", total, rows.length);
  const messages: unknown[] = [];
  for (const row of rows) {
    if (budget.remaining < 1024) break;
    messages.push(messageRecord(row, run, budget));
  }
  if (messages.length < rows.length) budget.note(`${run.id}.messages`, "export byte limit", rows.length, messages.length);
  return { finalAnswer, memory, timeline: { total, included: messages.length, messages } };
}

/** The recover_output field in which builds of 2026-12-06 recorded a thought cut at the thinking limit; botToolText in
 * lib/team/botImage.ts names the same field, and tests/reasoning-limit.test.mjs holds the two together. */
const THOUGHT_FIELD = "thinkingSoFar";
/** No run records a cut thought in its recovery any more (THINKING_LIMIT_HINT in lib/agent/outputBudget.ts), but a
 * run of those builds has one. That is internal reasoning, which an export leaves out: its length stays, its text does not. */
function withoutThought(name: string, result: unknown): unknown {
  const thought = name === "recover_output" ? record(result)[THOUGHT_FIELD] : undefined;
  if (typeof thought !== "string") return result;
  const { [THOUGHT_FIELD]: _text, ...rest } = record(result);
  return { ...rest, [`${THOUGHT_FIELD}Chars`]: thought.length };
}

/** Saved receipts stay saved; diagnostics add the original evidence, rather than rerunning verification or learning. */
export function buildRunExport(run: Run) {
  const budget = new ExportBudget(), parsed = parse(runWithCurrentOperations(run).receipt), saved = record(parsed);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) budget.note("receipt", "saved receipt unavailable or invalid");
  const review = receiptReviewSummary(saved as Parameters<typeof receiptReviewSummary>[0]);
  const main = budget.take({ ...runInfo(run), ...(review ? { review: { label: review.label, detail: review.detail } } : {}) }, "run");
  const receipt = budget.take({ ...saved, jevUsage: jevUsageForRun(run.id), ...(run.error ? { error: run.error } : {}) }, "receipt");
  // Direct children of this attempt only: Continue must not export unrelated earlier worker attempts.
  const hasWorkers = db().prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='coding_workers'").get();
  const workers = hasWorkers ? db().prepare(`SELECT r.* FROM coding_workers w JOIN runs r ON r.id=w.run_id
    WHERE w.parent_run_id=? ORDER BY w.ordinal LIMIT ?`).all(run.id, RUN_EXPORT_LIMITS.workers + 1) as Run[] : [];
  if (workers.length > RUN_EXPORT_LIMITS.workers) budget.note("workers", "worker limit");
  const selected = workers.slice(0, RUN_EXPORT_LIMITS.workers).map(worker => ({ worker, info: budget.take(runInfo(worker), `${worker.id}.run`) }));
  const diagnostics = runDetail(run, budget);
  const workerRecords = selected.map(({ worker, info }) => ({ run: info,
    receipt: budget.take(parse(worker.receipt), `${worker.id}.receipt`), ...runDetail(worker, budget) }));
  return { run: main, receipt, diagnostics: { ...diagnostics, workers: workerRecords },
    export: { version: 2, generatedAt: new Date().toISOString(), limits: RUN_EXPORT_LIMITS,
      scope: "This run and its direct coding workers; saved evidence, not a replay or independent verification.",
      privacy: "May contain conversation, workspace and connected-account content. Known credentials are masked. Review before sharing.",
      excluded: ["Internal reasoning", "Images and attachment bytes", "Bot avatars and instructions", "App configuration and account credentials", "Unrelated chats and earlier attempts"],
      memory: "Recorded snapshots at export time; background learning may still be pending. No learning is run by this export.",
      finalAnswer: "Last non-rejected assistant text without tool calls; may be partial when the run did not complete.",
      truncated: budget.omissionCount > 0, omissionCount: budget.omissionCount, omissions: budget.omissions,
      omittedOmissionDetails: Math.max(0, budget.omissionCount - budget.omissions.length) } };
}
