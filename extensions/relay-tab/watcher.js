const ALARM = 'relay-tab-automatic';

/** Wait only for authenticated Relay invitations. The client must verify an
 * automatic_connect proof before it looks at a tab or attaches the debugger. */
export function createAutomaticTabWatcher({ chromeApi, client, intervalMs = 2000, maxIntervalMs = 8000,
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout } = {}) {
  // Relay listens only while a page request waits, so a closed or idle Relay refuses every probe: at a steady 2 s that
  // was about 43,000 refused loopback connections a day (audit, 2026-10-21). Each refusal in a row doubles the wait up
  // to 8 s, still well inside Relay's 40 s request window; any answer from Relay restores the 2 s pace.
  let disposed = false, running = false, queued = false, timer, alarmEnabled, refused = 0;
  async function syncAlarm(enabled) {
    if (alarmEnabled === enabled) return;
    if (enabled) await chromeApi.alarms?.create(ALARM, { periodInMinutes: 0.5 });
    else await chromeApi.alarms?.clear(ALARM);
    alarmEnabled = enabled;
  }
  function schedule(delay) {
    clearTimeoutImpl(timer);
    if (!disposed) timer = setTimeoutImpl(() => { void tick(); }, delay);
  }
  async function tick() {
    if (disposed) return;
    if (running) { queued = true; return; }
    running = true; clearTimeoutImpl(timer);
    let enabled = false;
    try {
      await client.ready();
      if (disposed) return;
      let status = client.status();
      enabled = status.remembered === true && status.automatic === true;
      await syncAlarm(enabled);
      if (!enabled || disposed) return;
      // This reads only the extension's own preference/credential. It also
      // keeps an opted-in worker ready; the alarm recovers unexpected shutdown.
      await chromeApi.storage.local.get('relayPairing');
      if (disposed) return;
      status = client.status();
      enabled = status.remembered === true && status.automatic === true;
      if (enabled && status.state !== 'connected') {
        const result = await client.tryAutomaticConnect();
        refused = result?.unreachable === true ? Math.min(refused + 1, 16) : 0;
      } else refused = 0;
    } catch { /* Relay may be closed. No UI error, page lookup or input retry. */ }
    finally {
      running = false;
      if (!disposed) {
        const immediate = queued; queued = false;
        if (immediate || enabled) schedule(immediate ? 0 : refused ? Math.min(intervalMs * 2 ** refused, maxIntervalMs) : intervalMs);
      }
    }
  }
  function wake() { if (!disposed) { if (running) queued = true; else schedule(0); } }
  const alarm = value => { if (value?.name === ALARM) wake(); };
  chromeApi.runtime.onStartup?.addListener(wake);
  chromeApi.runtime.onInstalled?.addListener(wake);
  chromeApi.alarms?.onAlarm.addListener(alarm);
  return {
    start: wake, wake,
    dispose() {
      disposed = true; queued = false; clearTimeoutImpl(timer);
      chromeApi.runtime.onStartup?.removeListener(wake);
      chromeApi.runtime.onInstalled?.removeListener(wake);
      chromeApi.alarms?.onAlarm.removeListener(alarm);
    },
  };
}
