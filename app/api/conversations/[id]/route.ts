import { conversationFamily, db } from "@/lib/storage/db";
import { harnessSettings } from "@/lib/storage/harnessSettings";
import { archivableOutcomes, experienceRows } from "@/lib/review/jevOutcomeEvaluation";
import { toolNames } from "@/lib/tools/toolRegistry";
import {
  deleteConversation,
  getConversation,
  getConversationDelegation,
  listAttachments,
  listMessages,
  renameConversation,
  listRuns,
  getAgentState,
  repairInterruptedCalls,
  ConversationDeletionBlocked,
} from "@/lib/storage/db";
import type { Attachment, ChatMessage } from "@/lib/types";
import { activeRun } from "@/lib/agent/runs";
import { codeProgress } from "@/lib/agent/codeProgress";
import { operationsForRun, recoverWorkspaceWriters } from "@/lib/tools/toolOperations";
import { runWithCurrentOperations } from "@/lib/storage/runOperationView";
import { codingChildren, codingTask } from "@/lib/team/codingOrchestrationState";
import { codingRoute } from "@/lib/team/codingRouteContext";
import { browserViewStatus } from "@/lib/integrations/browserView";
import { forgetConversationMoments } from "@/lib/review/recordedMoments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  const { id } = await context.params;

  const conversation = getConversation(id);
  if (!conversation) {
    return Response.json({ error: "No such conversation." }, { status: 404 });
  }
  // What this chat taught, asked for on its own: the delete control has to know before it deletes, and the whole
  // snapshot is far more than that question needs.
  if (new URL(request.url).searchParams.get("memories") === "1") {
    const { conversationMemories } = await import("@/lib/memory/agentMemory");
    const learned = conversationMemories(conversationFamily(id));
    return Response.json({ memories: learned.length, keys: learned.slice(0, 5).map(row => row.key) }, { headers: { "cache-control": "no-store" } });
  }

  if (!activeRun(id)) {
    repairInterruptedCalls(id);
    recoverWorkspaceWriters();
  }
  const rows = listMessages(id);
  const attachments = listAttachments(rows.map((row) => row.id));
  // A saved original is in the workspace of the run that saved it, which a later change of workspace does not move.
  const runOf = new Map(rows.map(row => [row.id, row.run_id]));
  const savedIn = new Map(listRuns(id).map(run => [run.id, run.workspace]));

  const byMessage = new Map<string, Attachment[]>();
  for (const row of attachments) {
    const list = byMessage.get(row.message_id) ?? [];
    const root = savedIn.get(runOf.get(row.message_id) ?? "");
    list.push({
      id: row.id,
      name: row.name,
      mime: row.mime,
      kind: row.kind,
      text: row.text,
      data: row.data,
      note: "",
      ...(row.workspace_path ? { path: row.workspace_path, ...(root ? { savedIn: root } : {}) } : {}),
      ...(row.save_error ? { saveError: row.save_error } : {}),
    });
    byMessage.set(row.message_id, list);
  }

  // A tool result row carries the line that was shown under its step. The
  // payload itself is for the model; the summary is for the reader.
  const detailByCall = new Map(
    rows.filter((row) => row.role === "tool").map((row) => [row.tool_call_id, row.detail]),
  );

  const resultByCall = new Map(rows.filter(row => row.role === "tool").map(row => [row.tool_call_id, row]));
  let pendingCallSeen = false;

  const messages = rows
    .filter((row) => row.role !== "tool")
    .map((row) => ({
      role: row.role,
      id: row.id,
      bot: row.bot_snapshot ? JSON.parse(row.bot_snapshot) : undefined,
      handoff: (() => {
        if (!row.tool_calls) return undefined;
        const ids = (JSON.parse(row.tool_calls) as { id: string }[]).map(call => call.id);
        const result = rows.find(result => result.name === "handoff_to_bot" && result.state === "done" && ids.includes(result.tool_call_id));
        try { return result ? JSON.parse(result.content).handoff : undefined; } catch { return undefined; }
      })(),
      runId: row.run_id,
      reasoning: row.reasoning,
      state: row.state,
      // Why a round was withdrawn, or why it was flagged and corrected: set on assistant rows only for those two,
      // so a reopened chat says what the reader saw live instead of showing a gap or an unexplained answer.
      ...(row.detail ? { detail: row.detail } : {}),
      content: row.content,
      attachments: byMessage.get(row.id),
      toolCalls: row.tool_calls
        ? (JSON.parse(row.tool_calls) as { id: string; function: { name: string } }[]).map((call) => ({
            id: call.id,
            name: call.function.name,
            detail: detailByCall.get(call.id) ?? "",
            attachments: byMessage.get(resultByCall.get(call.id)?.id ?? ""),
            state: (() => {
              const result = resultByCall.get(call.id);
              if (result) return result.state;
              // A persisted batch executes in order. Only its first unfinished
              // call is running; later calls are waiting for that result.
              const state = pendingCallSeen ? "queued" : "active";
              pendingCallSeen = true;
              return state;
            })(),
          }))
        : undefined,
    })) satisfies (ChatMessage & {
    toolCalls?: { id: string; name: string; detail: string }[];
  })[];

  const runs = listRuns(id).map(runWithCurrentOperations).map(run => {
    const team = codingTask(run.id);
    return team ? { ...run, coding: { orchestratorBotId: team.orchestratorBotId, workerBotId: team.workerBotId } } : run;
  });
  const previewRun = runs.find(run => run.status === "running") ?? runs.at(-1);
  const team = previewRun ? codingTask(previewRun.id) : null;
  const route = !previewRun ? codingRoute(id) : null;
  const coding = team ? { orchestratorBotId: team.orchestratorBotId, workerBotId: team.workerBotId }
    : route ? { orchestratorBotId: route.orchestrator_bot_id, workerBotId: route.worker_bot_id } : undefined;
  const child = team && previewRun?.status === "running" ? codingChildren(previewRun.id).at(-1) : null;
  const childPreview = child ? codeProgress(child.id) : null;
  const preview = childPreview ? { ...childPreview, parentRunId: previewRun!.id } : null;
  const browserView = child?.status === "running" && browserViewStatus(child.conversation_id, child.id).active
    ? { kind: "browser", conversationId: child.conversation_id, runId: child.id, parent: { conversationId: id, runId: previewRun!.id } } : undefined;
  return Response.json({ conversation: { ...conversation, ...(coding ? { coding } : {}), delegation: getConversationDelegation(id) }, messages, runs, plan: getAgentState(id).plan, contract: getAgentState(id).contract, codePreview: preview || (previewRun ? codeProgress(previewRun.id) : null), ...(browserView ? { browserView } : {}) }, { headers: { "cache-control": "no-store" } });
}

