import { saveModelChoice } from "@/lib/models/modelChoice";
import { sameOriginJson } from "@/lib/security/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try { return Response.json({ choice: saveModelChoice(await request.json()) }, { headers: { "cache-control": "no-store" } }); }
  catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
