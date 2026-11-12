import { conversationFamily, db, getAgentState, getConversation, getConversationDelegation, listMessages, saveContract, savePlan, saveReasoningFrom, saveVerification } from "../storage/db";
import { activeRun } from "./runs";
import { removeRunJournalFiles } from "../memory/agentMemory";
import { taskTransaction } from "../storage/taskSchema";

/**
 * Taking back the latest exchange, so it can be edited and sent again or simply asked again (Regenerate).
 *
 * A typo, or a poor answer from a small local model, stayed in the conversation for good: in every later request's
 * context, costing tokens and steering the next answer (PLAN.md, audit 2026-10-21). This removes the latest user
 * message and everything its run wrote after it - the rows, the run and its task attempt - and the page then sends the
 * edited or the same text as a new message, through the ordinary send path with routing, budget and approvals.
 *
 * Only an exchange that changed nothing outside the conversation is taken back. Its effects would otherwise outlive it
 * with no record of them: a file written, a command run, a handoff, a lesson saved, a worker started. The same goes for
 * a Continue attempt, which shares its task with the runs before it, and for history that compaction has already
 * summarised, whose summary would still carry the removed text. Those turns say why, and a new message is the way on.
 */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "web_search", "fetch_page", "obs_recall", "x_search", "list_files", "read_file", "search_files", "view_image",
  "history_recall", "session_search", "computer_info", "computer_files", "view_shared_screen", "read_chrome_tab",
  "google_list_accounts", "gmail_search", "gmail_read_messages", "gmail_read_thread", "drive_search", "drive_read_document",
  "calendar_list_calendars", "calendar_list_events", "mcp_list_servers", "mcp_list_tools", "read_skill",
  "update_plan", "set_task_contract", "revise_checks", "review_answer", "recover_output", "recover_stream",
]);

export class RewindRefused extends Error {
  constructor(message: string) { super(message); this.name = "RewindRefused"; }
}

