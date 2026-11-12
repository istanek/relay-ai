import { bots, getBot, saveBot } from "@/lib/team/bots";
import { sameOriginJson } from "@/lib/security/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() { return Response.json({ bots: bots() }, { headers: { "cache-control": "no-store" } }); }
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Bots require a same-origin JSON request." }, { status: 403 });
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected bot details.");
    const bot = saveBot(body.action === "model" ? { ...getBot(String(body.id)), endpoint: body.endpoint, model: body.model } : body);
    return Response.json({ bot, bots: bots() });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
}
