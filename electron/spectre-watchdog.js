// Runs independently, reads only bounded task activity metadata and executes no actions.
import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let timer, logPath, lastReply = 0, lastTick = 0, sequence = 0, stalled = false, paused = false, stopping = false, awaiting = false;
let database, databasePath, nextObservation = 0, observationFailed = false, previous = new Map(), limited = false;
let observationPending = false;
const now = () => Number(process.hrtime.bigint() / 1000000n);
function record(event, durationMs, details = {}) {
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    try { if (statSync(logPath).size > 1024 * 1024) writeFileSync(logPath, '', { mode: 0o600 }); } catch { /* New file. */ }
    appendFileSync(logPath, JSON.stringify({ timestamp: new Date().toISOString(), event, durationMs, ...details }) + '\n', { mode: 0o600 });
  } catch { /* Monitoring must not terminate the application. */ }
}
function observe() {
  if (!databasePath) return;
  try {
    if (!database) { database = new DatabaseSync(databasePath, { readOnly: true }); database.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=200'); }
    const rows = database.prepare(`SELECT r.id,r.status,r.cancel_requested,a.phase,a.last_evidence,a.stalled_steps,
      EXISTS(SELECT 1 FROM task_approvals p WHERE p.run_id=r.id AND p.state='pending' AND p.expires>?) AS waiting
      FROM runs r LEFT JOIN run_activity a ON a.run_id=r.id WHERE r.status='running' OR r.ended>=?
      ORDER BY (r.status='running') DESC,r.started DESC,r.id LIMIT 101`).all(Date.now(), Date.now() - 30000);
    if (observationFailed) { observationFailed = false; record('activity_available', 0); }
    const truncated = rows.length > 100;
    if (truncated !== limited) { limited = truncated; record('activity_coverage', 0, { limited }); }
    const current = new Map(), runs = [];
    for (const row of rows.slice(0, 100)) {
      if (typeof row.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(row.id)) continue;
      const phase = ['preparing', 'model_wait', 'model_output', 'step', 'between_steps', 'finishing'].includes(row.phase) ? row.phase : null;
      const status = ['running', 'completed', 'stopped', 'failed', 'interrupted', 'budget_exhausted', 'needs_review'].includes(row.status) ? row.status : 'unknown';
      const state = { status, phase, lastEvidenceAt: Number.isSafeInteger(row.last_evidence) ? row.last_evidence : null,
        stalledSteps: Number.isSafeInteger(row.stalled_steps) ? Math.max(0, Math.min(100000, row.stalled_steps)) : 0,
        stopping: row.cancel_requested !== null, waitingForApproval: row.waiting === 1 };
      const serialized = JSON.stringify(state); current.set(row.id, serialized);
      runs.push({ runId: row.id, ...state });
      if (previous.get(row.id) !== serialized) record('run_activity', 0, { runId: row.id, ...state });
    }
    for (const runId of previous.keys()) if (!current.has(runId)) record('run_no_longer_observed', 0, { runId });
    previous = current;
    if (!observationPending) { observationPending = true; send({ type: 'activity_snapshot', checkedAt: Date.now(), available: true, limited, runs }); }
  } catch {
    if (!observationFailed) { observationFailed = true; record('activity_unavailable', 0); }
    if (!observationPending) { observationPending = true; send({ type: 'activity_snapshot', checkedAt: Date.now(), available: false, limited: false, runs: [] }); }
  }
}
function send(message) { if (process.connected) try { process.send(message, () => {}); } catch { /* Parent is exiting. */ } }
process.on('disconnect', () => {
  // An IPC disconnect proves the parent went away, not why it exited.
  if (!stopping && logPath) record('parent_disconnected', 0);
  clearInterval(timer); try { database?.close(); } catch { /* Parent is gone. */ } process.exit(0);
});
process.on('message', message => {
  if (message?.type === 'stop') { stopping = true; clearInterval(timer); try { database?.close(); } catch { /* Closing. */ } process.disconnect(); return; }
  if (message?.type === 'pause') { paused = true; return; }
  if (message?.type === 'resume') { paused = false; lastReply = lastTick = now(); stalled = false; return; }
  if (message?.type === 'activity_ack') { observationPending = false; return; }
  if (message?.type === 'pong' && Number.isSafeInteger(message.sequence)) {
    const at = now(), duration = Math.max(0, at - lastReply);
    lastReply = at; awaiting = false;
    if (stalled) { stalled = false; record('responsive', duration); send({ type: 'responsive', durationMs: duration }); }
    return;
  }
  if (message?.type !== 'start' || timer || typeof message.logPath !== 'string') return;
  const interval = Math.max(100, Math.min(5000, Number(message.intervalMs) || 2000));
  const threshold = Math.max(interval * 3, Number(message.thresholdMs) || 20000);
  const observationInterval = Math.max(100, Math.min(60000, Number(message.observationIntervalMs) || 10000));
  logPath = message.logPath; lastReply = lastTick = now();
  if (typeof message.databasePath === 'string' && message.databasePath && message.databasePath !== ':memory:') {
    databasePath = message.databasePath;
  }
  timer = setInterval(() => {
    const at = now(), tickGap = at - lastTick; lastTick = at;
    // A sleeping or descheduled watchdog has no evidence that the app froze.
    if (paused || tickGap > threshold) { lastReply = at; return; }
    if (at >= nextObservation) { nextObservation = at + observationInterval; observe(); }
    const duration = at - lastReply;
    if (!stalled && duration >= threshold) { stalled = true; record('unresponsive', duration); send({ type: 'unresponsive', durationMs: duration }); }
    if (!awaiting) { awaiting = true; send({ type: 'ping', sequence: ++sequence }); }
  }, interval);
});
