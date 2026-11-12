import { getRun } from "@/lib/storage/db";
import { workspaceBlockers } from "@/lib/tools/toolOperations";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Server-owned blocker metadata is shown only to the local user, never to the model. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!getRun(id)) return Response.json({ error: "No such run." }, { status: 404 });
  try { return Response.json({ blockers: workspaceBlockers(id) }, { headers: { "cache-control": "no-store" } }); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 }); }
}
