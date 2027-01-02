import { addAttachment, addMessage, db, finishRun, getConversation, listMessages, listRuns, renameConversation, saveVerification, updateAttachmentFile } from "@/lib/storage/db";
import { summariseTitle } from "@/lib/agent/llm";
import { readConfig, resolveEndpoint, type Endpoint } from "@/lib/models/provider";
import { activeRun, beginRun } from "@/lib/agent/runs";
import { ensureWorkspace, workspaceRoot } from "@/lib/tools/workspace";
import type { Attachment, StreamEvent } from "@/lib/types";
import { localModelChanging } from "@/lib/models/localModels";
import { assertLocalModelOffered, connectionsOffering } from "@/lib/models/modelAvailability";
import { ModelNotOfferedError } from "@/lib/models/modelEndpointError";
import { executeRun } from "@/lib/agent/execution";
import { getBot } from "@/lib/team/bots";
import { assertBotRoutingConversation, keepRunWithCurrentBot } from "@/lib/team/botRouting";
import { beginTaskInChat, resumeTaskOwner } from "@/lib/team/taskCoordinator";
import { assertGoogleConversationAccess } from "@/lib/integrations/googleWorkspacePolicy";
import { discardPendingUploads, isUploadId, ORIGINAL_NOT_KEPT, saveUploads, type AttachmentFileResult } from "@/lib/prompt/attachmentFiles";
import { harnessSettings } from "@/lib/storage/harnessSettings";
import { log } from "@/lib/platform/log";
import { codingTask, pinCodingConfig, prepareCodingConfig } from "@/lib/team/codingOrchestrationState";
import { assertCodingConversation, automaticCodingConfig, bindCodingRoute } from "@/lib/team/codingRouting";
import { codingRoute } from "@/lib/team/codingRouteContext";
import { bindRoutingUsageToRun } from "@/lib/review/jevRoutingUsage";
import { isPortableFixer, portableBot } from "@/lib/integrations/portableFixer";
import { commandDigest, commandId, commandProjection, commandStore, CommandConflict, consumeRetainedCommands, existingCommand, getUserCommand, queuedCommandIds, recordChatCommand } from "@/lib/agent/userCommands";
import { taskTransaction } from "@/lib/storage/taskSchema";
import { normalizeImageAttachments } from "@/lib/prompt/attachmentNormalization";
import { modelReasoningSnapshot } from "@/lib/models/modelReasoning";
import { assertQueuedContinuation, InternalChatRequest } from "@/lib/agent/queuedContinuations";
import { codingFollowUpAction } from "@/lib/team/codingRequest";
import { isTaskContinuationRequest } from "@/lib/agent/taskContinuationRequest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Resolve an ambiguous send without starting another attempt. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams, conversationId = params.get("conversationId"), id = params.get("commandId");
  const saved = id ? getUserCommand(id) : undefined;
  if (!saved || saved.kind !== "chat" || saved.conversation_id !== conversationId) return Response.json({ accepted: false }, { status: 404, headers: { "cache-control": "no-store" } });
  return Response.json(commandProjection(saved), { headers: { "cache-control": "no-store" } });
}

// The internal caller detaches from the text stream but still follows its own run's team.
function teamObserver(request: Request, name: string, connection: string, model: string) {
  const observer = request instanceof InternalChatRequest ? request.onParticipant : undefined;
  if (!observer) return;
  return (event: StreamEvent) => {
    try {
      if (event.type === "run" && event.run.status === "running") observer({ role: "owner", name, connection, model });
      if (event.type === "stage" && event.participant) observer(event.participant);
      if (event.type === "stage" && event.loadingModel) observer({ role: "loading" });
    } catch { /* Optional progress reporting cannot interrupt a run. */ }
  };
}

