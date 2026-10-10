import { judgedSuggestion, suggestBot, type BotRoutingRequest } from "@/lib/botRouting";
import { sameOriginJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Bot suggestions require a same-origin JSON request." }, { status: 403, headers });
  try {
    const raw = await request.text();
    if (raw.length > 24000) return Response.json({ error: "This request is too large for a bot suggestion." }, { status: 413, headers });
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["botId", "message", "hasImages", "conversationId"].includes(key))
      || typeof body.botId !== "string" || !body.botId || body.botId.length > 100
      || typeof body.message !== "string" || !body.message.trim() || body.message.length > 12000
      || body.hasImages !== undefined && typeof body.hasImages !== "boolean"
      || body.conversationId !== undefined && (typeof body.conversationId !== "string" || !body.conversationId || body.conversationId.length > 100)) {
      return Response.json({ error: "Provide a bot and a bounded message to check for a teammate." }, { status: 400, headers });
    }
    // The words first, because they are free and deterministic; the reviewer only where they said nothing.
    const suggestion = suggestBot(body as BotRoutingRequest) ?? await judgedSuggestion(body as BotRoutingRequest, request.signal);
    return Response.json({ checkedBotId: body.botId, suggestion }, { headers });
  } catch (error) {
    return Response.json({ error: error instanceof SyntaxError ? "Expected a JSON body." : error instanceof Error ? error.message : "Could not check the available teammates." }, { status: 400, headers });
  }
}
