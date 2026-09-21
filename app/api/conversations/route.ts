import { createConversation, listConversations, db } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const active = new Set((db().prepare("SELECT conversation_id FROM runs WHERE status = 'running'").all() as { conversation_id: string }[]).map(row => row.conversation_id));
  return Response.json({ conversations: listConversations().map(conversation => ({ ...conversation, running: active.has(conversation.id) })) });
}

export async function POST(request: Request) {
  let title = "";
  try {
    const body = await request.json().catch(() => ({}));
    title = String(body?.title ?? "").trim();
  } catch {
    // An empty body is fine; it just means an untitled conversation.
  }

  // The model names it after the first reply. Until then it needs something
  // to sit under in the list.
  return Response.json({ conversation: createConversation(title || "New chat") });
}
