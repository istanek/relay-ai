import { diagnosticsReport } from "@/lib/agent/diagnostics";
import { localWindowFacts } from "@/lib/models/localWindowFacts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Read-only, same session perimeter as every other route; the report carries paths, counts and hosts, never credentials. */
export async function GET() {
  try {
    // The local window section is optional: a model file that cannot be read must not hide the rest of the report.
    const local = await localWindowFacts().catch(() => null);
    return Response.json(diagnosticsReport(local), { headers: { "cache-control": "no-store" } });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 }); }
}
