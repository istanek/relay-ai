import { claimLeftovers, interruptStep, queueMessage, queuedMessages, removeQueuedMessage } from "@/lib/steering";
import { sameOriginJson } from "@/lib/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Messages waiting for the running agent of a conversation. */
export async function GET(request: Request) {
  const conversationId = new URL(request.url).searchParams.get("conversationId") ?? "";
  return Response.json({ queued: conversationId ? queuedMessages(conversationId).map(({ id, runId, content, created }) => ({ id, runId, content, created })) : [] }, { headers: { "cache-control": "no-store" } });
}

/** queue: add a message for the running agent · interrupt: stop the current step so it arrives now · remove: withdraw one before delivery · claim: take what a finished run did not deliver. */
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Queued messages require a same-origin JSON request." }, { status: 403 });
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return Response.json({ error: "Expected a JSON body." }, { status: 400 }); }
  const conversationId = typeof body?.conversationId === "string" ? body.conversationId : "";
  if (!conversationId) return Response.json({ error: "Choose a conversation." }, { status: 400 });
  try {
    if (body.action === "queue") {
      const item = queueMessage(conversationId, String(body.runId ?? ""), String(body.content ?? ""));
      return Response.json({ queued: { id: item.id, runId: item.runId, content: item.content, created: item.created } });
    }
    if (body.action === "interrupt") return Response.json({ interrupted: interruptStep(conversationId, String(body.runId ?? "")) });
    if (body.action === "remove") return Response.json({ removed: removeQueuedMessage(conversationId, String(body.id ?? "")) });
    if (body.action === "claim") {
      const { items, runStatus } = claimLeftovers(conversationId);
      return Response.json({ items: items.map(({ id, content }) => ({ id, content })), runStatus });
    }
    return Response.json({ error: "Unknown queue action." }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 });
  }
}
