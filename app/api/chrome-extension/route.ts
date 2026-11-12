import { chromeExtensionArchive } from "@/lib/integrations/chromeTab";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET() {
  try {
    const bytes = chromeExtensionArchive();
    if (!bytes) throw new Error("Unavailable");
    return new Response(new Uint8Array(bytes), { headers: { "content-type": "application/zip", "content-disposition": 'attachment; filename="Relay-Chrome-Tab.zip"', "cache-control": "no-store" } });
  } catch { return Response.json({ error: "The Chrome extension download requires the updated desktop app." }, { status: 503 }); }
}
