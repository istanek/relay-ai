import { release } from 'node:os';

/** Exclude only our own UI after the user selects a monitor. No pixel capture. */
export function createMonitorCaptureGuard(window, { platform = process.platform, osRelease = release(), settle = () => new Promise(resolve => setTimeout(resolve, 250)) } = {}) {
  const supported = platform === 'win32' && Number(osRelease.split('.')[2]) >= 19041;
  let previous, revision = 0, timer;
  const reset = () => {
    revision++; clearTimeout(timer);
    if (previous !== undefined && !window.isDestroyed()) window.setContentProtection(previous);
    previous = undefined;
  };
  return {
    supported, reset,
    async prepare(sourceId) {
      reset();
      if (!supported || !sourceId.startsWith('screen:')) return;
      const ticket = revision;
      previous = window.isContentProtected();
      try {
        window.setContentProtection(true);
        // SetWindowDisplayAffinity applies on the next desktop composition.
        timer = setTimeout(reset, 12_000); timer.unref?.();
        await settle();
        if (ticket !== revision || window.isDestroyed()) throw new Error('Screen selection was cancelled.');
      } catch (error) { if (ticket === revision) reset(); throw error; }
    },
    started() { clearTimeout(timer); },
  };
}
