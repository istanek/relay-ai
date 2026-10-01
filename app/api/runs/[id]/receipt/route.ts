import { getRun } from "@/lib/db";
import { maskKnownSecrets } from "@/lib/secretValues";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const run = getRun(id);
  if (!run) return Response.json({ error: "No such run." }, { status: 404 });
  if (!run.receipt) return Response.json({ error: "This run has no completed record yet." }, { status: 409 });
  // Include terminal errors even for older saved receipts that predate this field. A downloaded receipt leaves the
  // app, so a key that reached a command line or an error text is removed by value (lib/secretValues.ts).
  return new Response(maskKnownSecrets(JSON.stringify({ run: { id: run.id, started: run.started, ended: run.ended,
    status: run.status, error: run.error, endpoint: run.endpoint, model: run.model },
    receipt: { ...JSON.parse(run.receipt), ...(run.error ? { error: run.error } : {}) } }, null, 2)), {
    headers: { "content-type": "application/json", "content-disposition": `attachment; filename="run-${id.replace(/[^A-Za-z0-9_-]/g, "")}.json"` },
  });
}
