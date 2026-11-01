import { db } from "./db";
import { agentCommunicationView } from "./agentCommunicationView";
import { getBot } from "./bots";
import { botIdentity, type BotIdentity } from "./botTypes";
import type { TeamActivityNode, TeamActivityEdge, TeamActivitySnapshot } from "./teamActivityTypes";
import type { RunStatus } from "./types";

type Row = { id: string; conversation_id: string; bot_snapshot: string; actor: string | null; bot_id: string;
  title: string; task: string | null; parent_id: string | null; coding: number; status: RunStatus;
  started: number; ended: number | null; cancel_requested: number | null; approval: number;
  phase: string | null; step_label: string | null; last_signal: number | null; last_evidence: number | null };
function identity(snapshot: string | null, fallback: string): BotIdentity {
  try { const bot = JSON.parse(snapshot || ""); if (bot && typeof bot.id === "string" && typeof bot.name === "string" && typeof bot.avatar === "string" && typeof bot.color === "string") return botIdentity(bot); } catch { /* Old runs can lack a snapshot. */ }
  try { return botIdentity(getBot(fallback)); } catch { return { id: fallback, name: "Former agent", avatar: "?", color: "#9999a5" }; }
}
const terminal: Record<Exclude<RunStatus, "running">, string> = {
  completed: "Run completed", stopped: "Stopped", failed: "Run failed", interrupted: "Interrupted", budget_exhausted: "Limit reached", needs_review: "Review needed",
};

