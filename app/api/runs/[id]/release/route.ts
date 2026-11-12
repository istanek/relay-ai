import { releaseReviewedOperations } from "@/lib/tools/toolOperations";
import { getRun } from "@/lib/storage/db";
import { activeRun } from "@/lib/agent/runs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** The user has reviewed an action whose outcome was never confirmed and releases the workspace it reserved. */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  try {
    const run = getRun(id);
    if (!run) return Response.json({ error: "No such run." }, { status: 404 });
    if (run.status === "running" || activeRun(run.conversation_id)?.id === id) {
      return Response.json({ error: "Stop the running agent and wait for it to finish before reviewing and releasing its actions." }, { status: 409 });
    }
    const released = releaseReviewedOperations(id);
    return Response.json({ released });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 }); }
}
