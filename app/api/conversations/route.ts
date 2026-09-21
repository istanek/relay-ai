import { createConversation, listConversations, db } from "@/lib/db";
import { getBot } from "@/lib/bots";
import type { RunStatus } from "@/lib/types";
import { assertBotRoutingTransfer, bindBotRoutingTransfer } from "@/lib/botRouting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const active = new Set((db().prepare("SELECT conversation_id FROM runs WHERE status = 'running'").all() as { conversation_id: string }[]).map(row => row.conversation_id));
  const latest = new Map((db().prepare(`SELECT r.conversation_id, r.status, r.ended FROM conversations c JOIN runs r ON r.rowid = (
    SELECT recent.rowid FROM runs recent WHERE recent.conversation_id = c.id ORDER BY recent.started DESC, recent.rowid DESC LIMIT 1
  )`).all() as { conversation_id: string; status: RunStatus; ended: number | null }[]).map(run => [run.conversation_id, run]));
  return Response.json({ conversations: listConversations().map(conversation => ({ ...conversation, running: active.has(conversation.id),
    lastRunStatus: latest.get(conversation.id)?.status, lastRunEnded: latest.get(conversation.id)?.ended ?? null,
  })) }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  let title = "", botId = "spark";
  try {
    const body = await request.json().catch(() => ({}));
    title = String(body?.title ?? "").trim();
    botId = getBot(body?.bot_id === undefined ? undefined : String(body.bot_id)).id;
    if (body?.routingSourceConversationId !== undefined) assertBotRoutingTransfer({ sourceConversationId: body.routingSourceConversationId, targetBotId: botId });

    // Creation and source-account provenance are one operation. A failed grant
    // recheck must never leave an unbound specialist conversation behind.
    db().exec("BEGIN IMMEDIATE");
    try {
      const conversation = createConversation(title || "New chat", botId);
      if (body?.routingSourceConversationId !== undefined) bindBotRoutingTransfer(body.routingSourceConversationId, conversation.id);
      db().exec("COMMIT");
      return Response.json({ conversation });
    } catch (error) { db().exec("ROLLBACK"); throw error; }
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
