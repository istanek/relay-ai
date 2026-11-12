import { isPortableFixer, portableStatus, updatePortableVault } from "@/lib/integrations/portableFixer";
import { sameOriginJson } from "@/lib/security/http";
import { db } from "@/lib/storage/db";
import { testPortableConnection } from "@/lib/integrations/portableProbe";
import { stopSharedScreen } from "@/lib/integrations/sharedScreen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
const host = globalThis as typeof globalThis & { __sparkPortableSettingsBusy?: boolean };
class SettingsError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}
function assertIdle() {
  if (db().prepare("SELECT 1 FROM runs WHERE status='running' LIMIT 1").get()) {
    throw new SettingsError("Stop the running task before changing connection or access.", 409);
  }
}
async function readBody(request: Request): Promise<unknown> {
  const max = 128 * 1024;
  const tooLarge = () => new SettingsError("Portable settings request is too large.", 413);
  if (Number(request.headers.get("content-length")) > max) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing request body.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > max) throw tooLarge();
      chunks.push(part.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new Error("Invalid portable settings request."); }
}
export async function GET() {
  if (!isPortableFixer()) return Response.json({ error: "Portable Fixer is not active." }, { status: 404, headers });
  try { return Response.json(portableStatus(), { headers }); }
  catch { return Response.json({ error: "Could not read portable settings. Check profile/portable.json in the portable folder." }, { status: 500, headers }); }
}
export async function POST(request: Request) {
  if (!isPortableFixer()) return Response.json({ error: "Portable Fixer is not active." }, { status: 404, headers });
  if (!sameOriginJson(request)) return Response.json({ error: "Settings require a same-origin JSON request." }, { status: 403, headers });
  if (host.__sparkPortableSettingsBusy) return Response.json({ error: "Another settings change is in progress. Try again shortly." }, { status: 429, headers });
  host.__sparkPortableSettingsBusy = true;
  try {
    const body = await readBody(request);
    assertIdle();
    if (body && typeof body === "object" && !Array.isArray(body) && (body as Record<string, unknown>).action === "test") {
      if (Object.keys(body).length !== 1) throw new Error("Connection tests use only the saved connection. Save changes before testing.");
      return Response.json({ test: await testPortableConnection(request.signal) }, { headers });
    }
    stopSharedScreen();
    return Response.json(await updatePortableVault(body, assertIdle), { headers });
  }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Could not save portable settings." }, { status: error instanceof SettingsError ? error.status : 400, headers }); }
  finally { host.__sparkPortableSettingsBusy = false; }
}
