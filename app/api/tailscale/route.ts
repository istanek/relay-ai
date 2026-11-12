import { tailscaleStatus } from "@/lib/models/tailscale";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Read-only; the central HTTP perimeter requires the same local session as other settings. */
export async function GET() {
  return Response.json(await tailscaleStatus(), { headers: { "cache-control": "no-store" } });
}
