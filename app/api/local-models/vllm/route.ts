import { sameOriginJson } from "@/lib/security/http";
import { usesVllm, vllmSettings } from "@/lib/models/vllmSettings";
import { updateVllmSettings, vllmLog, vllmServerState } from "@/lib/models/vllmRuntime";
import { vllmParserSuggestions } from "@/lib/models/vllmLibrary";
import { vllmDiagnosticFiles } from "@/lib/models/vllmDiagnostics";
import { vllmModelSupport } from "@/lib/models/vllmChannels";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  if (!usesVllm()) return Response.json({ error: "Managed vLLM is available on Linux." }, { status: 404 });
  const settings = vllmSettings();
  return Response.json({ settings, server: await vllmServerState(), log: vllmLog(),
    logFile: vllmDiagnosticFiles()?.log, parserSuggestions: vllmParserSuggestions(settings.models),
    support: vllmModelSupport(settings) }, { headers: { "cache-control": "no-store" } });
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  if (!usesVllm()) return Response.json({ error: "Managed vLLM is available on Linux." }, { status: 404 });
  try {
    const raw = await request.text(); if (raw.length > 80000) throw new Error("Settings are too large.");
    return Response.json({ settings: updateVllmSettings(JSON.parse(raw)) });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 409 }); }
}
