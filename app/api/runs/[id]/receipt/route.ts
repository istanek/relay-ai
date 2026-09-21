import { getRun } from "@/lib/db";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const run = getRun(id);
  if (!run) return Response.json({ error: "No such run." }, { status: 404 });
  if (!run.receipt) return Response.json({ error: "This run has no completed record yet." }, { status: 409 });
  return new Response(JSON.stringify({ run: { id: run.id, started: run.started, ended: run.ended }, receipt: JSON.parse(run.receipt) }, null, 2), {
    headers: { "content-type": "application/json", "content-disposition": `attachment; filename="run-${id.replace(/[^A-Za-z0-9_-]/g, "")}.json"` },
  });
}
