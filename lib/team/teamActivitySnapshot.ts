import { db } from "../storage/db";
import { getBot } from "./bots";
import { botIdentity, type BotIdentity } from "./botTypes";
import type { TeamActivityNode, TeamActivityEdge, TeamActivitySnapshot, TeamActivityWork } from "./teamActivityTypes";
import type { RunStatus } from "../types";
import { attemptActivities, recordedTaskPhase, terminalRunLabel } from "../agent/attemptActivity";
import { resolveEndpoint } from "../models/provider";

type Row = { id: string; conversation_id: string; bot_snapshot: string; actor: string | null; bot_id: string;
  title: string; task: string | null; parent_id: string | null; coding: number; status: RunStatus; error: string;
  started: number; ended: number | null; cancel_requested: number | null; approval: number;
  phase: string | null; task_phase: string | null; step_label: string | null; last_signal: number | null; last_evidence: number | null;
  child_count: number; working_children: number; work: string | null; waiting_turn: number | null; model: string; endpoint: string };
const WORK: readonly string[] = ["read", "commands", "files"] satisfies TeamActivityWork[];
/**
 * A teammate that runs commands has the working folder to itself (delegation.ts workspaceTurns): it waits for every
 * earlier teammate of its batch that runs commands or writes files, and a teammate that writes files waits for an
 * earlier one that runs commands. Such a run has started nothing yet while the one it waits for is still running.
 * Teammates that write files do not wait for one another.
 */
const WAITING_TURN = `(w.work IN ('commands','files') AND r.status='running' AND a.phase IS NULL AND EXISTS(
  SELECT 1 FROM delegated_runs d2 JOIN delegated_work w2 ON w2.run_id=d2.run_id JOIN runs r2 ON r2.id=d2.run_id
  WHERE d2.parent_run_id=d.parent_run_id AND d2.rowid<d.rowid AND r2.status='running'
    AND (w2.work='commands' OR (w.work='commands' AND w2.work='files'))))`;
function identity(snapshot: string | null, fallback: string): BotIdentity {
  try { const bot = JSON.parse(snapshot || ""); if (bot && typeof bot.id === "string" && typeof bot.name === "string" && typeof bot.avatar === "string" && typeof bot.color === "string") return botIdentity(bot); } catch { /* Old runs can lack a snapshot. */ }
  try { return botIdentity(getBot(fallback)); } catch { return { id: fallback, name: "Former agent", avatar: "?", color: "#9999a5" }; }
}
/**
 * What a delegated run is called on its card. A coding worker implements; a teammate that writes its assigned files is
 * a specialist (the owner's word of 2026-12-15: beside "Writes files" the card said "Consultation"); every other one,
 * and a run delegated before its work was recorded, is consulted.
 */
const delegatedRole = (row: Row) => row.coding ? "Implementation" : row.work === "files" ? "Specialist" : "Consultation";
const WAITING_DETAIL = "A teammate that runs commands has the working folder to itself. "
  + "This one starts when the teammates it waits for have finished.";

/** Only the parent run can change owner, up to four times. The next speaker may not have sent a message yet. */
function ownership(row: Row, root: boolean): Pick<TeamActivityNode, "bot" | "handoffs" | "transferredFrom" | "transferredAt"> {
  const original = identity(row.bot_snapshot, row.bot_id);
  const bot = row.actor ? identity(row.actor, row.bot_id) : original;
  if (root) {
    const events = db().prepare(`WITH transfers AS (
      SELECT e.sequence,e.created,json_extract(e.payload,'$.fromBotId') AS sender,json_extract(e.payload,'$.toBotId') AS recipient
      FROM task_attempts a JOIN task_events e ON e.task_id=a.task_id AND e.run_id=a.run_id
      WHERE a.run_id=? AND e.type='task_owner_transferred' AND json_valid(e.payload)
      ORDER BY e.sequence DESC LIMIT 4
    ) SELECT t.*,(SELECT m.bot_snapshot FROM messages m WHERE m.run_id=?
      AND CASE WHEN json_valid(m.bot_snapshot) THEN json_extract(m.bot_snapshot,'$.id') END=t.recipient
      ORDER BY m.created DESC,m.rowid DESC LIMIT 1) AS snapshot
      FROM transfers t ORDER BY t.sequence`).all(row.id, row.id) as {
      sequence: number; created: number; sender: unknown; recipient: unknown; snapshot: string | null;
    }[];
    const actors = new Map([[original.id, original], [bot.id, bot]]);
    const handoffs = events.flatMap(({ sequence, created, sender, recipient, snapshot }) => {
      if (typeof sender !== "string" || !sender || typeof recipient !== "string" || !recipient || sender === recipient) return [];
      const from = actors.get(sender) ?? identity(null, sender);
      const to = actors.get(recipient) ?? identity(snapshot, recipient);
      actors.set(recipient, to);
      return [{ id: `handoff:${row.id}:${sequence}`, at: created, from, to }];
    });
    const last = handoffs.at(-1);
    if (last) return { bot: last.to, handoffs, transferredFrom: last.from, transferredAt: last.at };
  }
  // A legacy speaker change alone has no known transfer time.
  return original.id === bot.id ? { bot } : { bot, transferredFrom: original };
}

