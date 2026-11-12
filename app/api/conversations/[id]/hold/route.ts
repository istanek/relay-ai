import { getConversation, getConversationDelegation } from "@/lib/storage/db";
import { holdDeletion, releaseDeletion } from "@/lib/storage/heldDeletions";
import { chatDeleteQuery } from "@/lib/storage/undoableDelete";
import { DELETE as deleteConversationRoute } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/**
 * The page holds this chat's deletion back for Undo (lib/storage/undoableDelete.ts) and sends the DELETE itself when the time is
 * up. Until then the server knows of it too, and deletes it at shutdown if the app quits first (lib/storage/heldDeletions.ts):
 * the keepalive DELETE of a closing desktop window arrives without its session and is refused. forget=1 and backups=1
 * as on DELETE; a hold sent again with a changed choice (the Undo toast) replaces the one before.
 */
export async function POST(request: Request, context: Context) {
  const { id } = await context.params;
  if (!getConversation(id)) return Response.json({ error: "No such conversation." }, { status: 404 });
  if (getConversationDelegation(id)) return Response.json({ error: "Delegated worker chats are read-only. Manage this chat from its parent." }, { status: 409 });
  const choice = new URL(request.url).searchParams;
  const query = chatDeleteQuery({ forget: choice.get("forget") === "1", backups: choice.get("backups") === "1" });
  // The chat's own DELETE, with every check it makes: a run still going or an operation with an unknown outcome keeps it.
  holdDeletion(id, () => deleteConversationRoute(new Request(`http://localhost/api/conversations/${encodeURIComponent(id)}${query}`, { method: "DELETE" }), { params: Promise.resolve({ id }) }));
  return Response.json({ held: true }, { headers: { "cache-control": "no-store" } });
}

/** Undo. */
export async function DELETE(_request: Request, context: Context) {
  const { id } = await context.params;
  releaseDeletion(id);
  return Response.json({ held: false }, { headers: { "cache-control": "no-store" } });
}