export async function PATCH(request: Request, context: Context) {
  const { id } = await context.params;

  if (!getConversation(id)) {
    return Response.json({ error: "No such conversation." }, { status: 404 });
  }

  if (getConversationDelegation(id)) return Response.json({ error: "Delegated worker chats are read-only. Manage this chat from its parent." }, { status: 409 });

  const body = await request.json().catch(() => ({}));
  // Edit and resend, or Regenerate: take back the latest exchange (lib/agent/turnRewind.ts); the page sends the text again.
  if (body?.rewind !== undefined) {
    const { rewindLatestTurn, rewindRefusal, RewindRefused } = await import("@/lib/agent/turnRewind");
    // check: whether it could be taken back, asked before the user spends time editing it.
    if (body.check === true) return Response.json({ refusal: rewindRefusal(id, String(body.rewind)) }, { headers: { "cache-control": "no-store" } });
    try { return Response.json({ rewound: rewindLatestTurn(id, String(body.rewind)) }, { headers: { "cache-control": "no-store" } }); }
    catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: error instanceof RewindRefused ? 409 : 500 }); }
  }
  const title = String(body?.title ?? "").trim();
  if (!title) {
    return Response.json({ error: "A title is required." }, { status: 400 });
  }

  renameConversation(id, title.slice(0, 120));
  return Response.json({ conversation: getConversation(id) });
}

export async function DELETE(request: Request, context: Context) {
  const { id } = await context.params;
  // The page's own DELETE ends a hold on it (./hold/route.ts), whatever the answer: a refusal is the page's to show.
  (await import("@/lib/storage/heldDeletions")).releaseDeletion(id);
  if (getConversationDelegation(id)) return Response.json({ error: "Delegated worker chats are read-only. Manage this chat from its parent." }, { status: 409 });
  const family = conversationFamily(id);
  if (family.some(member => activeRun(member))) return Response.json({ error: "Stop the running agent and its workers before deleting this conversation." }, { status: 409 });
  const runs = family.flatMap(member => listRuns(member));
  // Deletion can be the first operation after reopening an old chat. Apply the
  // same evidence-based legacy repair as writer acquisition before deciding it
  // is unresolved; genuine uncertain effects and active owners remain held.
  if (runs.length) recoverWorkspaceWriters();
  const unresolved = runs.flatMap(run => operationsForRun(run.id)
    .filter(operation => ["executing", "outcome_unknown"].includes(operation.state))
    .map(({ id, tool, state, started, ended }) => ({ id, runId: run.id, conversationId: run.conversation_id, tool, state, started, ended })));
  const refusal = () => Response.json({ code: "unresolved_operations", error: "This conversation contains an operation with an unknown outcome. Review and resolve that operation before deleting its evidence.", operations: unresolved }, { status: 409 });
  if (unresolved.length) return refusal();
  const choice = new URL(request.url).searchParams, forget = choice.get("forget") === "1";
  let deleted;
  // How the chat's runs went, and what they met on the way, stays as counts for the team outcome report and the
  // experience book, unless that is off or the user also forgets what the bots learned from this chat (lib/storage/db.ts
  // team_outcome_archive). Only a tool of the app's own is kept by its name.
  const ownTools = new Set(toolNames(() => true));
  const outcomes = harnessSettings().keepTeamOutcomes ? (family: readonly string[]) =>
    archivableOutcomes(experienceRows(db(), { conversations: family }).rows, name => ownTools.has(name)) : undefined;
  try { deleted = deleteConversation(id, { forgetMemories: forget, removeBackups: choice.get("backups") === "1", outcomes }); }
  catch (error) { if (error instanceof ConversationDeletionBlocked) return refusal(); throw error; }
  // The requests kept of this chat's runs for a later trial go with it (lib/review/recordedMoments.ts).
  forgetConversationMoments(deleted.deletedConversationIds);
  // DB deletion, projection intent and the optional backup-removal request committed
  // together. Failure below cannot lose either choice or require repeating deletion.
  const { deletionCleanupStatus, resumeDeletionCleanup } = await import("@/lib/storage/deletionOutbox");
  const { startCommittedBackupRemoval } = await import("@/lib/storage/dbBackup");
  const job = choice.get("backups") === "1" ? startCommittedBackupRemoval() : null;
  void resumeDeletionCleanup();
  return Response.json({ ok: true, forgotten: deleted.forgotten, deletedConversationIds: deleted.deletedConversationIds,
    cleanup: deletionCleanupStatus(deleted.cleanupId), ...(job ? { backups: { job } } : {}) });
}
