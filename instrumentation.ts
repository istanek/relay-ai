export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { startScheduler } = await import("./lib/scheduledTasks");
    const { restoreLocalModel } = await import("./lib/localModels");
    void restoreLocalModel();
    startScheduler();
  }
}
