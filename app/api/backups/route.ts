import { backupDatabase, lastBackupAt, listBackups, restoreDatabase } from "@/lib/dbBackup";
import { hasRunningRun } from "@/lib/db";
import { sameOriginJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The daily copies of the conversations, and the way back to one.
 *
 * Restoring replaces the live database, so it is a POST the user makes deliberately from
 * Settings > Diagnostics, never something that happens on its own. A run in progress blocks it: that run is
 * writing into the file being replaced, and it would keep writing into the handle afterwards.
 */
export async function GET() {
  return Response.json({ backups: listBackups(), lastBackupAt: lastBackupAt() }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  const body = await request.json().catch(() => ({}));
  if (body?.action === "backup") {
    const result = backupDatabase({ force: true });
    return result.status === "failed" ? Response.json({ error: result.reason }, { status: 500 }) : Response.json({ ...result, backups: listBackups(), lastBackupAt: lastBackupAt() });
  }
  if (body?.action === "restore") {
    if (hasRunningRun()) {
      return Response.json({ error: "A run is still working. Stop it before restoring, or its writes would go into the replaced file." }, { status: 409 });
    }
    const result = restoreDatabase(String(body.name ?? ""));
    if (result.status === "failed") return Response.json({ error: result.reason }, { status: 400 });
    return Response.json({ restored: true, replaced: result.replaced, backups: listBackups() });
  }
  return Response.json({ error: "Expected action \"backup\" or \"restore\"." }, { status: 400 });
}