/** Read the current attempt and its actual descendants. No fabricated planned workers or inferred context edges. */
export function teamActivitySnapshot(runId: string, now = Date.now()): TeamActivitySnapshot | null {
  const store = db();
  if (!store.prepare("SELECT 1 FROM runs WHERE id=?").get(runId)) return null;
  const hasCoding = Boolean(store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='coding_workers'").get());
  const rows = store.prepare(`WITH RECURSIVE family(id) AS (
    SELECT ? UNION SELECT a.run_id FROM task_attempts a JOIN family f ON a.parent_run_id=f.id
    UNION SELECT d.run_id FROM delegated_runs d JOIN family f ON d.parent_run_id=f.id
  ) SELECT r.id,r.conversation_id,r.bot_snapshot,r.status,r.started,r.ended,r.cancel_requested,c.title,c.bot_id,
    coalesce(t.parent_run_id,d.parent_run_id) AS parent_id,d.title AS task,
    ${hasCoding ? "EXISTS(SELECT 1 FROM coding_workers w WHERE w.run_id=r.id)" : "0"} AS coding,
    (SELECT m.bot_snapshot FROM messages m WHERE m.run_id=r.id AND m.bot_snapshot<>'' ORDER BY m.created DESC,m.rowid DESC LIMIT 1) AS actor,
    EXISTS(SELECT 1 FROM task_approvals p WHERE p.run_id=r.id AND p.state='pending' AND p.expires>?) AS approval,
    a.phase,a.step_label,a.last_signal,a.last_evidence
    FROM runs r JOIN family f ON f.id=r.id JOIN conversations c ON c.id=r.conversation_id
    LEFT JOIN task_attempts t ON t.run_id=r.id LEFT JOIN delegated_runs d ON d.run_id=r.id LEFT JOIN run_activity a ON a.run_id=r.id
    ORDER BY (r.id=?) DESC,r.started,r.id LIMIT 65`).all(runId, now, runId) as Row[];
  const family = rows.slice(0, 64), root = family[0], edges: TeamActivityEdge[] = [];
  const nodes: TeamActivityNode[] = family.map(row => {
    const children = family.filter(child => child.parent_id === row.id), working = children.some(child => child.status === "running");
    const reviewed = children.some(child => child.coding && child.status === "completed");
    const status = row.status !== "running" ? terminal[row.status] : row.cancel_requested ? "Stopping" : row.approval ? "Waiting for approval"
      : working ? "Coordinating" : reviewed ? "Reviewing results" : row.phase === "model_wait" ? "Waiting for model"
      : row.phase === "model_output" ? "Responding" : row.phase === "step" ? row.step_label || "Working" : row.phase === "finishing" ? "Finishing" : "Preparing";
    const original = identity(row.bot_snapshot, row.bot_id), bot = identity(row.actor || row.bot_snapshot, row.bot_id);
    return { id: row.id, runId: row.id, conversationId: row.conversation_id, bot,
      role: row.id === runId ? children.length ? "Orchestrator" : "Task owner" : row.coding ? "Implementation" : "Consultation",
      task: (row.task || row.title).slice(0, 180), status,
      state: row.status === "running" ? row.approval ? "attention" : "working" : row.status === "completed" ? "completed" : row.status === "stopped" ? "stopped" : "attention",
      detail: row.status !== "running" ? "See the chat for the recorded result and verification." : row.approval ? "Review the pending action in the chat."
        : working ? "Coordinating the assigned work and collecting results." : reviewed ? "A worker has returned. The task owner is reviewing the result."
        : row.step_label || (row.phase === "model_wait" ? "The model is processing the request." : "Working on this task."),
      ...(original.id !== bot.id ? { detail: `Task transferred from ${original.name}. ${status}.` } : {}),
      started: row.started, ended: row.ended, lastSignal: row.last_signal, lastEvidence: row.last_evidence };
  });
  for (const row of family) if (row.parent_id && nodes.some(node => node.id === row.parent_id)) edges.push({ id: `assigned:${row.id}`, from: row.parent_id, to: row.id, kind: "assignment", label: "Assigned task" });
  const ids = family.map(row => row.id);
  const communication = agentCommunicationView(ids, now);
  for (const message of communication.messages) {
    const worker = nodes.find(node => node.runId === message.senderRunId);
    if (message.waiting && worker?.state === "working" && !family.find(row => row.id === worker.runId)?.cancel_requested) {
      worker.status = "Waiting for coordinator";
      worker.detail = "A clarification is pending. The coordinator can reply within the current task; this does not grant new permissions.";
    }
    if (ids.includes(message.senderRunId) && ids.includes(message.recipientRunId)
      && !edges.some(edge => edge.id === `communication:${message.senderRunId}`)) edges.push({ id: `communication:${message.senderRunId}`,
        from: message.senderRunId, to: message.recipientRunId, kind: "context", label: "Team messages" });
  }
  const sources = store.prepare(`SELECT e.*,m.conversation_id AS message_conversation,m.bot_snapshot AS message_bot,
    r.conversation_id AS run_conversation,r.bot_snapshot AS run_bot,c.bot_id,c.title
    FROM run_context_events e LEFT JOIN messages m ON m.id=e.source_message_id LEFT JOIN runs r ON r.id=e.source_run_id
    JOIN conversations c ON c.id=coalesce(m.conversation_id,r.conversation_id)
    WHERE e.run_id IN (${ids.map(() => "?").join(",")}) ORDER BY e.created DESC,e.delivery_id,e.source_key LIMIT 65`).all(...ids) as {
      run_id: string; source_run_id: string | null; kind: string; message_conversation: string | null; run_conversation: string | null; message_bot: string | null; run_bot: string | null; bot_id: string; title: string;
    }[];
  for (const source of sources.slice(0, 64)) {
    const bot = identity(source.message_bot || source.run_bot, source.bot_id);
    const conversationId = source.message_conversation || source.run_conversation!;
    const id = source.source_run_id && ids.includes(source.source_run_id) ? source.source_run_id : `source:${conversationId}:${bot.id}`;
    if (!nodes.some(node => node.id === id)) nodes.push({ id, runId: source.source_run_id, conversationId, bot, role: conversationId === root.conversation_id ? "Earlier in this chat" : "From another chat", task: source.title.slice(0, 180),
      state: "source", status: "Context retrieved", detail: "An excerpt from this chat was delivered by session search. This does not start the source agent or confirm that the recipient used it.", started: null, ended: null, lastSignal: null, lastEvidence: null });
    const key = `${id}:${source.run_id}:${source.kind}`;
    if (id !== source.run_id && !edges.some(edge => edge.id === key)) edges.push({ id: key, from: id, to: source.run_id, kind: "context", label: source.kind === "result" ? "Result delivered" : "Context retrieved" });
  }
  const children = family.slice(1);
  const phase = root.status === "completed" ? "done" : children.some(row => row.status === "running") ? children.filter(row => row.status === "running").every(row => !row.phase || row.phase === "preparing") ? "assign" : "work"
    : children.some(row => row.coding && row.status === "completed") ? "review" : children.length ? "work"
    : root.phase === "preparing" || !root.phase ? "intake" : "work";
  return { runId, title: root.title, running: family.some(row => row.status === "running"), checkedAt: now, started: root.started, ended: root.ended, phase, nodes, edges, messages: communication.messages, limited: rows.length > 64 || sources.length > 64 || communication.limited };
}