/** Read the current attempt and its actual descendants. No fabricated planned workers or inferred context edges. */
export function teamActivitySnapshot(runId: string, now = Date.now()): TeamActivitySnapshot | null {
  const store = db();
  const activity = attemptActivities([runId], now).get(runId);
  if (!activity) return null;
  const hasCoding = Boolean(store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='coding_workers'").get());
  const rows = store.prepare(`WITH RECURSIVE children(child,parent) AS (
    SELECT run_id,parent_run_id FROM task_attempts WHERE parent_run_id IS NOT NULL
    UNION SELECT run_id,parent_run_id FROM delegated_runs
  ), family(id) AS (
    SELECT ? UNION SELECT a.run_id FROM task_attempts a JOIN family f ON a.parent_run_id=f.id
    UNION SELECT d.run_id FROM delegated_runs d JOIN family f ON d.parent_run_id=f.id
  ) SELECT r.id,r.conversation_id,r.bot_snapshot,r.status,r.error,r.started,r.ended,r.cancel_requested,r.model,r.endpoint,c.title,c.bot_id,
    coalesce(t.parent_run_id,d.parent_run_id) AS parent_id,d.title AS task,
    ${hasCoding ? "EXISTS(SELECT 1 FROM coding_workers w WHERE w.run_id=r.id)" : "0"} AS coding,
    (SELECT m.bot_snapshot FROM messages m WHERE m.run_id=r.id AND m.bot_snapshot<>'' ORDER BY m.created DESC,m.rowid DESC LIMIT 1) AS actor,
    EXISTS(SELECT 1 FROM task_approvals p WHERE p.run_id=r.id AND p.state='pending' AND p.expires>?) AS approval,
    a.phase,a.task_phase,a.step_label,a.last_signal,a.last_evidence,w.work,${WAITING_TURN} AS waiting_turn,
    (SELECT count(*) FROM children child WHERE child.parent=r.id) child_count,
    (SELECT count(*) FROM children child JOIN runs cr ON cr.id=child.child WHERE child.parent=r.id AND cr.status='running') working_children
    FROM runs r JOIN family f ON f.id=r.id JOIN conversations c ON c.id=r.conversation_id
    LEFT JOIN task_attempts t ON t.run_id=r.id LEFT JOIN delegated_runs d ON d.run_id=r.id LEFT JOIN run_activity a ON a.run_id=r.id
    LEFT JOIN delegated_work w ON w.run_id=r.id
    ORDER BY (r.id=?) DESC,(r.status='running') DESC,approval DESC,r.started DESC,r.id DESC LIMIT 65`).all(runId, now, runId) as Row[];
  const family = rows.slice(0, 64), root = family[0], edges: TeamActivityEdge[] = [];
  // A connection's name as the user gave it; its ID when it is no longer configured.
  const labels = new Map<string, string>();
  const connection = (id: string) => {
    if (!labels.has(id)) { try { labels.set(id, resolveEndpoint(id).label); } catch { labels.set(id, id); } }
    return labels.get(id)!;
  };
  const nodes: TeamActivityNode[] = family.map(row => {
    const working = row.working_children > 0, waiting = Boolean(row.waiting_turn);
    const reviewing = recordedTaskPhase(row) === "review";
    const status = row.status !== "running" ? terminalRunLabel[row.status] : row.cancel_requested ? "Stop accepted · finishing cleanup" : row.approval ? "Waiting for your approval"
      : waiting ? "Waiting for its turn" : working ? "Coordinating" : reviewing ? "Reviewing results" : row.phase === "model_wait" ? "Waiting for model"
      : row.phase === "model_output" ? "Responding" : row.phase === "step" ? row.step_label || "Working" : row.phase === "finishing" ? "Finishing" : "Preparing";
    const owner = ownership(row, row.id === runId);
    return { id: row.id, runId: row.id, conversationId: row.conversation_id, ...owner,
      role: row.id === runId ? row.child_count ? "Orchestrator" : "Task owner" : delegatedRole(row),
      task: (row.task || row.title).slice(0, 180), status, ...(row.error ? { error: row.error.slice(0, 1000) } : {}),
      state: row.status === "running" ? row.cancel_requested ? "stopped" : row.approval ? "attention" : "working" : row.status === "completed" ? "completed" : row.status === "stopped" ? "stopped" : "attention",
      detail: row.status === "needs_review" ? "This run ended with unresolved checks or findings. Open Run details in the chat to see what needs attention."
        : row.status !== "running" ? "See the chat for the recorded result and verification." : row.cancel_requested ? "Stop was accepted. No further agent work will start; local resources are being released." : row.approval ? "Review the pending action in the chat."
        : waiting ? WAITING_DETAIL : working ? "Coordinating the assigned work and collecting results." : reviewing ? row.step_label || "Reviewing the returned results and task checks."
        : row.step_label || (row.phase === "model_wait" ? "The model is processing the request." : "Working on this task."),
      ...(owner.transferredFrom && { detail: `Task transferred from ${owner.transferredFrom.name}. ${status}.` }),
      started: row.started, ended: row.ended, lastSignal: row.last_signal, lastEvidence: row.last_evidence,
      ...(row.model ? { model: row.model } : {}), ...(row.endpoint ? { connection: connection(row.endpoint) } : {}),
      ...(row.id === runId ? {} : row.coding ? { work: "code" as const } : WORK.includes(row.work ?? "") ? { work: row.work as TeamActivityWork } : {}) };
  });
  for (const row of family) if (row.parent_id && nodes.some(node => node.id === row.parent_id)) {
    edges.push({ id: `assigned:${row.id}`, from: row.parent_id, to: row.id, kind: "assignment", label: "Assigned task",
      signals: [{ id: row.id, at: row.started }] });
  }
  const ids = family.map(row => row.id);
  const sources = store.prepare(`SELECT e.*,m.conversation_id AS message_conversation,m.bot_snapshot AS message_bot,
    r.conversation_id AS run_conversation,r.bot_snapshot AS run_bot,c.bot_id,c.title
    FROM run_context_events e LEFT JOIN messages m ON m.id=e.source_message_id LEFT JOIN runs r ON r.id=e.source_run_id
    JOIN conversations c ON c.id=coalesce(m.conversation_id,r.conversation_id)
    WHERE e.run_id IN (${ids.map(() => "?").join(",")}) ORDER BY e.created DESC,e.delivery_id,e.source_key LIMIT 65`).all(...ids) as {
      run_id: string; delivery_id: string; created: number; source_run_id: string | null; source_message_id: string | null; kind: string;
      message_conversation: string | null; run_conversation: string | null; message_bot: string | null; run_bot: string | null; bot_id: string; title: string;
    }[];
  for (const source of sources.slice(0, 64)) {
    const bot = identity(source.message_bot || source.run_bot, source.bot_id);
    const conversationId = source.message_conversation || source.run_conversation!;
    const id = source.source_run_id && ids.includes(source.source_run_id) ? source.source_run_id : `source:${conversationId}:${bot.id}`;
    // A teammate's entry on the team board (lib/agent/runContextEvents.ts): retrieved context whose source is a run, not a message.
    const board = source.kind === "retrieved" && !source.source_message_id;
    if (!nodes.some(node => node.id === id)) nodes.push({ id, runId: source.source_run_id, conversationId, bot, task: source.title.slice(0, 180),
      state: "source", started: null, ended: null, lastSignal: null, lastEvidence: null, ...(board ? { role: "Earlier in this task", status: "Notes read",
        detail: "This teammate's notes, sources or answer were shown on the team board. This does not start it again or confirm that the reader used them." }
        : { role: conversationId === root.conversation_id ? "Earlier in this chat" : "From another chat", status: "Context retrieved",
          detail: "An excerpt from this chat was delivered by session search. This does not start the source agent or confirm that the recipient used it." }) });
    if (id === source.run_id) continue;
    const key = `${id}:${source.run_id}:${board ? "board" : source.kind}`;
    const existing = edges.find(edge => edge.id === key);
    const signal = { id: source.delivery_id, at: source.created };
    // One session search can deliver several excerpts from the same source in a single message.
    if (!existing) edges.push({ id: key, from: id, to: source.run_id, kind: "context", signals: [signal],
      label: board ? "Notes read" : source.kind === "result" ? "Result delivered" : "Context retrieved" });
    else if (!existing.signals?.some(item => item.id === signal.id)) existing.signals?.push(signal);
  }
  for (const edge of edges) edge.signals?.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  return { runId, title: root.title, running: activity.running, checkedAt: now, started: root.started, ended: activity.running ? null : root.ended,
    phase: activity.phase, phaseStatus: activity.phaseStatus, activity, nodes, edges, limited: activity.totalRuns > 64 || sources.length > 64 };
}
