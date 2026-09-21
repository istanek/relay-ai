import { addMessage, createConversation, db, finishRun, getRun, listMessages } from "./db";
import { beginRun } from "./runs";
import { executeRun } from "./execution";
import { asWorker, isWorker } from "./workerPolicy";
import type { ToolContext } from "./tools";
import type { AgentRun } from "./types";

export function delegatedRuns(parentRunId: string): (AgentRun & { title: string })[] {
  return db().prepare(`SELECT r.*, d.title FROM delegated_runs d JOIN runs r ON r.id=d.run_id WHERE d.parent_run_id=? ORDER BY r.started, r.id`).all(parentRunId) as (AgentRun & { title: string })[];
}

/** Parent awaits the whole batch, so it cannot mutate the shared workspace
 * while its workers read. Child policy is enforced at tool dispatch as well. */
export async function delegateTasks(tasks: { title: string; prompt: string }[], context: ToolContext) {
  const parent = context.runId ? getRun(context.runId) : null;
  if (isWorker() || !parent || parent.status !== "running" || parent.conversation_id !== context.conversationId || !context.signal) throw new Error("Delegation requires an active parent run.");
  context.signal.throwIfAborted();
  if (!tasks.length || tasks.length > 3) throw new Error("Delegate one to three independent tasks per batch.");
  // Reserve the complete batch synchronously, before any provider request.
  const entries: { entry: ReturnType<typeof beginRun>; task: { title: string; prompt: string } }[] = [];
  db().exec("BEGIN IMMEDIATE");
  try {
    if (delegatedRuns(parent.id).length + tasks.length > 6) throw new Error("This run has reached its budget of six delegated workers. Continue the remaining work yourself.");
    for (const task of tasks) {
      const conversation = createConversation(`Worker: ${task.title}`);
      const entry = beginRun(conversation.id, parent.workspace, parent.endpoint, parent.model, 300);
      entries.push({ entry, task });
      db().prepare("INSERT INTO delegated_runs VALUES (?, ?, ?)").run(entry.run.id, parent.id, task.title);
      addMessage(conversation.id, "user", task.prompt, { runId: entry.run.id });
    }
    db().exec("COMMIT");
  } catch (error) {
    db().exec("ROLLBACK"); for (const { entry } of entries) entry.dispose(); throw error;
  }
  return Promise.all(entries.map(async ({ entry, task }) => {
    const cancel = () => entry.controller.abort(context.signal!.reason);
    context.signal!.addEventListener("abort", cancel, { once: true });
    if (context.signal!.aborted) cancel();
    try {
      context.emit?.({ type: "stage", id: entry.run.id, label: task.title, detail: "Delegated worker", state: "active", icon: "list" });
      const result = await asWorker(() => executeRun(entry, () => {}, { maxRounds: 8 }));
      context.emit?.({ type: "stage", id: entry.run.id, label: task.title, detail: `Worker ${result.run.status}`, state: result.run.status === "completed" ? "done" : "warning", icon: "list" });
      return { title: task.title, runId: result.run.id, conversationId: result.run.conversation_id,
        status: result.run.status, error: result.run.error, answer: result.answer.slice(0, 18000), truncated: result.answer.length > 18000,
        usage: result.run.stats ? JSON.parse(result.run.stats) : null };
    } catch (error) {
      // Wait for every sibling even if persisting one worker failed; the parent
      // must not resume workspace mutations while another worker is still reading.
      const message = error instanceof Error ? error.message : String(error);
      try { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "failed", message); } catch { /* Preserve the original error. */ }
      entry.dispose();
      return { title: task.title, runId: entry.run.id, conversationId: entry.run.conversation_id, status: "failed", error: message, answer: "", truncated: false, usage: null };
    } finally { context.signal!.removeEventListener("abort", cancel); }
  }));
}

export function workerResult(runId: string) {
  return listMessages(getRun(runId)?.conversation_id ?? "").filter(row => row.run_id === runId && row.role === "assistant" && row.state === "done").map(row => row.content).join("\n\n");
}
