export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { log } = await import("./lib/log");
    const { startScheduler } = await import("./lib/scheduledTasks");
    const { restoreLocalModel } = await import("./lib/localModels");
    log("info", "server.started", { node: process.version, platform: process.platform, arch: process.arch, buildDir: process.env.SPARK_BUILD_DIR || ".next", development: process.env.NODE_ENV === "development" });
    void restoreLocalModel();
    startScheduler();
    // Attachment originals nobody sent go after a day, also when nothing is uploaded again (lib/attachmentFiles.ts).
    const { startPendingUploadSweep } = await import("./lib/attachmentFiles");
    void startPendingUploadSweep();
    // Replaces the fetch transport after sleep; also installs the hook electron/main.js calls on powerMonitor 'resume'.
    const { startWakeWatchdog } = await import("./lib/networkReset");
    startWakeWatchdog();
  }
}
