import { teamActivitySnapshot } from "@/lib/team/teamActivitySnapshot";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const activity = teamActivitySnapshot(id);
  return Response.json(activity || { error: "No such run." }, { status: activity ? 200 : 404, headers: { "cache-control": "no-store" } });
}
