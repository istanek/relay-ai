import { addAttachment, addMessage, createConversation, db, finishRun, getRun, listAttachments, listMessages } from "./db";
import { beginRun } from "./runs";
import { executeRun, runAnswer } from "./execution";
import { asWorker, isWorker } from "./workerPolicy";
import type { ToolContext } from "./tools";
import type { AgentRun, Attachment } from "./types";
import { getBot } from "./bots";
import { botIdentity, type BotProfile } from "./botTypes";
import { localModelChanging } from "./localModels";
import { resolveEndpoint } from "./provider";
import { assertGoogleConversationAccess, bindGoogleWorkerConversation, inheritGoogleSources } from "./googleWorkspacePolicy";
import { attachmentImageEvidence, MAX_DELEGATED_IMAGES, readImageEvidence } from "./imageEvidence";
import { NOT_VERIFIED, reviewReason, reviewRoute, reviewSummary, runReview } from "./reviewPresentation";

export type DelegatedTask = { title: string; prompt: string; bot_id?: string; image_paths?: string[]; image_attachment_ids?: string[] };

async function taskImages(task: DelegatedTask, context: ToolContext, workspace: string): Promise<Attachment[]> {
  const paths = task.image_paths ?? [], requested = task.image_attachment_ids ?? [];
  if (![paths, requested].every(values => Array.isArray(values) && values.length <= MAX_DELEGATED_IMAGES && values.every(value => typeof value === "string" && value.length > 0 && value.length <= 4096))) throw new Error("Provide at most four valid image paths or attachment IDs per worker.");
  // Inspect names first, without loading every parent's image blob into memory.
  const candidates = db().prepare("SELECT a.id,a.name,a.message_id FROM attachments a JOIN messages m ON m.id=a.message_id WHERE m.conversation_id=? AND a.kind='image'").all(context.conversationId) as { id: string; name: string; message_id: string }[];
  if (requested.some(id => !candidates.some(attachment => attachment.id === id))) throw new Error("Referenced image attachment does not belong to the parent conversation.");
  const explicitSelection = paths.length > 0 || requested.length > 0;
  const selected = candidates.filter(attachment => requested.includes(attachment.id) || !explicitSelection && attachment.name.length >= 4 && task.prompt.includes(attachment.name));
  const uniquePaths = [...new Set(paths)];
  if (uniquePaths.length + selected.length > MAX_DELEGATED_IMAGES) throw new Error("A delegated worker can receive at most four images. Select the exact image paths or attachment IDs needed.");
  const images: Attachment[] = [];
  for (const path of uniquePaths) images.push((await readImageEvidence(path, workspace, context.signal)).attachment);
  for (const candidate of selected) {
    const attachment = listAttachments([candidate.message_id]).find(item => item.id === candidate.id);
    if (!attachment) throw new Error("Referenced image attachment is no longer available.");
    images.push((await attachmentImageEvidence(attachment, context.signal)).attachment);
  }
  return images;
}

/** The worker's usage as the parent model sees it; speed telemetry is for Diagnostics, not the parent's prompt. */
function workerUsage(stats: string) {
  const { speed: _speed, ...usage } = JSON.parse(stats);
  return usage;
}

export function delegatedRuns(parentRunId: string): (AgentRun & { title: string })[] {
  return db().prepare(`SELECT r.*, d.title FROM delegated_runs d JOIN runs r ON r.id=d.run_id WHERE d.parent_run_id=? ORDER BY r.started, r.id`).all(parentRunId) as (AgentRun & { title: string })[];
}

/** Parent awaits the whole batch, so it cannot mutate the shared workspace
 * while its workers read. Child policy is enforced at tool dispatch as well. */
