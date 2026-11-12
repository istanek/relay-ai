import { sameOriginJson } from "@/lib/security/http";
import { exportBotBundle, importBotBundle, previewBotImport, transferDestinations } from "@/lib/team/botTransfer";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
export async function GET() { return Response.json(transferDestinations(), { headers }); }
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Transfer requires a same-origin JSON request." }, { status: 403 });
  try {
    const text = await request.text(); if (text.length > 12 * 1024 * 1024) throw new Error("Configuration file is too large (maximum 12 MiB).");
    const body = JSON.parse(text);
    if (body?.action === "export") return Response.json(exportBotBundle(), { headers: { ...headers, "content-disposition": 'attachment; filename="spark-bots.json"' } });
    if (body?.action === "preview") return Response.json(await previewBotImport(body.bundle, body.options, request.signal), { headers });
    if (body?.action === "import" && typeof body.token === "string" && body.confirm === true) return Response.json(await importBotBundle(body.token, request.signal), { headers });
    throw new Error("Choose export, check compatibility, or confirm an import preview.");
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Could not transfer configuration." }, { status: 400, headers }); }
}
