const { app, BrowserWindow } = require('electron');
// Test shell only: an error here goes to stderr, which the UI script captures, instead of Electron's modal
// "A JavaScript error occurred in the main process" dialog popping up on the desktop of whoever runs the checks.
process.on('uncaughtException', error => { console.error('[ui-shell]', error); });
app.setPath('userData', process.env.SPARK_UI_PROFILE);
// Chromium puts some per-user data relative to its working folder when it cannot reach %APPDATA%: run inside an
// agent's sandbox from the repository root, it left a Microsoft folder and garbage-named ones there, again and again
// (audit 2026-10-21, item 39). This run's own profile folder is the working folder instead, and a test window has
// nothing to spell-check.
require('node:fs').mkdirSync(process.env.SPARK_UI_PROFILE, { recursive: true });
process.chdir(process.env.SPARK_UI_PROFILE);
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1360, height: 1000, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  // Read once: requests still in flight while the check closes the app would otherwise touch a destroyed window.
  const contentsId = window.webContents.id;

  // The same permission rule the real shell applies (electron/http-session.js), so a check that reaches for the
  // microphone tests the app's own policy rather than Electron's default of allowing whatever is asked for.
  const { appPermissionAllowed } = await import('../electron/app-permissions.js');
  const appOrigin = process.env.SPARK_UI_URL ? new URL(process.env.SPARK_UI_URL).origin : '';
  if (process.env.SPARK_UI_RECORD_NAVIGATION === '1') {
    const { protectAppNavigation } = await import('../electron/app-navigation.js');
    globalThis.__fixtureExternalLinks = [];
    protectAppNavigation(window.webContents, appOrigin, href => { globalThis.__fixtureExternalLinks.push(href); });
  }
  const ask = (contents, permission, origin, details) =>
    appPermissionAllowed({ known: contents?.id === contentsId, permission, origin, appOrigin, details });
  window.webContents.session.setPermissionCheckHandler((contents, permission, origin, details) => ask(contents, permission, origin, details));
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(ask(contents, permission, details.requestingUrl ? new URL(details.requestingUrl).origin : '', details)));
  if (process.env.SPARK_HTTP_TOKEN && process.env.SPARK_HTTP_ORIGIN) {
    const origin = process.env.SPARK_HTTP_ORIGIN;
    window.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...details.requestHeaders };
      try {
        for (const name of Object.keys(headers)) if (name.toLowerCase() === "x-spark-desktop-session") delete headers[name];
        if (new URL(details.url).origin === origin && details.webContentsId === contentsId) headers["x-spark-desktop-session"] = process.env.SPARK_HTTP_TOKEN;
      } finally { callback({ requestHeaders: headers }); }
    });
  }
  window.loadURL(process.env.SPARK_UI_URL);
});
app.on('window-all-closed', () => app.quit());
