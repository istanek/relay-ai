import { diagnosticsReport } from "@/lib/diagnostics";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Read-only, same session perimeter as every other route; the report carries paths, counts and hosts, never credentials. */
export async function GET() {
  try { return Response.json(diagnosticsReport(), { headers: { "cache-control": "no-store" } }); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 }); }
}
