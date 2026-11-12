import { resolveConnectionDraft } from "@/lib/models/connections";
import { listModels } from "@/lib/models/modelDiscovery";
import { sameOriginJson } from "@/lib/security/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected a same-origin JSON request." }, { status: 403 });
  try {
    const endpoint = resolveConnectionDraft(await request.json());
    const result = await listModels(endpoint);
    return Response.json({ models: result.models, error: result.error }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Connection test failed." }, { status: 400 }); }
}
