/** Metadata-only enumeration. Pixels come exclusively from the explicitly selected stream. */
export function createScreenPicker({ getSources, contents, origin, now = Date.now, onStop = () => {} }) {
  let sources = [], selected = null, expires = 0, active = false, revision = 0;
  const valid = () => { try { const url = new URL(contents.getURL()); return !contents.isDestroyed() && url.origin === origin && url.pathname === '/portable'; } catch { return false; } };
  const reset = () => { revision++; selected = null; sources = []; active = false; onStop(); };
  return {
    reset,
    active: () => active && valid(),
    pendingFor: asking => asking === contents && Boolean(selected) && now() <= expires && !active && valid(),
    async sources() {
      if (!valid()) throw new Error('Screen sharing requires the Fixer window.');
      const ticket = ++revision;
      const listed = await getSources({ types: ['window', 'screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
      if (ticket !== revision || !valid()) throw new Error('Screen selection was cancelled.');
      sources = listed.map(({ id, name }) => ({ id, name: name.slice(0, 240) }));
      expires = now() + 60_000;
      return sources;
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
      active = true;
      callback({ video: source });
    },
  };
}
