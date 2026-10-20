/** Native platform behavior; no renderer privileges or automatic capture. */
export function desktopMenu(platform, name) {
  return platform === 'darwin' ? [
    { label: name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ] : null;
}
export function checkScreenPermission(platform, getStatus) {
  if (platform !== 'darwin') return;
  const status = getStatus('screen');
  if (status === 'denied' || status === 'restricted') throw new Error('macOS has blocked screen sharing. Allow Relay AI in System Settings > Privacy & Security > Screen Recording (or Screen & System Audio Recording), then quit and reopen the app. A managed Mac may require your administrator.');
}
export async function screenSources({ platform, getStatus, getSources }, options) {
  checkScreenPermission(platform, getStatus);
  let sources;
  try { sources = await getSources(options); }
  catch (error) { checkScreenPermission(platform, getStatus); throw error; }
  checkScreenPermission(platform, getStatus);
  return sources;
}
