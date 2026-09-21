import { getRun } from "@/lib/db";
import { delegatedRuns, workerResult } from "@/lib/delegation";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!getRun(id)) return Response.json({ error: "No such run." }, { status: 404 });
  return Response.json({ workers: delegatedRuns(id).map(run => ({ ...run, answer: workerResult(run.id).slice(0, 20000) })) }, { headers: { "cache-control": "no-store" } });
}
