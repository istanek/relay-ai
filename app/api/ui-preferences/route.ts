import { uiPreferences, saveUiPreferences } from "@/lib/storage/uiPreferences";
import { sameOriginJson } from "@/lib/security/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  return Response.json({ preferences: uiPreferences() }, { headers: { "cache-control": "no-store" } });
}
export async function PATCH(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try { return Response.json({ preferences: saveUiPreferences(await request.json()) }); }
  catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
