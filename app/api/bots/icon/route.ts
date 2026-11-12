import { sameOriginJson } from "@/lib/security/http";
import { imageGenerationConfigured } from "@/lib/tools/imageGeneration";
import { generateBotIcon } from "@/lib/team/botIconGeneration";
import { imageGenerationFailure } from "@/lib/tools/imageGenerationError";
import { log } from "@/lib/platform/log";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const shared = globalThis as typeof globalThis & { sparkBotIconBusy?: boolean };
export async function GET() { return Response.json({ configured: imageGenerationConfigured() }, { headers: { "cache-control": "no-store" } }); }
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Icon generation requires a same-origin JSON request." }, { status: 403 });
  if (shared.sparkBotIconBusy) return Response.json({ error: "Another bot icon is still being generated. Wait for it to finish." }, { status: 409 });
  if (!imageGenerationConfigured()) return Response.json({ error: "Configure and save an image service in Settings > Image generator first." }, { status: 400 });
  shared.sparkBotIconBusy = true;
  const started = Date.now();
  try {
    const invalidDescription = () => Response.json({ error: "Describe the icon in up to 2000 characters.", code: "invalid_description" }, { status: 400 });
    const raw = await request.text(); if (raw.length > 15000) return invalidDescription();
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return invalidDescription(); }
    if (!body || typeof body !== "object" || !("description" in body) || typeof body.description !== "string"
      || !body.description.trim() || body.description.length > 2000) return invalidDescription();
    return Response.json(await generateBotIcon(body.description, request.signal), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const failure = imageGenerationFailure(error);
    const code = request.signal.aborted ? "cancelled" : failure?.code ?? "generation_failed";
    const stage = failure?.stage ?? "preparing_icon";
    const message = request.signal.aborted ? "Icon generation was cancelled."
      : failure?.message ?? "Could not finish preparing the icon. See Diagnostics for the recorded failure.";
    log("warn", "bot-icon.failed", { code, stage, elapsedMs: Date.now() - started, ...(failure?.httpStatus ? { httpStatus: failure.httpStatus } : {}) });
    const status = code === "cancelled" ? 499 : code === "timeout" ? 504 : code === "authentication" ? 401
      : code === "rate_limited" ? 429 : ["configuration", "disabled"].includes(code) ? 400 : 502;
    return Response.json({ error: `${message} Your current icon is unchanged; no automatic retry was made.`, code, stage,
      ...(failure?.httpStatus ? { providerStatus: failure.httpStatus } : {}) }, { status, headers: { "cache-control": "no-store" } });
  } finally { shared.sparkBotIconBusy = false; }
}
