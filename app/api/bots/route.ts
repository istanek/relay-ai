import { botHistory, bots, getBot, restoreBotVersion, saveBot } from "@/lib/team/bots";
import { sameOriginJson } from "@/lib/security/http";
import { harnessSettings } from "@/lib/storage/harnessSettings";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
/** The roster, or with ?history=<bot id> the kept versions of that bot's profile, the newest first. */
export async function GET(request?: Request) {
  if (request && new URL(request.url).searchParams.has("jev")) {
    const settings = harnessSettings();
    return Response.json({ enabled: settings.typeSafeEnabled, defaults: {
      start: settings.jevStartChecks, assist: settings.jevAssistance, review: settings.jevAnswerReview,
    } }, { headers });
  }
  const history = request ? new URL(request.url).searchParams.get("history") : null;
  if (history === null) return Response.json({ bots: bots() }, { headers });
  try { return Response.json({ versions: botHistory(history) }, { headers }); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 404, headers }); }
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Bots require a same-origin JSON request." }, { status: 403 });
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected bot details.");
    // A kept version comes back through the same checks as any save, as a new version (lib/team/bots.ts).
    const bot = body.action === "restore" ? restoreBotVersion(Number(body.version))
      : saveBot(body.action === "model" ? { ...getBot(String(body.id)), endpoint: body.endpoint, model: body.model } : body);
    return Response.json({ bot, bots: bots() });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
}
