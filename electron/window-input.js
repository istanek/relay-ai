import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const nativeFailureMessages = {
  window_minimized: 'Windows reports that the selected window is minimized. Restore it from the taskbar, then return to Relay AI or Fixer with Alt+Tab without minimizing it. The preview may retain its last frame. Try Allow window control again.',
  window_missing: 'The selected window has closed. Stop sharing and choose the window again.',
  window_hidden: 'The selected window is not visible. Open it, then return with Alt+Tab and try Allow window control again.',
  process_unavailable: 'The selected window\'s process identity could not be verified. Choose the window again; elevated windows may require matching Windows access.',
  dpi_unavailable: 'Windows could not provide physical display coordinates. Window control is unavailable; screen viewing can continue.',
  bounds_unavailable: 'The selected window\'s position and size could not be verified. Restore it, then choose the window again.',
  target_changed: 'The selected window or its process changed. Read it again and enable window control again.',
  focus_denied: 'Windows did not let the selected window receive focus. Open it and return with Alt+Tab before trying another action.',
  composition_unavailable: 'Windows could not finish displaying the selected window. No scroll wheel input was sent. Inspect the window before enabling control again.',
  cursor_not_reached: 'The pointer could not reach the approved point. No scroll wheel input was sent.',
  cursor_unavailable: 'The pointer position could not be confirmed. No scroll wheel input was sent.',
  target_covered: 'Another window covers the approved point. Nothing was clicked or scrolled.',
  window_changed: 'The selected window moved or resized before input. Read it again.',
  desktop_changed: 'The display arrangement changed before scrolling. Read the window again.',
  focus_lost: 'The selected window lost focus. Inspect it before trying another action.',
  modifier_pressed: 'A modifier key was held down. Release it and inspect the window before retrying.',
  pointer_denied: 'Windows did not accept the pointer move. No scroll wheel input was sent.',
  scroll_incomplete: 'Windows accepted only part of the scroll input. Inspect the window before trying another action.',
};

/** Fixed native helper; model text travels only as stdin JSON, never as shell code. */
export function createWindowInput({ launch = spawn, platform = process.platform, returnWindow } = {}) {
  const script = readFileSync(new URL('./window-input.ps1', import.meta.url), 'utf8');
  let executing = false;
  let focusReturn;
  function clearFocusReturn() {
    focusReturn?.signal?.removeEventListener('abort', focusReturn.clear);
    focusReturn = undefined;
  }
  function appWindowHandle() {
    // Main-process callback only; model/tool arguments never select a return window.
    const handle = returnWindow?.();
    if (!Buffer.isBuffer(handle) || ![4, 8].includes(handle.length)) return undefined;
    const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE());
    return hwnd > 0n ? String(hwnd) : undefined;
  }
  function run(payload, signal) {
    if (platform !== 'win32') return Promise.reject(new Error('Window control is currently available on Windows.'));
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const child = launch(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '', errors = '', timedOut = false;
      const stop = () => child.kill();
      const timer = setTimeout(() => { timedOut = true; stop(); }, 15_000);
      signal?.addEventListener('abort', stop, { once: true });
      child.stdout.on('data', chunk => { output += chunk; if (output.length > 32_000) stop(); });
      child.stderr.on('data', chunk => { errors += chunk; if (errors.length > 32_000) stop(); });
      child.stdin.on('error', () => {});
      child.once('error', reject);
      child.once('close', code => {
        clearTimeout(timer); signal?.removeEventListener('abort', stop);
        if (signal?.aborted) return reject(signal.reason);
        if (timedOut) return reject(new Error('Window control timed out. Check the result before retrying.'));
        if (code !== 0) {
          let failure;
          try { failure = JSON.parse(output.trim()); } catch { /* Never relay raw PowerShell errors or paths. */ }
          const message = Object.hasOwn(nativeFailureMessages, failure?.error_code) ? nativeFailureMessages[failure.error_code] : null;
          const error = new Error(message || 'The selected window could not be controlled. Inspect it before retrying. Keep its size and position unchanged; elevated windows require matching Windows access.');
          error.code = message ? failure.error_code : 'input_failed';
          return reject(error);
        }
        try { resolve(JSON.parse(output.trim())); } catch { reject(new Error('Window control returned an invalid result. Check the window before retrying.')); }
      });
      child.stdin.end(JSON.stringify(payload));
    });
  }
  return {
    async inspect(sourceId, signal) {
      const match = /^window:(\d+):\d+$/.exec(sourceId);
      if (!match || match[1] === '0') throw new Error('Choose a native Windows window to control.');
      const target = await run({ action: 'inspect', hwnd: match[1] }, signal);
      if (Number(target.pid) === process.pid || /^(?:Relay AI|Fixer|electron)\.exe$/i.test(path.win32.basename(String(target.executable || '')))) throw new Error('The agent cannot control its own application or approval dialogs. Choose the window you need help with.');
      return target;
    },
    execute(target, action, signal) {
      signal?.throwIfAborted();
      if (executing) return Promise.reject(new Error('Another window action is still stopping. Wait for its result.'));
      clearFocusReturn();
      executing = true;
      try {
        return run({ ...action, target, hwnd: target.hwnd, ownerPid: process.pid, returnHwnd: appWindowHandle() }, signal).then(result => {
          const { _focusReturn, ...publicResult } = result;
          if (_focusReturn && !signal?.aborted) {
            const receipt = { target, signal, origin: _focusReturn, clear: () => { if (focusReturn === receipt) clearFocusReturn(); } };
            focusReturn = receipt;
            signal?.addEventListener('abort', receipt.clear, { once: true });
          }
          return publicResult;
        }).finally(() => { executing = false; });
      } catch (error) { executing = false; throw error; }
    },
    async restoreFocus(target, signal) {
      const receipt = focusReturn;
      if (!receipt || receipt.target !== target || receipt.signal !== signal || signal?.aborted || executing) return false;
      clearFocusReturn();
      executing = true;
      try {
        // Call only after a fresh post-input frame. SendInput reports queueing,
        // so returning focus inside execute could consume the input in Relay.
        // The caller refreshes its actionable observation again after a return.
        const result = await run({ action: 'restore-focus', target, hwnd: target.hwnd, returnTarget: receipt.origin, ownerPid: process.pid }, signal);
        return result.restored === true && !signal?.aborted;
      } catch { return false; /* Never retry input or mask its result. */ }
      finally { executing = false; }
    },
  };
}
