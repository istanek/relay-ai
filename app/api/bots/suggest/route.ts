import { judgedSuggestion, routingRoster, suggestBot, type BotRoutingRequest } from "@/lib/botRouting";
import { automaticCodingRoute } from "@/lib/codingIntent";
import { automaticTaskRoute } from "@/lib/taskRouting";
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
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["botId", "message", "hasImages", "conversationId", "checkCoding"].includes(key))
      || typeof body.botId !== "string" || !body.botId || body.botId.length > 100
      || typeof body.message !== "string" || !body.message.trim() || body.message.length > 12000
      || body.hasImages !== undefined && typeof body.hasImages !== "boolean"
      || body.checkCoding !== undefined && typeof body.checkCoding !== "boolean"
      || body.conversationId !== undefined && (typeof body.conversationId !== "string" || !body.conversationId || body.conversationId.length > 100)) {
      return Response.json({ error: "Provide a bot and a bounded message to check for a teammate." }, { status: 400, headers });
    }
    routingRoster(body as BotRoutingRequest); // Invalid identity/provenance is a bad request, not an inference outage.
    if (body.checkCoding === undefined) return Response.json({ checkedBotId: body.botId, ...await automaticTaskRoute(body as BotRoutingRequest, request.signal) }, { headers });
    // Compatibility for older clients that explicitly select their routing mode.
    // The saved coding-team policy is evaluated before general specialist suggestions. Its negative/unclear/outage
    // branch stays in the current chat and never triggers a second Jev request or a conflicting keyword transfer.
    const coding = body.checkCoding === true ? await automaticCodingRoute(body as BotRoutingRequest, request.signal) : { codingChecked: false, coding: null };
    if (coding.codingChecked) return Response.json({ checkedBotId: body.botId, suggestion: null, ...coding }, { headers });
    // Outside automatic coding, preserve the existing advisory specialist workflow.
    const suggestion = suggestBot(body as BotRoutingRequest) ?? await judgedSuggestion(body as BotRoutingRequest, request.signal);
    return Response.json({ checkedBotId: body.botId, suggestion }, { headers });
  } catch (error) {
    return Response.json({ error: error instanceof SyntaxError ? "Expected a JSON body." : error instanceof Error ? error.message : "Could not check the available teammates." }, { status: 400, headers });
  }
}
