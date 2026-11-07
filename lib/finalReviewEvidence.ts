import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { extname } from "node:path";
import { db, getAgentState, getRun, type MessageRow } from "./db";
import { artifactManifest } from "./artifactVerification";
import { splitHandle } from "./observations";
import { taskContext } from "./taskCoordinator";
import { readWorkspaceFile, resolveInside } from "./workspace";
import { executionPolicy } from "./workerPolicy";
import { sourceReadPosition } from "./sourceReadCoverage";
import type { TaskContract } from "./types";

type SourceGap = { path: string; sha256: string | null; readLines?: number; totalLines?: number;
  next: { tool: "read_file" | "view_image"; args: { path: string; start_line?: number; start_column?: number; max_lines?: number } } };
type Review = { botId: string; paths: string[]; status: "current" | "missing" | "stale" | "incomplete"; runId?: string; reason: string; sourceGaps?: SourceGap[] };
type Row = MessageRow & { ordering: number };
type Call = { name: string; args: Record<string, unknown>; row: Row; bookkeepingPair: boolean };
type Boundary = { at: number; ordering: number };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const object = (text: string): Record<string, unknown> => {
  try { const value = JSON.parse(text); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
  catch { return {}; }
};
const canonical = (path: string) => { const value = realpathSync(path); return process.platform === "win32" ? value.toLowerCase() : value; };
const after = (row: Row, boundary: Boundary) => row.created > boundary.at || row.created === boundary.at && row.ordering > boundary.ordering;
const hasTable = (name: string) => Boolean(db().prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
function calls(rows: Row[]) {
  const result = new Map<string, Call | null>();
  for (const row of rows) if (row.role === "assistant") {
    let values; try { values = JSON.parse(row.tool_calls || "[]"); } catch { continue; }
    if (!Array.isArray(values)) continue;
    for (const value of values) if (typeof value?.id === "string" && typeof value.function?.name === "string") {
      result.set(value.id, result.has(value.id) ? null : { name: value.function.name, args: object(value.function.arguments), row,
        bookkeepingPair: values.length === 1 && value.type === "function" && value.function.arguments === "{}" && !row.content && !row.reasoning });
    }
  }
  return result;
}
const noCalls = (row: Row) => { try { const value = JSON.parse(row.tool_calls || "[]"); return Array.isArray(value) && !value.length; } catch { return false; } };

/** The loop rewrites every provider call ID to <assistant-row-id>_<index>.
 * These four internal writers instead link a separate empty pair to a prior
 * response (or the run's learning record). Names alone are not provenance.
 * This excludes transcript bookkeeping only; operation receipts remain checked. */
function internalBookkeeping(row: Row, call: Call | null | undefined, rows: Map<string, Row>): boolean {
  if (!call?.bookkeepingPair || call.name !== row.name || call.row.ordering >= row.ordering) return false;
  if (row.name === "learn_run") {
    const botId = object(call.row.bot_snapshot).id;
    return typeof botId === "string" && object(row.bot_snapshot).id === botId && row.tool_call_id === `learn_${row.run_id}_${botId}` &&
      row.state === "done" && hasTable("agent_memory_activity") && Boolean(db().prepare("SELECT 1 FROM agent_memory_activity WHERE run_id=? AND bot_id=?").get(row.run_id, botId));
  }
  const prefix = row.name === "review_answer" ? "jev_" : row.name === "recover_output" ? "recover_" : row.name === "recover_stream" ? "stream_recovery_" : "";
  if (!prefix || !row.tool_call_id.startsWith(prefix)) return false;
  const original = rows.get(row.tool_call_id.slice(prefix.length));
  if (!original || original.role !== "assistant" || original.ordering >= call.row.ordering) return false;
  if (row.name === "review_answer") return Boolean(original.content.trim()) && noCalls(original) && ["done", "unverified", "warning"].includes(row.state);
  const value = object(splitHandle(row.content).content);
  return row.state === "done" && (row.name === "recover_output" ? value.noActionExecuted === true
    : original.state === "rejected" && value.interrupted === true && value.incompleteCallsExecuted === false);
}

/** Evidence of the explicitly requested review, not a semantic approval of its
 * findings. Derive it from the existing task, child, message and operation rows;
 * no title/name/prose parsing, cached verdict or separate review lifecycle.
 * A candidate checks only this still-running designated consultant's own saved
 * final response. The owner's default mode still requires durable completion. */
export function finalReviewEvidence(runId: string, options?: { candidateMessageId: string }): { complete: boolean; fingerprint: string; reviews: Review[] } {
  const parent = getRun(runId), task = taskContext(runId);
  if (!parent) return { complete: true, fingerprint: hash([]), reviews: [] };
  const family = task ? db().prepare(`SELECT r.* FROM runs r JOIN task_attempts a ON a.run_id=r.id WHERE a.task_id=?`)
    .all(task.taskId) as NonNullable<ReturnType<typeof getRun>>[] : [parent];
  let contract: TaskContract | null = null;
  if (task?.contractVersion) {
    const row = db().prepare("SELECT payload FROM task_contracts WHERE task_id=? AND version=?").get(task.taskId, task.contractVersion) as { payload: string } | undefined;
    if (row) contract = JSON.parse(row.payload) as TaskContract;
  } else {
    const saved = getAgentState(parent.conversation_id).contract;
    if (saved && family.some(run => run.id === saved.runId)) contract = saved;
  }
  const obligations = (contract?.finalReviews ?? []).filter(obligation => !options || obligation.botId === object(parent.bot_snapshot ?? "").id);
  if (!obligations.length) return { complete: true, fingerprint: hash([]), reviews: [] };
  let workspace: string;
  try { workspace = canonical(parent.workspace); }
  catch {
    return { complete: false, fingerprint: hash({ obligations, workspaceUnavailable: true }),
      reviews: obligations.map(obligation => ({ ...obligation, status: "incomplete", reason: "The task workspace is no longer available to verify the required review." })) };
  }
  const sameWorkspace = family.filter(run => { try { return canonical(run.workspace) === workspace; } catch { return false; } });
  const ids = new Set(sameWorkspace.map(run => run.id));
  const rowsByRun = new Map(sameWorkspace.map(run => [run.id, db().prepare("SELECT rowid AS ordering,* FROM messages WHERE run_id=? AND conversation_id=? ORDER BY created,rowid")
    .all(run.id, run.conversation_id) as Row[]]));
  let boundary: Boundary = { at: 0, ordering: 0 };
  // A corrected self-authored test requires review of the new criteria, even
  // when the delivered file bytes did not change. Use the existing task ledger.
  if (task) {
    const correction = db().prepare("SELECT max(created) AS at FROM task_events WHERE task_id=? AND type='contract_check_corrected'").get(task.taskId) as { at: number | null };
    if (correction.at) boundary = { at: correction.at, ordering: Number.MAX_SAFE_INTEGER };
  }
  const advance = (next: Boundary) => { if (next.at > boundary.at || next.at === boundary.at && next.ordering > boundary.ordering) boundary = next; };
  for (const rows of rowsByRun.values()) {
    const matched = calls(rows);
    for (const row of rows) {
      if (row.role !== "tool" || !["write_file", "edit_file", "generate_image", "run_command"].includes(row.name) || matched.get(row.tool_call_id)?.name !== row.name) continue;
      const result = object(splitHandle(row.content).content);
      if (row.name === "run_command" ? ["done", "error"].includes(row.state) && typeof result.exitCode === "number"
        : row.state === "done" && !result.error && typeof result.path === "string" && typeof result.sha256 === "string") {
        advance({ at: row.created, ordering: row.ordering });
      }
    }
  }
  // Background commands settle later than their initial result. Harness-owned
  // verify_task commands deliberately do not establish a new review boundary.
  if (hasTable("tool_operations")) for (const id of ids) {
    // Older completed operations may predate effect metadata. Reading them must
    // not require migrating a table or inventing a new persisted review state.
    const operations = db().prepare(`SELECT * FROM tool_operations WHERE run_id=? AND tool IN ('write_file','edit_file','generate_image','run_command') AND ended IS NOT NULL`)
      .all(id) as { ended: number; tool: string; state: string; local_settled?: number; local_write_started?: number; dispatch_state?: string }[];
    for (const operation of operations) if ((operation.local_settled || operation.state === "completed") &&
      (operation.local_write_started || operation.dispatch_state === "succeeded" || operation.tool === "run_command" && operation.state === "completed")) {
      advance({ at: operation.ended, ordering: 0 });
    }
  }
  const delegated = new Set((db().prepare("SELECT run_id,parent_run_id FROM delegated_runs").all() as { run_id: string; parent_run_id: string }[])
    .filter(row => ids.has(row.run_id) && ids.has(row.parent_run_id)).map(row => row.run_id));
  const coding = hasTable("coding_workers") ? new Set((db().prepare("SELECT run_id FROM coding_workers").all() as { run_id: string }[]).map(row => row.run_id)) : new Set<string>();
  const candidates = sameWorkspace.filter(run => delegated.has(run.id) && !coding.has(run.id)).sort((a, b) => b.started - a.started);
  const fingerprints: unknown[] = [];
  const reviews = obligations.map((obligation): Review => {
    const base = { botId: obligation.botId, paths: obligation.paths };
    let files;
    try { files = artifactManifest(obligation.paths, parent.workspace).map(file => ({ ...file, identity: canonical(resolveInside(file.path, parent.workspace)) })); }
    catch (error) {
      fingerprints.push({ ...base, unreadable: true });
      return { ...base, status: "incomplete", reason: `A declared review file is missing, unreadable or outside this workspace: ${error instanceof Error ? error.message : String(error)}` };
    }
    const eligible = candidates.filter(run => object(run.bot_snapshot ?? "").id === obligation.botId && (!options || run.id === runId));
    let result: Review = { ...base, status: "missing", reason: "No recorded consultation by the required reviewer exists in this task." };
    for (const run of eligible) {
      const rows = rowsByRun.get(run.id)!, matched = calls(rows), byId = new Map(rows.map(row => [row.id, row]));
      const allowed = executionPolicy("consultation").tools;
      const writes = rows.some(row => row.role === "tool" && !allowed?.has(row.name) && !internalBookkeeping(row, matched.get(row.tool_call_id), byId)) || hasTable("tool_operations") &&
        (db().prepare("SELECT tool FROM tool_operations WHERE run_id=?").all(run.id) as { tool: string }[]).some(operation => !allowed?.has(operation.tool));
      const candidate = options ? byId.get(options.candidateMessageId) : undefined;
      const pending = candidate && run.status === "running" && !run.cancel_requested && candidate.role === "assistant"
        && candidate.state === "done" && candidate.content.trim() && noCalls(candidate);
      if ((options ? !pending : run.status !== "completed" || !run.ended) || writes) {
        if (result.status === "missing") result = { ...base, status: "incomplete", runId: run.id,
          reason: writes ? "This recorded run performed tools outside the read-only consultation policy." : "The required reviewer has not returned completed findings." };
        continue;
      }
      const inspected = new Set<string>();
      const sourceGaps: SourceGap[] = [];
      const withinResponse = (row: Row) => options ? !after(row, { at: candidate!.created, ordering: candidate!.ordering }) : row.created <= run.ended!;
      let latestRead: Boundary = boundary;
      for (const file of files) {
        const image = [".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(extname(file.path).toLowerCase());
        let currentText = "";
        if (!image) { try { currentText = readWorkspaceFile(file.path, parent.workspace).content; } catch { continue; } }
        const source: Record<string, unknown>[] = [];
        for (const row of rows) {
          const call = matched.get(row.tool_call_id);
          if (row.role !== "tool" || row.state !== "done" || row.name !== (image ? "view_image" : "read_file") || call?.name !== row.name || !after(row, boundary) || !withinResponse(row)) continue;
          const value = object(splitHandle(row.content).content);
          if (value.error || value.sha256 !== file.sha256 || typeof value.path !== "string" || typeof call.args.path !== "string") continue;
          try {
            if (canonical(resolveInside(value.path, parent.workspace)) !== file.identity || canonical(resolveInside(call.args.path, parent.workspace)) !== file.identity) continue;
          } catch { continue; }
          if (image) {
            if (!db().prepare("SELECT 1 FROM attachments WHERE message_id=? AND kind='image' AND mime='image/webp' AND data LIKE 'data:image/webp;base64,%' AND length(data)>32 LIMIT 1").get(row.id)) continue;
            inspected.add(file.identity);
          } else {
            source.push(value);
          }
          if (after(row, latestRead)) latestRead = { at: row.created, ordering: row.ordering };
        }
        if (!image) {
          const coverage = sourceReadPosition(source, currentText);
          if (coverage.complete) inspected.add(file.identity);
          else if (options) sourceGaps.push({ path: file.path, sha256: file.sha256, readLines: coverage.readLines, totalLines: coverage.totalLines,
            next: { tool: "read_file", args: { path: file.path, ...coverage.next } } });
        } else if (options && !inspected.has(file.identity)) {
          sourceGaps.push({ path: file.path, sha256: file.sha256, next: { tool: "view_image", args: { path: file.path } } });
        }
      }
      const findings = rows.some(row => (!options || row.id === candidate!.id) && row.role === "assistant" && row.state === "done" && row.content.trim() && noCalls(row) && after(row, latestRead) && withinResponse(row));
      if (inspected.size === files.length && findings) {
        result = { ...base, status: "current", runId: run.id, reason: "The required reviewer inspected these current file versions and returned findings. This records review evidence, not approval of every finding." };
        break;
      }
      if (result.status === "missing" || result.status === "incomplete") result = { ...base, status: (options ? candidate!.created : run.ended!) < boundary.at ? "stale" : "incomplete", runId: run.id,
        reason: inspected.size < files.length ? "The review does not include all current file contents after the latest task mutation or command." : "Current files were inspected, but no subsequent final findings were recorded.",
        ...(options ? { sourceGaps } : {}) };
    }
    // Repeating a failed consultation cannot manufacture a fresh completion
    // opportunity. Only required inputs, mutation boundaries or evidence state do.
    fingerprints.push({ ...base, files: files.map(({ path, sha256 }) => ({ path, sha256 })), boundary, status: result.status,
      ...(options ? { sourceGaps: result.sourceGaps } : {}) });
    return result;
  });
  return { complete: reviews.every(review => review.status === "current"), fingerprint: hash(fingerprints), reviews };
}
