import { judgedSuggestion, routingRoster, suggestBot, type BotRoutingRequest } from "@/lib/team/botRouting";
import { automaticCodingRoute } from "@/lib/team/codingIntent";
import { automaticTaskRoute } from "@/lib/team/taskRouting";
import { sameOriginJson } from "@/lib/security/http";
import { withRoutingUsageBatch } from "@/lib/review/jevRoutingUsage";

import { hasSelectedSharedScreen } from "@/lib/integrations/sharedScreen";
import { chromeReadRequested } from "@/lib/integrations/chromeAuto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Bot suggestions require a same-origin JSON request." }, { status: 403, headers });
  try {
    const raw = await request.text();
    if (raw.length > 24000) return Response.json({ error: "This request is too large for a bot suggestion." }, { status: 413, headers });
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["botId", "message", "hasImages", "conversationId", "checkCoding", "endpoint", "model"].includes(key))
      || typeof body.botId !== "string" || !body.botId || body.botId.length > 100
      || typeof body.message !== "string" || !body.message.trim() || body.message.length > 12000
      || body.hasImages !== undefined && typeof body.hasImages !== "boolean"
      || body.checkCoding !== undefined && typeof body.checkCoding !== "boolean"
      || body.endpoint !== undefined && (typeof body.endpoint !== "string" || !body.endpoint || body.endpoint.length > 100)
      || body.model !== undefined && (typeof body.model !== "string" || !body.model || body.model.length > 300)
      || body.conversationId !== undefined && (typeof body.conversationId !== "string" || !body.conversationId || body.conversationId.length > 100)) {
      return Response.json({ error: "Provide a bot and a bounded message to check for a teammate." }, { status: 400, headers });
    }
    routingRoster(body as BotRoutingRequest); // Invalid identity/provenance is a bad request, not an inference outage.
    if (hasSelectedSharedScreen(body.conversationId, body.botId)) return Response.json({ checkedBotId: body.botId, automatic: true, suggestion: null, coding: null, notice: "Screen sharing keeps this task with the current bot. Stop sharing before transferring to another bot." }, { headers });
    if (!body.hasImages && chromeReadRequested(body.message, body.conversationId, body.botId)) return Response.json({ checkedBotId: body.botId, automatic: true, suggestion: null, coding: null, notice: "The current Chrome page stays with this bot for inspection." }, { headers });
    const result = await withRoutingUsageBatch(body as BotRoutingRequest, async () => {
      if (body.checkCoding === undefined) return automaticTaskRoute(body as BotRoutingRequest, request.signal);
      // Compatibility for older clients that explicitly select their routing mode.
      // The saved coding-team policy is evaluated before general specialist suggestions. Its negative/unclear/outage
      // branch stays in the current chat and never triggers a second Jev request or a conflicting keyword transfer.
      const coding = body.checkCoding === true ? await automaticCodingRoute(body as BotRoutingRequest, request.signal) : { codingChecked: false, coding: null };
      if (coding.codingChecked) return { suggestion: null, ...coding };
      // Outside automatic coding, preserve the existing advisory specialist workflow.
      const suggestion = suggestBot(body as BotRoutingRequest) ?? await judgedSuggestion(body as BotRoutingRequest, request.signal);
      return { suggestion };
    });
    return Response.json({ checkedBotId: body.botId, ...result }, { headers });
  } catch (error) {
    return Response.json({ error: error instanceof SyntaxError ? "Expected a JSON body." : error instanceof Error ? error.message : "Could not check the available teammates." }, { status: 400, headers });
  }
}
