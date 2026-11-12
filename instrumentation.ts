export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    (await import("./lib/storage/configTransaction")).recoverConfigTransaction();
    const { log } = await import("./lib/platform/log");
    // Warm asynchronous OS birth identity before interactive work, never spawn a
    // synchronous process during the first prompt or recovery polling.
    await (await import("./lib/platform/processOwner")).warmProcessOwner();
    void (await import("./lib/storage/deletionOutbox")).resumeDeletionCleanup();
    (await import("./lib/platform/runtimeHealth")).startRuntimeHealth();
    // This read-only transport reset applies to both profiles.
    const { startWakeWatchdog } = await import("./lib/platform/networkReset");
    startWakeWatchdog();
    if (process.env.SPARK_PORTABLE_FIXER === "1") {
      log("info", "portable.started", { node: process.version, platform: process.platform, arch: process.arch });
      return;
    }
    // Keys first: plain ones move out of config.env and the encrypted ones are decrypted into memory before a scheduled
    // task or a model can need one (lib/security/secretStore.ts). A failure there leaves the keys main.js loaded; it never stops the server.
    try { (await import("./lib/security/secretStore")).loadSecrets(); } catch { log("warn", "secrets.load_failed"); }
    const { startScheduler } = await import("./lib/team/scheduledTasks");
    const { restoreLocalModel } = await import("./lib/models/localModels");
    log("info", "server.started", { node: process.version, platform: process.platform, arch: process.arch, buildDir: process.env.SPARK_BUILD_DIR || ".next", development: process.env.NODE_ENV === "development" });
    void restoreLocalModel();
    startScheduler();
    // Attachment originals nobody sent go after a day, also when nothing is uploaded again (lib/prompt/attachmentFiles.ts).
    const { startPendingUploadSweep } = await import("./lib/prompt/attachmentFiles");
    void startPendingUploadSweep();
  }
}
