import { remoteControlConfig, remoteControlPublicConfig, rotateRemoteToken, saveRemoteControlConfig } from "@/lib/remoteControlSettings";
import { remoteControlState, syncRemoteControlServer } from "@/lib/remoteControlServer";
import { bots } from "@/lib/bots";
import { readConfig } from "@/lib/provider";
import { sameOriginJson } from "@/lib/http";
import { isPortableFixer } from "@/lib/portableFixer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  if (isPortableFixer()) return Response.json({ error: "Unavailable in Portable Fixer." }, { status: 404 });
  return Response.json({ config: remoteControlPublicConfig(), runtime: remoteControlState(),
    bots: bots().filter(b => !b.computerAccess).map(b => ({ id: b.id, name: b.name })),
    connections: readConfig().endpoints.map(e => ({ id: e.id, label: e.label, model: e.model || "" })) }, { headers: { "cache-control": "no-store" } });
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Remote settings require a same-origin JSON request." }, { status: 403 });
  try {
    const body = await request.json();
    let token: string | undefined;
    if (body.action === "rotate_token") token = rotateRemoteToken(body.revision);
    else if (body.action === "disable") saveRemoteControlConfig({ ...remoteControlConfig(), revision: body.revision, enabled: false });
    else if (body.action === "save") saveRemoteControlConfig(body.config);
    else throw new Error("Unknown remote settings action.");
    await syncRemoteControlServer();
    const data = await (await GET()).json();
    return Response.json({ ...data, ...(token ? { token } : {}) }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Could not save remote settings." }, { status: 400 }); }
}
