import { createConversation, listConversations, db } from "@/lib/storage/db";
import { getBot } from "@/lib/team/bots";
import type { RunStatus } from "@/lib/types";
import { assertBotRoutingTransfer, bindBotRoutingTransfer } from "@/lib/team/botRouting";
import { assertCodingRoute, automaticCodingConfig, bindCodingRoute } from "@/lib/team/codingRouting";
import { codingStore } from "@/lib/team/codingOrchestrationState";
import { registerRoutingUsageTarget } from "@/lib/review/jevRoutingUsage";
import { isPortableFixer } from "@/lib/integrations/portableFixer";
import { searchConversations } from "@/lib/storage/conversationSearch";
import { codingActivities } from "@/lib/team/codingActivity";
import { attemptActivities } from "@/lib/agent/attemptActivity";
import { unlistedTaskChats } from "@/lib/team/scheduledTasks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request?: Request) {
  const params = request ? new URL(request.url).searchParams : null;
  if (params?.has("search")) {
    try {
      const rawLimit = params.get("limit");
      const result = searchConversations(params.get("search") ?? "", rawLimit === null ? 40 : Number(rawLimit));
      return Response.json(result, { headers: { "cache-control": "no-store" } });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "Could not search chats." }, { status: 400, headers: { "cache-control": "no-store" } });
    }
  }
  // Coding attempts are already shown inside their task and in Open coding details.
  // Keep their records and detail routes, but do not duplicate each attempt as another sidebar chat.
  const codingChildren = new Set((codingStore().prepare("SELECT r.conversation_id FROM coding_workers w JOIN runs r ON r.id=w.run_id").all() as { conversation_id: string }[]).map(row => row.conversation_id));
  // A scheduled task has one entry, the chat of its last run; its earlier runs' chats open from the task's Recent runs.
  const earlierTaskRuns = unlistedTaskChats();
  const latest = new Map((db().prepare(`SELECT r.id, r.conversation_id, r.status, r.ended FROM conversations c JOIN runs r ON r.rowid = (
    SELECT recent.rowid FROM runs recent WHERE recent.conversation_id = c.id ORDER BY (recent.status='running') DESC, recent.started DESC, recent.rowid DESC LIMIT 1
  )`).all() as { id: string; conversation_id: string; status: RunStatus; ended: number | null }[]).map(run => [run.conversation_id, run]));
  const activities = attemptActivities([...latest.values()].map(run => run.id));
  const coding = codingActivities([...latest.values()].map(run => run.id), activities);
  const listed = listConversations().filter(conversation => !codingChildren.has(conversation.id) && !earlierTaskRuns.has(conversation.id));
  return Response.json({ conversations: listed.map(conversation => ({ ...conversation,
    activity: activities.get(latest.get(conversation.id)?.id ?? ""), running: activities.get(latest.get(conversation.id)?.id ?? "")?.running ?? false,
    lastRunStatus: latest.get(conversation.id)?.status, lastRunEnded: latest.get(conversation.id)?.ended ?? null,
    lastRunId: latest.get(conversation.id)?.id, awaitingApproval: (activities.get(latest.get(conversation.id)?.id ?? "")?.pendingApprovals ?? 0) > 0,
    ...(coding.has(latest.get(conversation.id)?.id ?? "") ? { codingActivity: coding.get(latest.get(conversation.id)!.id) } : {}),
  })) }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  let title = "", botId = "spark";
  try {
    const body = await request.json().catch(() => ({}));
    if (isPortableFixer() && (body?.codingTask === true || body?.routingSourceConversationId !== undefined)) throw new Error("Portable Fixer does not transfer tasks.");
    title = String(body?.title ?? "").trim();
    botId = getBot(body?.bot_id === undefined ? undefined : String(body.bot_id)).id;
    if (body?.codingTask !== undefined && typeof body.codingTask !== "boolean") throw new Error("Choose whether this is a coding task.");
    if (body?.codingMode !== undefined && (body?.codingTask !== true || !["auto", "manual", "automatic"].includes(body.codingMode))) throw new Error("Choose a valid coding route.");
    if (body?.codingMode === "automatic" && (typeof body.codingWorkerBotId !== "string" || !body.codingWorkerBotId || body.codingWorkerBotId.length > 100)) throw new Error("Provide the selected coding worker.");
    if (body?.codingWorkerBotId !== undefined && body?.codingMode !== "automatic") throw new Error("A selected worker requires automatic coding routing.");
    if (body?.codingSourceConversationId !== undefined && (typeof body.codingSourceConversationId !== "string" || !body.codingSourceConversationId || body.codingSourceConversationId.length > 100)) throw new Error("Choose a source conversation.");
    const codingInput = body?.codingTask === true ? { botId: body.codingSourceBotId, conversationId: body.codingSourceConversationId } : null;
    if (codingInput) {
      if (typeof codingInput.botId !== "string" || !codingInput.botId || codingInput.botId.length > 100) throw new Error("Choose the source bot for this coding task.");
      if (body.routingSourceConversationId !== undefined) throw new Error("Use one conversation routing method.");
      if (body.codingMode === "automatic") automaticCodingConfig(codingInput, body.codingWorkerBotId);
      else assertCodingRoute(codingInput, body.codingMode === "auto");
      if (botId !== codingInput.botId) throw new Error("Keep this coding chat with the bot the user addressed. The selected worker joins the task.");
    } else if (body?.codingSourceConversationId !== undefined || body?.codingSourceBotId !== undefined) throw new Error("Coding provenance requires a coding task.");
    if (body?.routingSourceConversationId !== undefined) assertBotRoutingTransfer({ sourceConversationId: body.routingSourceConversationId, targetBotId: botId });

    // Creation and source-account provenance are one operation. A failed grant
    // recheck must never leave an unbound specialist conversation behind.
    db().exec("BEGIN IMMEDIATE");
    try {
      const conversation = createConversation(title || "New chat", botId);
      const coding = codingInput ? bindCodingRoute(conversation.id, codingInput, body.codingMode === "auto", body.codingMode === "automatic" ? body.codingWorkerBotId : undefined) : undefined;
      if (body?.routingSourceConversationId !== undefined) bindBotRoutingTransfer(body.routingSourceConversationId, conversation.id);
      registerRoutingUsageTarget(body?.jevUsageBatch, conversation.id, body?.codingSourceConversationId ?? body?.routingSourceConversationId);
      db().exec("COMMIT");
      return Response.json({ conversation: { ...conversation, ...(coding ? { coding } : {}) } });
    } catch (error) { db().exec("ROLLBACK"); throw error; }
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
