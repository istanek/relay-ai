import { sameOriginJson } from "@/lib/http";
import { usesVllm, vllmSettings } from "@/lib/vllmSettings";
import { updateVllmSettings, vllmLog, vllmServerState } from "@/lib/vllmRuntime";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  if (!usesVllm()) return Response.json({ error: "Managed vLLM is available on Linux." }, { status: 404 });
  return Response.json({ settings: vllmSettings(), server: await vllmServerState(), log: vllmLog() }, { headers: { "cache-control": "no-store" } });
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  if (!usesVllm()) return Response.json({ error: "Managed vLLM is available on Linux." }, { status: 404 });
  try {
    const raw = await request.text(); if (raw.length > 80000) throw new Error("Settings are too large.");
    return Response.json({ settings: updateVllmSettings(JSON.parse(raw)) });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 409 }); }
}
