import { agentMessagesForRuns, type AgentMessage } from "./agentCommunication";
import type { TeamMessageView } from "./teamActivityTypes";

export function agentCommunicationView(runIds: string[], now = Date.now()): { messages: TeamMessageView[]; limited: boolean } {
  const rows = agentMessagesForRuns(runIds);
  return { limited: rows.length > 48, messages: rows.slice(0, 48).map(row => agentMessageView(row, now)) };
}

/** Shared wording for the Team panel and the downloadable task history. */
export function agentMessageView(row: AgentMessage, now = Date.now()): TeamMessageView {
  const waiting = row.kind === "question" && ["queued", "answering"].includes(row.state) && row.expires > now;
  const status = row.kind !== "question" ? row.parent_message_id ? "Recorded in coordinator context" : row.state === "expired" ? "Not delivered before run ended" : "Queued for coordinator"
    : row.reply_message_id ? "Reply received" : row.state === "answered" ? "Reply recorded; receipt unconfirmed"
    : row.state === "expired" || row.expires <= now ? "Question expired"
    : row.state === "unavailable" ? "Reply unavailable" : row.state === "answering" ? "Coordinator responding"
    : "Waiting for coordinator";
  return { id: row.id, senderRunId: row.sender_run_id, recipientRunId: row.recipient_run_id, kind: row.kind,
    body: row.body, reply: row.reply, status, created: row.created, waiting };
}
