// Route only the explicitly selected source. Chrome input never falls back to
// Windows activation/input, even when its tab closes or the debugger detaches.
export function combineScreenTransports(nativePicker, nativeInput, chrome) {
  const isChrome = id => typeof id === 'string' && id.startsWith('chrome:');
  const picker = {
    ...nativePicker,
    active: () => chrome.active() || nativePicker.active(),
    target: () => chrome.target() ?? nativePicker.target?.() ?? null,
    availability: () => chrome.active() ? chrome.availability() : nativePicker.availability?.() ?? Promise.resolve({ available: true }),
    reset() { chrome.reset(); nativePicker.reset(); },
    async select(id) { chrome.reset(); return nativePicker.select(id); },
  };
  const input = {
    nativeAvailable: Boolean(nativeInput),
    inspect(id, signal) {
      if (isChrome(id)) return chrome.inspect(id, signal);
      if (!nativeInput) throw new Error('Native window control is unavailable on this platform.');
      return nativeInput.inspect(id, signal);
    },
    execute(target, action, signal) {
      if (target.relayTransport === 'chrome') return chrome.execute(target.binding, action, signal);
      if (!nativeInput) throw new Error('Native window control is unavailable on this platform.');
      return nativeInput.execute(target, action, signal);
    },
    restoreFocus(target, signal) {
      if (target.relayTransport === 'chrome') return Promise.resolve(false);
      return nativeInput?.restoreFocus?.(target, signal) ?? Promise.resolve(false);
    },
  };
  const inspect = input.inspect;
  input.inspect = async (id, signal) => isChrome(id) ? { relayTransport: 'chrome', binding: await chrome.inspect(id, signal) } : inspect(id, signal);
  return { picker, input };
}
