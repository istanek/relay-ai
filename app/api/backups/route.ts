import { BACKUP_REMOVAL_BUSY, backupDatabase, backupRemovalPending, backupRemovalStatus, lastBackupAt, listBackups,
  restoreDatabase } from "@/lib/storage/dbBackup";
import { hasRunningRun } from "@/lib/storage/db";
import { sameOriginJson } from "@/lib/security/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The daily copies of the conversations, and the way back to one.
 *
 * Restoring replaces the live database, so it is a POST the user makes deliberately from
 * Settings > Backup & restore, never something that happens on its own. A run in progress blocks it: that run is
 * writing into the file being replaced, and it would keep writing into the handle afterwards.
 *
 * `removal` is how far taking a deleted chat out of the backups is, which happens in the background
 * (lib/storage/dbBackup.ts requestBackupRemoval): the page that asked follows it here, and Backup & restore shows it.
 */
export async function GET(request?: Request) {
  const { deletionCleanupStatus, resumeDeletionCleanup } = await import("@/lib/storage/deletionOutbox");
  const cleanupId = request ? new URL(request.url).searchParams.get("cleanupId") : null;
  if (cleanupId && !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanupId)) return Response.json({ error: "Invalid cleanup identity." }, { status: 400 });
  void resumeDeletionCleanup();
  return Response.json({ backups: listBackups(), lastBackupAt: lastBackupAt(), removal: backupRemovalStatus(), cleanup: deletionCleanupStatus(cleanupId) }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  const body = await request.json().catch(() => ({}));
  // Both wait while a deleted chat is being taken out of the backups: the copy would be skipped, the restore refused.
  if (backupRemovalPending()) return Response.json({ error: BACKUP_REMOVAL_BUSY }, { status: 409 });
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
