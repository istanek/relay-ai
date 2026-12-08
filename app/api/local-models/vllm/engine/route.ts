import { sameOriginJson } from "@/lib/security/http";
import { usesVllm } from "@/lib/models/vllmSettings";
import { planVllmUpdate, startVllmNightly, startVllmUpdate, switchVllmChannel, vllmEngineStatus } from "@/lib/models/vllmEngine";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
export async function GET(request: Request) {
  if (!usesVllm()) return Response.json({ error: "Managed vLLM is available on Linux." }, { status: 404 });
  try {
    const checkLatest = new URL(request.url).searchParams.get("latest") === "1";
    return Response.json(await vllmEngineStatus({ checkLatest }), { headers });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 409, headers }); }
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  if (!usesVllm()) return Response.json({ error: "Managed vLLM is available on Linux." }, { status: 404 });
  try {
    const raw = await request.text(); if (raw.length > 1000) throw new Error("Request is too large.");
    const body = JSON.parse(raw) as { action?: unknown; version?: unknown; channel?: unknown };
    if (body.action === "plan") return Response.json({ plan: await planVllmUpdate(body.version) }, { headers });
    if (body.action === "update") return Response.json({ job: await startVllmUpdate(body.version) }, { headers });
    if (body.action === "nightly") return Response.json({ job: await startVllmNightly(body.version) }, { headers });
    if (body.action === "use") return Response.json({ settings: switchVllmChannel(body.channel) }, { headers });
    throw new Error("Unknown vLLM engine action.");
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 409, headers }); }
}
