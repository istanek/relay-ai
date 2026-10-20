import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const names = { chrome: 'Google Chrome', msedge: 'Microsoft Edge', firefox: 'Firefox', prism: 'Prism', notepad: 'Notepad', windowsterminal: 'Windows Terminal', powershell: 'Windows PowerShell', pwsh: 'PowerShell' };
const applicationName = value => names[value.toLowerCase()] || value;
const availabilityRetryDelays = [1000, 3000, 10000];
const sameIdentity = (left, right) => Boolean(left && right && left.hwnd === right.hwnd && left.pid === right.pid && left.started === right.started);

/** Window metadata and an explicit restore button only. No capture or input injection. */
export function createWindowCatalog({ launch = spawn, platform = process.platform, now = Date.now, availabilityTimeoutMs = 2500, availabilityStartupTimeoutMs = 4000 } = {}) {
  const script = readFileSync(new URL('./window-catalog.ps1', import.meta.url), 'utf8');
  let controller = new AbortController(), candidates = new Map(), restorable = [], identities = new Map();
  let observer, availabilityQueue = Promise.resolve();
  const unavailable = () => ({ available: false, reason: 'unavailable' });
  function startObserver(sourceId, target, signal, retries = 0) {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // Retries retain the original selection's identity, never a newer metadata
    // snapshot or a replacement process that happens to reuse the same HWND.
    const state = { sourceId, target: Object.freeze({ ...target }), retries, failed: false, failure: null, failedAt: 0, sequence: 0, query: null, stop: null, invalidate: null };
    let child, pending, output = '', stderrSize = 0;
    const fail = reason => {
      if (state.failed) {
        if (reason === 'identity' || reason === 'protocol' || reason === 'aborted') state.failure = reason;
        return;
      }
      state.failed = true; state.failure = reason; state.failedAt = now(); signal.removeEventListener('abort', abort);
      if (pending) { clearTimeout(pending.timer); pending.resolve(unavailable()); pending = undefined; }
      child?.kill();
    };
    const abort = () => fail('aborted');
    const processFailed = () => fail('process');
    state.stop = abort;
    state.invalidate = () => fail('identity');
    state.query = () => {
      if (state.failed || signal.aborted || pending) return Promise.resolve(unavailable());
      return new Promise(resolve => {
        const id = String(++state.sequence);
        pending = { id, resolve, timer: setTimeout(() => fail('timeout'), state.sequence === 1 ? availabilityStartupTimeoutMs : availabilityTimeoutMs) };
        const request = state.sequence === 1 ? { action: 'availability', id, target: state.target } : { action: 'availability', id };
        try { child.stdin.write(JSON.stringify(request) + '\n'); } catch { processFailed(); }
      });
    };
    try { child = launch(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch { processFailed(); return state; }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (state.failed) return;
      output += chunk;
      if (Buffer.byteLength(output, 'utf8') > 4096) return fail('protocol');
      let end;
      while ((end = output.indexOf('\n')) !== -1) {
        const line = output.slice(0, end).trim(); output = output.slice(end + 1);
        let result;
        try { result = JSON.parse(line); } catch { return fail('protocol'); }
        if (!result || typeof result !== 'object' || Array.isArray(result) || !pending || result.id !== pending.id || typeof result.available !== 'boolean'
          || result.available && result.reason !== undefined
          || !result.available && !['minimized', 'unavailable'].includes(result.reason)
          || result.invalidated !== undefined && typeof result.invalidated !== 'boolean'
          || result.invalidated === true && (result.available || result.reason !== 'unavailable')) return fail('protocol');
        const request = pending; pending = undefined; clearTimeout(request.timer);
        request.resolve(result.available ? { available: true } : { available: false, reason: result.reason });
        if (result.invalidated === true) return fail('identity');
      }
    });
    child.stderr.on('data', chunk => { stderrSize += chunk.length; if (stderrSize > 16_384) fail('protocol'); });
    child.stdin.on('error', processFailed); child.once('error', processFailed); child.once('close', processFailed);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    return state;
  }
  function run(payload, signal) {
    if (platform !== 'win32') return Promise.resolve([]);
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const child = launch(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '', size = 0, timedOut = false, oversized = false;
      const stop = () => child.kill();
      const timer = setTimeout(() => { timedOut = true; stop(); }, 8000);
      signal.addEventListener('abort', stop, { once: true });
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', stop); };
      child.stdout.on('data', chunk => { size += chunk.length; if (size > 256_000) { oversized = true; stop(); } else output += chunk; });
      child.stderr.on('data', chunk => { size += chunk.length; if (size > 256_000) { oversized = true; stop(); } });
      child.stdin.on('error', () => {});
      child.once('error', error => { cleanup(); reject(error); });
      child.once('close', code => {
        cleanup();
        if (signal.aborted) return reject(signal.reason);
        if (timedOut || oversized || code !== 0) return reject(new Error('Could not read or restore the selected window. Restore it from the Windows taskbar and choose Refresh windows.'));
        try { resolve(JSON.parse(output.trim())); } catch { reject(new Error('Window information was unavailable. Choose Refresh windows.')); }
      });
      child.stdin.end(JSON.stringify(payload));
    });
  }
  return {
    reset() { controller.abort(); observer?.stop(); observer = undefined; availabilityQueue = Promise.resolve(); controller = new AbortController(); candidates.clear(); identities.clear(); restorable = []; },
    restorableWindows() { return restorable.map(item => ({ ...item })); },
    availability(sourceId) {
      if (platform !== 'win32') return Promise.resolve({ available: true });
      const signal = controller.signal;
      const query = async () => {
        if (signal.aborted) return unavailable();
        const target = identities.get(sourceId);
        if (!target) return unavailable();
        if (!observer) observer = startObserver(sourceId, target, signal);
        if (observer.sourceId !== sourceId) return unavailable();
        if (!sameIdentity(observer.target, target)) { observer.invalidate(); return unavailable(); }
        if (observer.failed) {
          // A transient helper failure revokes availability immediately. Only
          // later polls may retry, at most three times for this selection.
          const delay = availabilityRetryDelays[observer.retries];
          if (!['timeout', 'process'].includes(observer.failure) || delay === undefined || now() - observer.failedAt < delay) return unavailable();
          observer = startObserver(sourceId, observer.target, signal, observer.retries + 1);
        }
        const queried = observer;
        const result = await observer.query();
        if (signal.aborted || observer !== queried) return unavailable();
        if (!sameIdentity(queried.target, identities.get(sourceId))) { queried.invalidate(); return unavailable(); }
        return result;
      };
      const result = availabilityQueue.then(query, query);
      availabilityQueue = result.then(() => undefined, () => undefined);
      return result;
    },
    async describe(sources) {
      const signal = controller.signal;
      const result = await run({ action: 'list' }, signal);
      signal.throwIfAborted();
      const native = (Array.isArray(result) ? result : []).filter(item => item && /^\d+$/.test(item.hwnd) && item.hwnd !== '0'
        && Number.isSafeInteger(item.pid) && item.pid > 0 && /^\d+$/.test(item.started) && typeof item.name === 'string' && typeof item.application === 'string');
      const byHandle = new Map(native.map(item => [item.hwnd, item]));
      // Electron and Win32 are separate snapshots. If Electron already supplied
      // a capturable source, do not also present that handle as needing restore.
      const listedHandles = new Set(sources.map(source => /^window:(\d+):\d+$/.exec(source.id)?.[1]).filter(Boolean));
      identities.clear();
      for (const source of sources) {
        const match = /^window:(\d+):\d+$/.exec(source.id), item = match && byHandle.get(match[1]);
        if (item && item.pid !== process.pid && !/^(?:Relay AI|Fixer|electron)$/i.test(item.application))
          identities.set(source.id, { hwnd: item.hwnd, pid: item.pid, started: item.started });
      }
      candidates.clear(); restorable = [];
      for (const item of byHandle.values()) {
        if (listedHandles.has(item.hwnd) || item.minimized !== true || item.pid === process.pid || /^(?:Relay AI|Fixer|electron)$/i.test(item.application)) continue;
        const token = randomUUID(), application = applicationName(item.application.slice(0, 80));
        candidates.set(token, { target: { hwnd: item.hwnd, pid: item.pid, started: item.started }, expires: now() + 60_000 });
        restorable.push({ token, name: item.name.slice(0, 240), application });
      }
      return sources.map(source => {
        const match = /^window:(\d+):\d+$/.exec(source.id);
        const item = match && byHandle.get(match[1]);
        return item ? { ...source, name: `${applicationName(item.application.slice(0, 80))} — ${source.name}`.slice(0, 240) } : source;
      });
    },
    async restore(token) {
      const candidate = candidates.get(token);
      candidates.delete(token);
      restorable = restorable.filter(item => item.token !== token);
      if (!candidate || now() > candidate.expires) throw new Error('This window choice expired. Choose Refresh windows.');
      const signal = controller.signal;
      await run({ action: 'restore', target: candidate.target }, signal);
      signal.throwIfAborted();
    },
  };
}
