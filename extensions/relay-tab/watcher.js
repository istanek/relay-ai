const ALARM = 'relay-tab-automatic';

/** Wait only for authenticated Relay invitations. The client must verify an
 * automatic_connect proof before it looks at a tab or attaches the debugger. */
export function createAutomaticTabWatcher({ chromeApi, client, intervalMs = 2000,
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout } = {}) {
  let disposed = false, running = false, queued = false, timer, alarmEnabled;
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
      if (enabled && status.state !== 'connected') await client.tryAutomaticConnect();
    } catch { /* Relay may be closed. No UI error, page lookup or input retry. */ }
    finally {
      running = false;
      if (!disposed) {
        const immediate = queued; queued = false;
        if (immediate || enabled) schedule(immediate ? 0 : intervalMs);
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
