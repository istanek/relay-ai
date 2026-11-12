import { sameOriginJson } from "@/lib/security/http";
import { isPortableFixer } from "@/lib/integrations/portableFixer";
import { createPortableExportProfile, PortableExportBodyTooLarge, readPortableExportBody,
  validPortableExportSelection } from "@/lib/integrations/portableExportConnection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
type ExportJob = { id: string; state: "copying" | "complete" | "failed" | "cancelled";
  completedBytes: number; totalBytes: number; outputPath?: string; error?: string };
type ExportStatus = { available: boolean; architecture: string; appVersion?: string; reason?: string; job?: ExportJob };
type DesktopExport = {
  status(): Promise<ExportStatus>;
  pickDestination(): Promise<{ cancelled: true } | { token: string; path: string }>;
  start(input: { destinationToken: string; profile: Awaited<ReturnType<typeof createPortableExportProfile>> }): Promise<ExportStatus>;
  cancel(input: { jobId: string }): Promise<ExportStatus>;
};
const host = globalThis as typeof globalThis & { __sparkPortableAppExport?: DesktopExport; __sparkPortableExportBusy?: boolean };
const error = (message: string, status: number) => Response.json({ error: message }, { status, headers });
const unavailable = (): ExportStatus => ({ available: false, architecture: process.arch,
  reason: "Full Fixer export is available in the Windows desktop release of Relay AI." });
const exactKeys = (body: Record<string, unknown>, keys: string[]) => Object.keys(body).length === keys.length && keys.every(key => Object.hasOwn(body, key));
const token = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(value);

export async function GET() {
  if (isPortableFixer()) return error("App export is available in Relay AI.", 404);
  try { return Response.json(await host.__sparkPortableAppExport?.status() ?? unavailable(), { headers }); }
  catch { return error("Could not check Fixer export availability.", 500); }
}

export async function POST(request: Request) {
  if (isPortableFixer()) return error("App export is available in Relay AI.", 404);
  if (!sameOriginJson(request)) return error("App export requires a same-origin JSON request.", 403);
  let value: unknown;
  try { value = await readPortableExportBody(request); }
  catch (failure) { return error(failure instanceof PortableExportBodyTooLarge ? "App export request is too large." : "Invalid app export request.", failure instanceof PortableExportBodyTooLarge ? 413 : 400); }
  if (!value || typeof value !== "object" || Array.isArray(value)) return error("Invalid app export request.", 400);
  const body = value as Record<string, unknown>;
  const bridge = host.__sparkPortableAppExport;
  if (!bridge) return error(unavailable().reason!, 503);
  if (body.action === "pick" && exactKeys(body, ["action"])) {
    try { return Response.json(await bridge.pickDestination(), { headers }); }
    catch { return error("Could not choose the export folder. Try again from the desktop app.", 400); }
  }
  if (body.action === "cancel" && exactKeys(body, ["action", "jobId"]) && token(body.jobId)) {
    try { return Response.json(await bridge.cancel({ jobId: body.jobId }), { headers }); }
    catch { return error("Could not cancel this export. Refresh its progress and try again.", 400); }
  }
  if (body.action !== "start" || !exactKeys(body, ["action", "destinationToken", "endpointId", "model", "password"]) ||
    !token(body.destinationToken) || !validPortableExportSelection(body)) {
    return error("Choose a destination, saved connection and model, and enter a valid export password.", 400);
  }
  if (host.__sparkPortableExportBusy) return error("Another connection export is in progress. Try again shortly.", 429);
  host.__sparkPortableExportBusy = true;
  try {
    const status = await bridge.status();
    if (!status.available) return error("This desktop installation is not ready to export Fixer.", 503);
    if (status.job?.state === "copying") return error("A Fixer export is already in progress.", 409);
    const profile = await createPortableExportProfile(body);
    // Neither the plaintext key nor password crosses the desktop copying bridge.
    return Response.json(await bridge.start({ destinationToken: body.destinationToken, profile }), { status: 202, headers });
  } catch {
    // Native/provider exceptions can contain arbitrary paths or credentials. Status owns safe copy errors.
    return error("Could not start Fixer export. Check the saved connection, choose the folder again, and retry.", 400);
  } finally { host.__sparkPortableExportBusy = false; }
}
