import { stopRun } from "@/lib/agent/runs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  try {
    const run = stopRun(id);
    return run ? Response.json({ run }) : Response.json({ error: "No such run." }, { status: 404 });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 }); }
}
