import { releaseReviewedOperations } from "@/lib/toolOperations";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** The user has reviewed an action whose outcome was never confirmed and releases the workspace it reserved. */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  try {
    const released = releaseReviewedOperations(id);
    return Response.json({ released });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 }); }
}
