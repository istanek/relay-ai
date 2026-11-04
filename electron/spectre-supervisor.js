import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Independent event-loop observer. Never kills the app or replays work. */
export function startSpectreSupervisor({ logPath, databasePath, observationIntervalMs = 10000, onObservation = () => {}, onRecovered = () => {}, onError = () => {}, onStarted = () => {}, onReady = () => {}, intervalMs = 2000, thresholdMs = 20000, restartDelayMs = 1000, livenessTimeoutMs = 0 } = {}) {
  let child, stopped = false, paused = false, retry, failures = 0, livenessTimer;
  const send = message => { if (child?.connected) try { child.send(message, () => {}); } catch { /* Shutting down. */ } };
  const restart = (error, alreadyReported = false) => {
    if (stopped || retry) return;
    if (!alreadyReported) try { onError(error); } catch { /* Monitoring never interrupts the application. */ }
    const delay = Math.min(30000, restartDelayMs * 2 ** Math.min(failures++, 5));
    retry = setTimeout(() => { retry = undefined; launch(); }, delay); retry.unref();
  };
  const launch = () => { try {
    // Do not pass provider keys, model settings or the user's prompts to the observer.
    const env = { ELECTRON_RUN_AS_NODE: '1' };
    for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'TMP', 'TEMP']) if (process.env[name]) env[name] = process.env[name];
    const current = child = fork(fileURLToPath(new URL('./spectre-watchdog.js', import.meta.url)), [], {
      // A separate process group lets the observer record a lost parent even
      // when Windows tears down the parent's process group abruptly.
      env, execArgv: [], detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let failure, reported = false;
    current.on('error', error => { failure = error; });
    const startedAt = Date.now(); let ready = false;
    const checkEvery = Math.max(100, Math.min(5000, Number(intervalMs) || 2000));
    const timeout = Math.max(checkEvery * 5, Number(livenessTimeoutMs) || Math.max(60000, thresholdMs * 3));
    let lastPing = performance.now(), lastCheck = lastPing;
    livenessTimer = setInterval(() => {
      const now = performance.now(), gap = now - lastCheck; lastCheck = now;
      // A sleeping or stalled parent cannot infer whether its observer was responsive.
      if (paused || gap >= timeout) { lastPing = now; return; }
      if (!reported && now - lastPing >= timeout) {
        reported = true; failure = new Error('Spectre observer stopped responding.');
        try { onError(failure); } catch { /* Monitoring never interrupts the application. */ }
        // Wait for close before starting a replacement, even if termination fails.
        try { current.kill('SIGKILL'); } catch { /* The unavailable state remains visible. */ }
      }
    }, checkEvery); livenessTimer.unref();
    current.on('message', message => {
      if (stopped || child !== current) return;
      if (message?.type === 'ping' && Number.isSafeInteger(message.sequence)) {
        lastPing = performance.now();
        if (!ready) { ready = true; onReady(current.pid); }
        if (Date.now() - startedAt > 60000) failures = 0;
        send({ type: 'pong', sequence: message.sequence });
      }
      if (message?.type === 'responsive' && Number.isFinite(message.durationMs)) onRecovered(message.durationMs);
      if (message?.type === 'activity_snapshot' && Number.isSafeInteger(message.checkedAt) && typeof message.available === 'boolean' && typeof message.limited === 'boolean' && Array.isArray(message.runs) && message.runs.length <= 100) {
        try { onObservation(message); } catch { /* Observation must never interrupt the app. */ } finally { send({ type: 'activity_ack' }); }
      }
    });
    current.once('spawn', () => { if (child === current && !stopped) { onStarted(current.pid); send({ type: 'start', logPath, databasePath, observationIntervalMs, intervalMs, thresholdMs }); } });
    current.once('close', code => {
      if (child !== current) return;
      clearInterval(livenessTimer); livenessTimer = undefined;
      // A timeout has already made the observer unavailable; do not emit twice.
      restart(failure ?? new Error(`Spectre observer exited (${code ?? 'signal'}).`), reported);
    });
  } catch (error) { restart(error); } };
  launch();
  return {
    pause: () => { paused = true; send({ type: 'pause' }); },
    resume: () => { paused = false; send({ type: 'resume' }); },
    stop() {
      if (stopped) return;
      stopped = true; if (retry) clearTimeout(retry); if (livenessTimer) clearInterval(livenessTimer); send({ type: 'stop' });
      const pending = child;
      if (pending && pending.exitCode === null) {
        const timeout = setTimeout(() => { if (pending.exitCode === null) pending.kill(); }, 2000);
        timeout.unref(); pending.once('exit', () => clearTimeout(timeout));
      }
    },
  };
}
