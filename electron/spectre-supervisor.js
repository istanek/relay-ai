import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Independent event-loop observer. Never kills the app or replays work. */
export function startSpectreSupervisor({ logPath, databasePath, observationIntervalMs = 10000, onObservation = () => {}, onRecovered = () => {}, onError = () => {}, onStarted = () => {}, onReady = () => {}, intervalMs = 2000, thresholdMs = 20000, restartDelayMs = 1000 } = {}) {
  let child, stopped = false, retry, failures = 0;
  const send = message => { if (child?.connected) try { child.send(message, () => {}); } catch { /* Shutting down. */ } };
  const restart = error => {
    if (stopped || retry) return;
    onError(error);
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
    current.on('error', error => { if (child === current) restart(error); });
    const startedAt = Date.now(); let ready = false;
    current.on('message', message => {
      if (stopped || child !== current) return;
      if (message?.type === 'ping' && Number.isSafeInteger(message.sequence)) {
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
    current.once('exit', code => { if (child === current) restart(new Error(`Spectre observer exited (${code ?? 'signal'}).`)); });
  } catch (error) { restart(error); } };
  launch();
  return {
    pause: () => send({ type: 'pause' }),
    resume: () => send({ type: 'resume' }),
    stop() {
      if (stopped) return;
      stopped = true; if (retry) clearTimeout(retry); send({ type: 'stop' });
      const pending = child;
      if (pending && pending.exitCode === null) {
        const timeout = setTimeout(() => { if (pending.exitCode === null) pending.kill(); }, 2000);
        timeout.unref(); pending.once('exit', () => clearTimeout(timeout));
      }
    },
  };
}
