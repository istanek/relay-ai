/** Metadata-only enumeration. Pixels come exclusively from the explicitly selected stream. */
export function createScreenPicker({ getSources, contents, origin, path = '/portable', now = Date.now, onStop = () => {}, sourceTimeoutMs = 10_000, windowCatalog }) {
  let sources = [], selected = null, granted = null, expires = 0, active = false, revision = 0;
  const valid = () => { try { const url = new URL(contents.getURL()); return !contents.isDestroyed() && url.origin === origin && url.pathname === path; } catch { return false; } };
  const reset = () => { revision++; selected = null; granted = null; sources = []; active = false; windowCatalog?.reset(); onStop(); };
  return {
    reset,
    active: () => active && valid(),
    target: () => active && valid() ? granted : null,
    async availability() {
      const source = granted, ticket = revision;
      if (!active || !valid() || !source) return { available: false, reason: 'unavailable' };
      if (source.id.startsWith('screen:') || !windowCatalog?.availability) return { available: true };
      let result;
      try { result = await windowCatalog.availability(source.id); }
      catch { return { available: false, reason: 'unavailable' }; }
      if (ticket !== revision || !active || !valid() || granted !== source) return { available: false, reason: 'unavailable' };
      if (result?.available === true) return { available: true };
      return { available: false, reason: result?.reason === 'minimized' ? 'minimized' : 'unavailable' };
    },
    restorableWindows: () => valid() && !active && now() <= expires ? windowCatalog?.restorableWindows() ?? [] : [],
    pendingFor: asking => asking === contents && Boolean(selected) && now() <= expires && !active && valid(),
    async sources() {
      if (!valid()) throw new Error('Screen sharing requires this application window.');
      const ticket = ++revision;
      // Refresh replaces the old choice immediately, including when native listing
      // fails. Never leave a previously selected source armed behind a new picker.
      sources = []; selected = null; expires = 0; windowCatalog?.reset();
      let timer;
      let listed;
      try {
        listed = await Promise.race([
          getSources({ types: ['window', 'screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Listing windows took too long. Restore the window, then choose Refresh windows.')), sourceTimeoutMs); }),
        ]);
      } finally { clearTimeout(timer); }
      if (ticket !== revision || !valid()) throw new Error('Screen selection was cancelled.');
      if (windowCatalog) {
        try { listed = await windowCatalog.describe(listed); }
        catch { /* Optional app labels/restore choices must not hide valid Electron sources. */ }
        if (ticket !== revision || !valid()) throw new Error('Screen selection was cancelled.');
      }
      sources = listed.map(({ id, name }) => ({ id, name: name.slice(0, 240) }));
      expires = now() + 60_000;
      return sources;
    },
    async restore(token) {
      if (!valid() || active || now() > expires || !windowCatalog) throw new Error('Open the screen picker again.');
      const ticket = ++revision;
      sources = []; selected = null; expires = 0;
      try {
        await windowCatalog.restore(token);
        if (ticket !== revision || !valid()) throw new Error('Screen selection was cancelled.');
      } finally { if (ticket === revision) windowCatalog.reset(); }
    },
    select(id) {
      if (!valid() || now() > expires || active) throw new Error('Open the screen picker again.');
      selected = sources.find(source => source.id === id);
      if (!selected) throw new Error('Choose an available window or monitor.');
      expires = now() + 10_000;
    },
    handle(request, callback) {
      const source = selected; selected = null;
      if (!source || now() > expires || !valid() || request.frame !== contents.mainFrame || ![origin, `${origin}/`].includes(request.securityOrigin) || !request.userGesture || !request.videoRequested || request.audioRequested) { callback({}); return; }
      active = true; granted = source;
      callback({ video: source });
    },
  };
}
