import { codingOrchestrationConfig, saveCodingOrchestrationConfig } from "@/lib/team/codingOrchestrationState";
import { sameOriginJson } from "@/lib/security/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET() { return Response.json(codingOrchestrationConfig(), { headers: { "cache-control": "no-store" } }); }
export async function POST(request: Request) {
  try {
    if (!sameOriginJson(request)) return Response.json({ error: "Coding settings require a same-origin JSON request." }, { status: 403 });
    return Response.json(saveCodingOrchestrationConfig(await request.json()), { headers: { "cache-control": "no-store" } });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
}