export async function POST(request: Request) {
  let body;
  try { body = await request.json(); } catch { return Response.json({ error: "Expected a JSON body." }, { status: 400 }); }
  const selection = request instanceof InternalChatRequest ? request.selection : undefined;
  const conversationId = String(body?.conversationId ?? "");
  const conversation = getConversation(conversationId);
  if (!conversation) return Response.json({ error: "No such conversation." }, { status: 404 });
  if (isPortableFixer() && (selection || conversation.bot_id !== portableBot().id || body.codingTask === true
    || body.endpoint !== undefined && body.endpoint !== "portable" || body.model !== undefined && body.model !== portableBot().model
    || body.continueModel !== undefined || body.continueEndpoint !== undefined)) {
    return Response.json({ error: "Portable Fixer uses its own bot and configured connection." }, { status: 400 });
  }
  if (body?.keepCurrentBot !== undefined && typeof body.keepCurrentBot !== "boolean") return Response.json({ error: "Choose whether to keep the current bot." }, { status: 400 });
  if (body?.codingTask !== undefined && typeof body.codingTask !== "boolean") return Response.json({ error: "Choose whether this is a coding task." }, { status: 400 });
  if (body?.codingMode !== undefined && (body.codingTask !== true || !["auto", "manual", "automatic"].includes(body.codingMode))) return Response.json({ error: "Choose a valid coding route." }, { status: 400 });
  const content = String(body?.message?.content ?? "").trim();
  const queueSourceRunId = typeof body.queueSourceRunId === "string" ? body.queueSourceRunId : undefined;
  if (body.queueSourceRunId !== undefined && (!queueSourceRunId || body.resume !== true)) return Response.json({ error: "A queued continuation must identify its source run and continue its task." }, { status: 400 });
  const rawAttachments = body?.message?.attachments ?? [];
  if (!Array.isArray(rawAttachments) || rawAttachments.length > 20) return Response.json({ error: "At most 20 attachments are allowed." }, { status: 400 });
  const resume = body.resume === true || (!rawAttachments.length && isTaskContinuationRequest(content) && listRuns(conversationId).length > 0);
  const selectedWorker = body.codingWorkerBotId;
  if (selectedWorker !== undefined && (typeof selectedWorker !== "string" || !selectedWorker || selectedWorker.length > 100
    || body.codingTask !== true || body.codingMode !== "automatic" || resume || body.keepCurrentBot === true)) {
    return Response.json({ error: "Choose a coding worker only when starting an approved coding task." }, { status: 400 });
  }
  let attachments: Attachment[] = rawAttachments.filter(entry => entry && typeof entry === "object").map(entry => ({
    id: String(entry.id ?? ""), name: String(entry.name ?? "file"), mime: String(entry.mime ?? ""),
    kind: entry.kind === "image" ? "image" : "document", text: String(entry.text ?? ""), data: String(entry.data ?? ""), note: "",
    ...(isUploadId(entry.upload) ? { upload: entry.upload } : {}),
  }));
  if (!content && !attachments.length) return Response.json({ error: "A message or attachment is required." }, { status: 400 });
  if (content.length > 200000 || attachments.reduce((n, item) => n + item.text.length + item.data.length, 0) > 30 * 1024 * 1024) {
    return Response.json({ error: "This message is too large. Use smaller attachments." }, { status: 413 });
  }
  let intentId: string, intentHash: string, queuedIds: string[];
  try {
    intentId = commandId(body.commandId, request instanceof InternalChatRequest); queuedIds = queuedCommandIds(body.queuedMessageIds);
    intentHash = commandDigest({ conversationId, content, attachments, queuedIds, ...(queueSourceRunId ? { queueSourceRunId } : {}), resume,
      ...(selectedWorker ? { codingWorkerBotId: selectedWorker } : {}),
      ...(selection && { selection }),
      ...(resume && body.continueModel ? { continueModel: String(body.continueModel), continueEndpoint: body.continueEndpoint ?? null } : {}),
      model: body.model ?? null, endpoint: body.endpoint ?? null, keepCurrentBot: body.keepCurrentBot === true, codingTask: body.codingTask === true, codingMode: body.codingMode ?? null });
    const saved = existingCommand(intentId, conversationId, "chat", intentHash);
    if (saved) return Response.json({ ...commandProjection(saved), duplicate: true });
    attachments = await normalizeImageAttachments(attachments, request.signal);
    // Normalization yields. A retry of this exact request may have committed
    // meanwhile, or Stop may have stored a cancellation tombstone. Resolve that
    // identity before reporting another task as an unsent-message refusal.
    const afterNormalization = existingCommand(intentId, conversationId, "chat", intentHash);
    if (afterNormalization) return Response.json({ ...commandProjection(afterNormalization), duplicate: true });
  } catch (error) { return Response.json({ code: error instanceof CommandConflict ? error.code : "invalid_message", error: error instanceof Error ? error.message : String(error) }, { status: error instanceof CommandConflict ? 409 : 400 }); }
  if (activeRun(conversationId)) return Response.json({ code: "active_run", error: "This chat still has an active task. Your message has not been sent; it is saved in the composer." }, { status: 409 });
  let priorCount = 0;
  const saving = harnessSettings().saveAttachments;
  const attachmentRows: { id: string; file: Attachment }[] = [];
  let model = "";
  let endpoint!: Endpoint;
  let ownerName: string;
  let entry!: ReturnType<typeof beginRun>;
  const reservation: { entry?: ReturnType<typeof beginRun> } = {};
  try {
    const previous = resume ? listRuns(conversationId).at(-1) : undefined;
    const continuingCoding = previous ? codingTask(previous.id) : null;
    if (resume && body.codingTask === true && !continuingCoding) throw new Error("Start a new task to enable coding orchestration; Continue preserves the original mode.");
    const savedRoute = body.keepCurrentBot !== true ? codingRoute(conversationId) : undefined;
    const firstRequest = !db().prepare("SELECT 1 FROM messages WHERE conversation_id=? AND role='user' LIMIT 1").get(conversationId);
    const selectedCoding = body.codingTask === true || (body.codingTask === undefined && savedRoute && (firstRequest || codingFollowUpAction(content)));
    const addedTeam = selectedWorker ? automaticCodingConfig({ botId: conversation.bot_id, conversationId }, selectedWorker) : null;
    if (addedTeam && (addedTeam.orchestratorBotId !== conversation.bot_id || savedRoute)) throw new Error("Only the existing coordinator can add a coding team to its own unassigned chat.");
    const coding = resume ? continuingCoding : addedTeam ?? (selectedCoding ? assertCodingConversation(conversationId, body.codingMode) : null);
    const approvedOwner = resume ? resumeTaskOwner(conversationId)
      : coding?.orchestratorBotId || (savedRoute ? assertCodingConversation(conversationId).orchestratorBotId : undefined);
    if (approvedOwner) assertGoogleConversationAccess(conversationId, approvedOwner);
    else assertBotRoutingConversation(conversationId);
    let bot;
    try { bot = getBot(approvedOwner || conversation.bot_id); }
    catch (error) { if (approvedOwner) throw new Error("The bot responsible for this task no longer exists. Restore that bot or start a new task with a chosen bot; Continue cannot silently choose a replacement."); throw error; }
    if (selection && (selection.agentId !== bot.id || selection.agentId !== conversation.bot_id)) {
      throw new Error("The agent for this chat has changed. Choose the agent again.");
    }
    // Continue after "Model not offered": the model or connection the user chose for this run only. Nothing saved on the bot or the task changes.
    const chosenModel = resume && typeof body.continueModel === "string" ? body.continueModel.trim() : "";
    const chosen = selection ?? (chosenModel
      ? { model: chosenModel, endpoint: typeof body.continueEndpoint === "string" ? body.continueEndpoint : undefined } : null);
    ownerName = bot.name;
    model = chosen?.model || bot.model || String(body?.model || readConfig().defaultModel);
    if (!model) throw new Error("Choose a model.");
    endpoint = resolveEndpoint(chosen?.endpoint || bot.endpoint || body?.endpoint);
    if (localModelChanging(endpoint.baseUrl)) throw new Error("The local model is loading. Wait for it to finish, or select another server.");
    // The connection must offer the model before anything is stored or sent (lib/models/modelAvailability.ts).
    await assertLocalModelOffered(endpoint, model, request.signal);
    const pinned = coding && !continuingCoding ? prepareCodingConfig(coding, { endpoint: endpoint.id, model }, body.codingMode === "automatic" || codingRoute(conversationId)?.automatic === 2) : null;
    if (coding) assertGoogleConversationAccess(conversationId, coding.workerBotId);
    const workspace = ensureWorkspace(isPortableFixer() ? workspaceRoot() : previous?.workspace || workspaceRoot());
    commandStore();
    entry = taskTransaction(db(), () => {
      if (existingCommand(intentId, conversationId, "chat", intentHash)) throw new CommandConflict("This command was already accepted.");
      if (queueSourceRunId) assertQueuedContinuation(conversationId, queueSourceRunId, queuedIds, content);
      if (addedTeam) bindCodingRoute(conversationId, { botId: conversation.bot_id, conversationId }, true, selectedWorker);
      const accepted = beginRun(conversationId, workspace, endpoint.id, model, undefined, { resume, botId: bot.id });
      reservation.entry = accepted;
      if (pinned) pinCodingConfig(accepted.run.id, pinned);
      if (body.keepCurrentBot === true && !coding) keepRunWithCurrentBot(accepted.run);
      priorCount = listMessages(conversationId).length;
      // A message that is not a continuation starts a new task. Continue keeps the task's plan and contract; its checks run again.
      if (resume) saveVerification(conversationId, null); else beginTaskInChat(conversationId);
      const message = addMessage(conversationId, "user", content, { runId: accepted.run.id });
      for (const file of attachments) attachmentRows.push({ file, id: addAttachment(message.id, { ...file,
        save_error: saving ? file.upload ? "Original file copy is pending." : ORIGINAL_NOT_KEPT : "" }) });
      recordChatCommand(intentId, conversationId, intentHash, accepted.run.id, message.id);
      consumeRetainedCommands(conversationId, queuedIds, accepted.run.id, message.id);
      if (!resume) bindRoutingUsageToRun(body.jevUsageBatch, accepted.run.id, conversationId, content);
      return accepted;
    });
  } catch (error) {
    if (reservation.entry) { finishRun(reservation.entry.run.id, "failed", String(error)); reservation.entry.dispose(); }
    const accepted = getUserCommand(intentId);
    if (accepted?.conversation_id === conversationId && accepted.payload_hash === intentHash) return Response.json({ ...commandProjection(accepted), duplicate: true });
    if (error instanceof ModelNotOfferedError) {
      // The choices for Continue: the models this connection does offer, and the other connections that offer this one.
      const alternatives = await connectionsOffering(readConfig().endpoints, error.model, endpoint.id, request.signal).catch(() => []);
      return Response.json({ code: "model_not_offered", error: error.message, endpoint: endpoint.id, model: error.model, available: error.available, alternatives },
        { status: 409 });
    }
    return Response.json({ ...(error instanceof CommandConflict ? { code: error.code } : {}), error: error instanceof Error ? error.message : String(error) }, { status: error instanceof CommandConflict ? 409 : 400 });
  }
  if (!entry) return Response.json({ error: "The request was not accepted." }, { status: 500 });
  const { run, controller: runController, dispose } = entry;
  const uploads = [...new Set(attachments.flatMap(file => file.upload ? [file.upload] : []))];
  // The setting now decides, whatever it was when the files were attached: the upload kept each original either way.
  let saved = new Map<string, AttachmentFileResult>();
  // With saving on, an attachment whose original the upload could not keep says so on its chip.
  const resultFor = (file: Attachment): AttachmentFileResult | undefined => file.upload ? saved.get(file.upload) : saving ? { error: ORIGINAL_NOT_KEPT } : undefined;
  try {
    // The user message and command already committed. A crash during copying
    // leaves an interrupted attempt with its original request, never a lost send.
    if (uploads.length && saving) saved = await saveUploads(run.workspace, uploads);
    for (const row of attachmentRows) updateAttachmentFile(row.id, resultFor(row.file) ?? {});
    await discardPendingUploads(uploads);
  } catch (error) {
    try { finishRun(run.id, "failed", String(error)); } finally { dispose(); }
    return Response.json({ ...commandProjection(getUserCommand(intentId)!), error: "The message was saved, but attachment preparation failed. Open the task details before continuing." }, { status: 500 });
  }
  if (saved.size) {
    const results = [...saved.values()];
    log(results.some(result => result.error) ? "warn" : "info", "attachments.saved", { runId: run.id, written: results.filter(result => result.path && !result.reused).length,
      reused: results.filter(result => result.reused).length, failed: results.filter(result => result.error).length });
  }
  const savedFiles = attachments.flatMap(file => {
    const result = resultFor(file);
    return result ? [{ id: file.id, ...(result.path ? { path: result.path } : {}), ...(result.error ? { error: result.error } : {}) }] : [];
  });
  // The server owns the run. Navigation only detaches its stream observer.
  let closed = false;
  const disconnected = () => { closed = true; };
  request.signal.addEventListener("abort", disconnected, { once: true });
  if (request.signal.aborted) disconnected();
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const observe = teamObserver(request, ownerName, endpoint.label, model);
      const emit = (event: StreamEvent) => {
        observe?.(event);
        if (closed) return;
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)); }
        catch { closed = true; }
      };
      // First, so the chips of the new turn show where the files are (or why they are not) while the agent works.
      if (savedFiles.length) emit({ type: "attachment_files", files: savedFiles });
      // A chat whose first run was cut off goes on without a name: it gets it from that first request, not from Continue.
      const opening = priorCount === 0 ? content : listMessages(conversationId).find(row => row.role === "user")?.content ?? "";
      const unnamed = () => (priorCount === 0 || resume) && getConversation(conversationId)?.title === "New chat";
      try {
        const modelReasoning = selection?.reasoning
          ? modelReasoningSnapshot({ endpoint: endpoint.id, model, reasoning: selection.reasoning }) : undefined;
        await executeRun(entry, emit, { resume, modelReasoning, beforeFinish: async () => {
          if (unnamed()) {
            try {
              const answer = listMessages(conversationId).filter(row => row.role === "assistant").map(row => row.content).join("\n");
              const title = await summariseTitle(opening, answer, { endpoint: endpoint.id, model, signal: runController.signal });
              if (title && unnamed()) { renameConversation(conversationId, title); emit({ type: "title", title }); }
            } catch { /* Keep a readable fallback title. */ }
          }
        } });
        if (unnamed()) renameConversation(conversationId, opening.slice(0, 70) || "Attachment");
      } finally {
        request.signal.removeEventListener("abort", disconnected);
        if (!closed) { closed = true; controller.close(); }
      }
    },
    cancel() { closed = true; disconnected(); },
  });
  return new Response(stream, { headers: {
    "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform",
    connection: "keep-alive", "x-accel-buffering": "no",
    "x-spark-command-id": intentId,
  } });
}
