import type { BackupRemovalStatus } from "../storage/dbBackup";

export type DeletionCleanupSnapshot = { cleanup?: { id?: string; pending: boolean; error?: string }; removal?: BackupRemovalStatus };
export type DeletionCleanupProgress = { phase: "cleanup" | "backups"; checked?: number; total?: number; error?: string };
type Outcome = DeletionCleanupProgress & { state: "done" | "pending" };
type Options = { cleanupId?: string; backupJob?: number; progress: (state: DeletionCleanupProgress) => void;
  read?: (signal: AbortSignal) => Promise<DeletionCleanupSnapshot>; wait?: (ms: number) => Promise<void>;
  maxPolls?: number; intervalMs?: number; requestTimeoutMs?: number };
const pendingReason = "Cleanup is not yet confirmed. The app will retry; check Settings › Backup & restore.";

/** Each deletion owns its notice. A late response or completion timer from an
 * older deletion cannot replace the newer deletion's progress or failure. */
export function createDeletionCleanupWatcher() {
  let active: AbortController | undefined;
  return {
    cancel() { active?.abort(); active = undefined; },
    async watch(options: Options): Promise<Outcome & { isCurrent: () => boolean }> {
      active?.abort(); const controller = new AbortController(); active = controller;
      const isCurrent = () => active === controller && !controller.signal.aborted;
      const read = options.read ?? (async signal => {
        const response = await fetch(`/api/backups${options.cleanupId ? `?cleanupId=${encodeURIComponent(options.cleanupId)}` : ""}`, { cache: "no-store", signal });
        if (!response.ok) throw new Error("Could not check saved-copy cleanup.");
        return await response.json() as DeletionCleanupSnapshot;
      });
      const wait = options.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
      let latest: DeletionCleanupProgress = { phase: options.cleanupId ? "cleanup" : "backups" };
      for (let attempt = 0; attempt < (options.maxPolls ?? 30) && isCurrent(); attempt++) {
        const request = new AbortController();
        const signal = AbortSignal.any([controller.signal, request.signal]);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          // Bound even a fetch/body reader that does not settle promptly on abort.
          const snapshot = await Promise.race([read(signal), new Promise<never>((_, reject) => {
            timer = setTimeout(() => { request.abort(); reject(new Error("Cleanup status timed out.")); }, options.requestTimeoutMs ?? 3000);
          })]);
          if (!isCurrent()) break;
          if (options.cleanupId && (snapshot.cleanup?.id !== options.cleanupId || typeof snapshot.cleanup.pending !== "boolean")) throw new Error("Cleanup status could not be matched to this deletion.");
          if (options.cleanupId && snapshot.cleanup?.pending) latest = { phase: "cleanup", error: snapshot.cleanup.error };
          else if (options.backupJob !== undefined) {
            const removal = snapshot.removal, job = options.backupJob;
            if (!removal || removal.requested < job) return { state: "pending", phase: "backups", error: pendingReason, isCurrent };
            const completed = [...removal.passes].reverse().find(item => item.upTo >= job && item.upTo <= removal.done);
            if (removal.done >= job && completed && !completed.failed.length) return { state: "done", phase: "backups", isCurrent };
            const pass = [...removal.passes].reverse().find(item => item.upTo >= job);
            latest = { phase: "backups", ...(removal.running ?? {}), ...(pass?.failed.length ? { error: `${pass.failed.length} backup${pass.failed.length === 1 ? "" : "s"} could not be rewritten and may still hold this chat. The app will retry; check Settings › Backup & restore.` } : {}) };
          } else return { state: "done", phase: "cleanup", isCurrent };
        } catch { if (isCurrent()) latest = { ...latest, error: latest.error || pendingReason }; }
        finally { clearTimeout(timer); }
        if (isCurrent()) options.progress(latest);
        if (isCurrent() && attempt + 1 < (options.maxPolls ?? 30)) await wait(options.intervalMs ?? 1000);
      }
      return { ...latest, state: "pending", error: latest.error || pendingReason, isCurrent };
    },
  };
}
