import { recommendedModels } from "@/lib/models/modelRecommendations";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try { return Response.json(await recommendedModels(request.signal, new URL(request.url).searchParams.get("refresh") === "1"), { headers: { "cache-control": "no-store" } }); }
  catch { return Response.json({ error: "Could not check model recommendations. Try again." }, { status: 503, headers: { "cache-control": "no-store" } }); }
}
