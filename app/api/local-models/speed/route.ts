import { speedReport } from "@/lib/diagnostics";
import { localServerConnection } from "@/lib/localModelConnection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The running local model's measured speed for Settings > Local models: the medians Diagnostics shows for its
 * recent runs through the Local · llama.cpp connection (runs record that connection's label). null: none measured yet.
 */
export async function GET(request: Request) {
  const model = new URL(request.url).searchParams.get("model") ?? "", connection = localServerConnection();
  const row = model && connection ? speedReport().models.find(item => item.model === model && item.endpoint === connection.label) : undefined;
  return Response.json({ speed: row ? { runs: row.runs, decodeTps: row.decodeTps, ttftMs: row.ttftMs } : null }, { headers: { "cache-control": "no-store" } });
}