export async function delegateTasks(tasks: DelegatedTask[], context: ToolContext) {
  const parent = context.runId ? getRun(context.runId) : null;
  if (isWorker() || !parent || parent.status !== "running" || parent.conversation_id !== context.conversationId || !context.signal) throw new Error("Delegation requires an active parent run.");
  context.signal.throwIfAborted();
  if (!tasks.length || tasks.length > 3) throw new Error("Delegate one to three independent tasks per batch.");
  const activeWorkers = () => (db().prepare("SELECT count(*) AS count FROM delegated_runs d JOIN runs r ON r.id=d.run_id WHERE d.parent_run_id=? AND r.status='running'").get(parent.id) as { count: number }).count;
  const assertCapacity = () => { if (activeWorkers() + tasks.length > 3) throw new Error("At most three delegated workers may run concurrently. Wait for the active batch before assigning another."); };
  assertCapacity();
  const sender: BotProfile = context.bot ?? (parent.bot_snapshot ? JSON.parse(parent.bot_snapshot) : getBot());
  // Validate the destination and source-account grants before decoding/copying images.
  // Image reads await outside the SQLite transaction; the complete batch is still
  // reserved synchronously before any provider request or child execution.
  const prepared = [];
  for (const task of tasks) {
    const target = task.bot_id ? getBot(task.bot_id) : sender;
    if (target.id !== sender.id && !sender.teammates.includes(target.id)) throw new Error("This bot is not an allowed teammate. Check the team settings.");
    assertGoogleConversationAccess(context.conversationId, sender.id);
    assertGoogleConversationAccess(context.conversationId, target.id);
    prepared.push({ task, images: await taskImages(task, context, parent.workspace) });
  }
  context.signal.throwIfAborted();
  // Reserve the complete batch synchronously, before any provider request.
  const entries: { entry: ReturnType<typeof beginRun>; task: { title: string; prompt: string } }[] = [];
  db().exec("BEGIN IMMEDIATE");
  try {
    assertGoogleConversationAccess(context.conversationId, sender.id);
    assertCapacity();
    for (const { task, images } of prepared) {
      const target = task.bot_id ? getBot(task.bot_id) : sender;
      if (target.id !== sender.id && !sender.teammates.includes(target.id)) throw new Error("This bot is not an allowed teammate. Check the team settings.");
      assertGoogleConversationAccess(context.conversationId, target.id);
      const endpoint = resolveEndpoint((task.bot_id ? target.endpoint : "") || context.endpoint || parent.endpoint);
      if (localModelChanging(endpoint.baseUrl)) throw new Error("The teammate's model is still loading.");
      const conversation = createConversation(`Worker: ${task.title}`, target.id);
      bindGoogleWorkerConversation(conversation.id);
      inheritGoogleSources(context.conversationId, conversation.id, target.id);
      // Consultations inherit the configured deadline and shared task allowance,
      // including unlimited settings; read-only work has no separate hidden timer.
      const entry = beginRun(conversation.id, parent.workspace, endpoint.id, (task.bot_id ? target.model : "") || context.model || parent.model, undefined, { parentRunId: parent.id });
      entries.push({ entry, task });
      db().prepare("INSERT INTO delegated_runs VALUES (?, ?, ?)").run(entry.run.id, parent.id, task.title);
      const message = addMessage(conversation.id, "user", task.prompt, { runId: entry.run.id });
      for (const image of images) addAttachment(message.id, image);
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
      const worker = JSON.parse(entry.run.bot_snapshot!) as BotProfile;
      context.emit?.({ type: "stage", id: entry.run.id, label: `${worker.avatar} ${worker.name}: ${task.title}`, detail: `Delegated by ${sender.name}`, state: "active", icon: "list" });
      // A worker is part of its parent's task: a Reasoning change made while the task runs applies from the next message.
      const result = await asWorker(() => executeRun(entry, () => {}, { modelReasoning: context.modelReasoning }));
      inheritGoogleSources(result.run.conversation_id, context.conversationId, sender.id);
      // Completed means the consultation returned findings, not that Jev verified
      // them. Preserve both ordinary abstentions and uncertain negative leans.
      const review = runReview(result.run), route = review ? reviewRoute(review) : null;
      const uncertain = result.run.status === "completed" && review?.status === "uncertain";
      context.emit?.({ type: "stage", id: entry.run.id, label: task.title, detail: `Worker ${result.run.status}${uncertain ? ` · ${reviewSummary(review)?.label ?? NOT_VERIFIED}` : ""}`, state: result.run.status === "completed" ? uncertain ? route === "needs_review" ? "warning" : "unverified" : "done" : "warning", icon: "list" });
      return { title: task.title, bot: botIdentity(worker, false), runId: result.run.id, conversationId: result.run.conversation_id,
        status: result.run.status, ...(uncertain ? {
          review: route === "not_verified" ? "Jev could not verify this answer; not a concern, but unconfirmed."
            : `The consultation completed and returned findings. Jev's uncertainty is advisory; assess the findings and recorded evidence against the owner's requirements. ${reviewReason(review)}`,
          reviewAdvisory: { status: review.status, route, coverage: review.coverage, detail: reviewReason(review) },
        } : {}), error: result.run.error, answer: result.answer.slice(0, 18000), truncated: result.answer.length > 18000,
        usage: result.run.stats ? workerUsage(result.run.stats) : null };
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
  return runAnswer(listMessages(getRun(runId)?.conversation_id ?? ""), runId);
}
