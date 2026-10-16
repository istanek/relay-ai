import { isPortableFixer, portableStatus } from "@/lib/portableFixer";
import { getConversation } from "@/lib/db";
import { sameOriginJson } from "@/lib/http";
import { screenPicker, startSharedScreen, stopSharedScreen, updateSharedScreen } from "@/lib/sharedScreen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
export async function POST(request: Request) {
  if (!isPortableFixer()) return Response.json({ error: "Fixer is not active." }, { status: 404, headers });
  if (!sameOriginJson(request)) return Response.json({ error: "Screen sharing requires the app session." }, { status: 403, headers });
  try {
    const reader = request.body?.getReader();
    if (!reader) throw new Error("Missing screen request.");
    const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 2_010_000) throw new Error("Screen frame is too large."); chunks.push(part.value); } }
    finally { await reader.cancel().catch(() => {}); }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body?.action === "stop") { stopSharedScreen(typeof body.id === "string" ? body.id : undefined); return Response.json({ stopped: true }, { headers }); }
    const config = portableStatus();
    if (!config.configured) throw new Error("Unlock and configure Fixer first.");
    const picker = screenPicker();
    if (!picker) throw new Error("Screen sharing requires the updated desktop Fixer. Export it again from Relay AI.");
    if (body?.action === "sources") return Response.json({ sources: await picker.sources() }, { headers });
    if (body?.action === "select" && typeof body.sourceId === "string") { picker.select(body.sourceId); return Response.json({ selected: true }, { headers }); }
    const conversation = typeof body?.conversationId === "string" && getConversation(body.conversationId);
    if (!conversation || conversation.bot_id !== config.bot.id) throw new Error("Choose a chat belonging to Fixer.");
    if (body.action === "start" && typeof body.source === "string") return Response.json({ id: startSharedScreen(conversation.id, body.source) }, { headers });
    if (body.action === "frame" && typeof body.id === "string") {
      updateSharedScreen(body.id, conversation.id, body.data);
      return Response.json({ updated: true }, { headers });
    }
    throw new Error("Unknown screen action.");
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Screen sharing failed." }, { status: 400, headers }); }
}
