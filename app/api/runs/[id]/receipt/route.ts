import { getRun } from "@/lib/storage/db";
import { maskKnownSecrets } from "@/lib/security/secretValues";
import { recoverWorkspaceWriters } from "@/lib/tools/toolOperations";
import { buildRunExport } from "@/lib/storage/runExport";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const run = getRun(id);
  if (!run) return Response.json({ error: "No such run." }, { status: 404 });
  if (!run.receipt) return Response.json({ error: "This run has no completed record yet." }, { status: 409 });
  recoverWorkspaceWriters();
  return new Response(maskKnownSecrets(JSON.stringify(buildRunExport(run))), {
    headers: { "content-type": "application/json", "cache-control": "no-store", "content-disposition": `attachment; filename="run-${id.replace(/[^A-Za-z0-9_-]/g, "")}.json"` },
  });
}
