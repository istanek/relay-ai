// Runs in its own Node process. It neither reads task data nor executes actions.
import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

let timer, logPath, lastReply = 0, lastTick = 0, sequence = 0, stalled = false, paused = false, stopping = false;
const now = () => Number(process.hrtime.bigint() / 1000000n);
function record(event, durationMs) {
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    try { if (statSync(logPath).size > 1024 * 1024) writeFileSync(logPath, '', { mode: 0o600 }); } catch { /* New file. */ }
    appendFileSync(logPath, JSON.stringify({ timestamp: new Date().toISOString(), event, durationMs }) + '\n', { mode: 0o600 });
  } catch { /* Monitoring must not terminate the application. */ }
}
function send(message) { if (process.connected) try { process.send(message, () => {}); } catch { /* Parent is exiting. */ } }
process.on('disconnect', () => {
  // An IPC disconnect proves the parent went away, not why it exited.
  if (!stopping && logPath) record('parent_disconnected', 0);
  clearInterval(timer); process.exit(0);
});
process.on('message', message => {
  if (message?.type === 'stop') { stopping = true; clearInterval(timer); process.disconnect(); return; }
  if (message?.type === 'pause') { paused = true; return; }
  if (message?.type === 'resume') { paused = false; lastReply = lastTick = now(); stalled = false; return; }
  if (message?.type === 'pong' && Number.isSafeInteger(message.sequence)) {
    const at = now(), duration = Math.max(0, at - lastReply);
    lastReply = at;
    if (stalled) { stalled = false; record('responsive', duration); send({ type: 'responsive', durationMs: duration }); }
    return;
  }
  if (message?.type !== 'start' || timer || typeof message.logPath !== 'string') return;
  const interval = Math.max(100, Math.min(5000, Number(message.intervalMs) || 2000));
  const threshold = Math.max(interval * 3, Number(message.thresholdMs) || 20000);
  logPath = message.logPath; lastReply = lastTick = now();
  timer = setInterval(() => {
    const at = now(), tickGap = at - lastTick; lastTick = at;
    // A sleeping or descheduled watchdog has no evidence that the app froze.
    if (paused || tickGap > threshold) { lastReply = at; return; }
    const duration = at - lastReply;
    if (!stalled && duration >= threshold) { stalled = true; record('unresponsive', duration); send({ type: 'unresponsive', durationMs: duration }); }
    send({ type: 'ping', sequence: ++sequence });
  }, interval);
});