const exists = (table: string) => Boolean(db().prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
/** A learn_run result that saved and retired nothing (lib/memory/learning.ts LearningOutcome); anything unreadable counts as a change. */
function changedNoMemory(content: string) {
  try { const outcome = JSON.parse(content) as { saved?: unknown; retired?: unknown }; return outcome.saved === 0 && outcome.retired === 0; } catch { return false; }
}

/** Why the latest exchange ending with user message `messageId` cannot be taken back, or "" when it can. */
export function rewindRefusal(conversationId: string, messageId: string): string {
  if (!getConversation(conversationId)) return "No such conversation.";
  if (getConversationDelegation(conversationId)) return "Delegated worker chats are read-only.";
  if (conversationFamily(conversationId).some(member => activeRun(member))) return "Stop the running agent before editing or regenerating.";
  const rows = listMessages(conversationId), at = rows.findIndex(row => row.id === messageId);
  const message = rows[at];
  if (!message || message.role !== "user") return "That message is no longer in this chat.";
  const tail = rows.slice(at);
  if (tail.slice(1).some(row => row.role === "user")) return "Only the latest message can be edited or answered again.";
  if (!message.run_id) return "This message has no answer to replace.";
  // A message delivered while the run was working (lib/agent/steering.ts) is part of that run, not its start.
  if (rows.find(row => row.role === "user" && row.run_id === message.run_id) !== message) return "This message was added while the task was running; send a new message instead.";
  if (tail.some(row => row.run_id && row.run_id !== message.run_id)) return "Another task wrote after this message; send a new message instead.";
  // learn_run is the harness's own step after a completed run (lib/agent/execution.ts). It is written after nearly every
  // answer that read anything - "no-new-lessons", or "unavailable" when a small model cannot answer in JSON - and only a
  // lesson saved or a note retired outlives the exchange. Refusing every learn_run refused Edit and Regenerate for
  // almost any answer that used a tool, saying lessons were saved when none were (review 2026-10-21).
  const learnedNothing = new Set(tail.filter(row => row.role === "tool" && row.name === "learn_run" && changedNoMemory(row.content)).map(row => row.tool_call_id));
  const called = tail.flatMap(row => row.role === "tool" ? (row.name === "learn_run" && learnedNothing.has(row.tool_call_id) ? [] : [row.name]) : (() => {
    try {
      return (JSON.parse(row.tool_calls || "[]") as { id?: string; function?: { name?: string } }[])
        .filter(call => !(call.function?.name === "learn_run" && learnedNothing.has(call.id ?? ""))).map(call => call.function?.name ?? "");
    } catch { return ["unreadable"]; }
  })());
  const acted = called.find(name => !READ_ONLY_TOOLS.has(name));
  if (acted !== undefined) return `This answer ${acted === "learn_run" ? "saved lessons for the bot" : "took actions"} that removing it would not undo; send a new message instead.`;
  // A note linked to this message was saved during the exchange, whatever its rows say; its source would be lost.
  if (db().prepare("SELECT 1 FROM agent_memories WHERE source_message_id=? LIMIT 1").get(messageId)) return "This answer saved lessons for the bot that removing it would not undo; send a new message instead.";
  const attempt = db().prepare("SELECT attempt_no, previous_run_id FROM task_attempts WHERE run_id=?").get(message.run_id) as { attempt_no: number; previous_run_id: string | null } | undefined;
  if (attempt && (attempt.attempt_no > 1 || attempt.previous_run_id)) return "A continued task cannot be edited; send a new message instead.";
  if (db().prepare("SELECT 1 FROM delegated_runs WHERE parent_run_id=? LIMIT 1").get(message.run_id)) return "This answer used other agents; send a new message instead.";
  if (exists("tool_operations") && db().prepare("SELECT 1 FROM tool_operations WHERE run_id=? LIMIT 1").get(message.run_id)) return "This answer took actions that removing it would not undo; send a new message instead.";
  if (exists("file_changes") && db().prepare("SELECT 1 FROM file_changes WHERE run_id=? LIMIT 1").get(message.run_id)) return "This answer changed files; send a new message instead.";
  const removed = new Set(tail.map(row => row.id));
  if (getAgentState(conversationId).omittedIds.some(id => removed.has(id))) return "This part of the chat has already been summarised to save space; send a new message instead.";
  return "";
}

/**
 * Remove the latest exchange: the user message `messageId`, every row after it, its run and, when the run was its
 * task's only attempt, the task. Returns what the message said, for Regenerate to send again.
 */
export function rewindLatestTurn(conversationId: string, messageId: string): { content: string; removedMessages: number } {
  const refusal = rewindRefusal(conversationId, messageId);
  if (refusal) throw new RewindRefused(refusal);
  const handle = db();
  const rows = listMessages(conversationId), at = rows.findIndex(row => row.id === messageId), message = rows[at];
  const removed = new Set(rows.slice(at).map(row => row.id)), kept = rows.slice(0, at);
  const task = (handle.prepare("SELECT task_id FROM task_attempts WHERE run_id=?").get(message.run_id) as { task_id: string } | undefined)?.task_id;
  // The run's journal was also written to <agent home>/history and each bot's history (lib/memory/agentMemory.ts), with the
  // request and the answer. Deleting the run's row only took its database copy; the files kept the removed text, and a
  // later deletion of the chat no longer finds the run to remove them by (review 2026-10-21). As the chat DELETE does.
  removeRunJournalFiles(message.run_id);
  const removedMessages = taskTransaction(handle, () => {
    const count = handle.prepare("DELETE FROM messages WHERE conversation_id=? AND rowid >= (SELECT rowid FROM messages WHERE id=?)").run(conversationId, messageId).changes;
    if (exists("workspace_write_owners")) handle.prepare("DELETE FROM workspace_write_owners WHERE run_id=?").run(message.run_id);
    // Cascades to the attempt, its usage, approvals, Jev requests and journal (lib/storage/db.ts, lib/storage/taskSchema.ts): the
    // exchange goes with what it cost, as a deleted chat's usage does.
    handle.prepare("DELETE FROM runs WHERE id=? AND conversation_id=?").run(message.run_id, conversationId);
    if (task) handle.prepare("DELETE FROM agent_tasks WHERE id=? AND NOT EXISTS (SELECT 1 FROM task_attempts WHERE task_id=?)").run(task, task);
    return Number(count);
  });
  // The plan, contract and checks were this exchange's (a continued task is refused above). Reasoning echo starts after
  // a row that may be gone; the newest kept row keeps every earlier turn rendered exactly as it was (lib/prompt/reasoningEcho.ts).
  saveContract(conversationId, null); savePlan(conversationId, []); saveVerification(conversationId, null);
  const state = getAgentState(conversationId);
  if (state.reasoningFrom && removed.has(state.reasoningFrom)) saveReasoningFrom(conversationId, kept.at(-1)?.id ?? "");
  return { content: message.content, removedMessages };
}
