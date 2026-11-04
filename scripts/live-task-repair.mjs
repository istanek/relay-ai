// Ordinary new-scope admission, followed by a real Stop/restart/Continue within
// that new task. The preceding completed task is never rewritten.
// SPARK_LIVE_TEAM_REPAIR=1 SPARK_BUILD_DIR=.next-consolidation node
// scripts/live-task-repair.mjs <stage> <prior-live-team-output> <completed-run-id> <independent-proof.json>
if (!process.argv[5]) throw new Error('A fresh independent real-browser failure proof is required for new-scope repair');
process.env.SPARK_LIVE_NEW_SCOPE_REPAIR = '1';
await import('./live-task-resume.mjs');
