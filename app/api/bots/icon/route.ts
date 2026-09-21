import { sameOriginJson } from "@/lib/http";
import { imageGenerationConfigured } from "@/lib/imageGeneration";
import { generateBotIcon } from "@/lib/botIconGeneration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const shared = globalThis as typeof globalThis & { sparkBotIconBusy?: boolean };
export async function GET() { return Response.json({ configured: imageGenerationConfigured() }, { headers: { "cache-control": "no-store" } }); }
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Icon generation requires a same-origin JSON request." }, { status: 403 });
  if (shared.sparkBotIconBusy) return Response.json({ error: "Another bot icon is still being generated. Wait for it to finish." }, { status: 409 });
  if (!imageGenerationConfigured()) return Response.json({ error: "Configure and save an image service in Settings > Image generator first." }, { status: 400 });
  shared.sparkBotIconBusy = true;
  try {
    const raw = await request.text(); if (raw.length > 15000) throw new Error("Invalid icon description.");
    const body = JSON.parse(raw);
    return Response.json(await generateBotIcon(body?.description, request.signal), { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not generate the icon. Check the image service and description. Your current icon is unchanged; retry only when you want another generation." }, { status: request.signal.aborted ? 499 : 400 });
  } finally { shared.sparkBotIconBusy = false; }
}
