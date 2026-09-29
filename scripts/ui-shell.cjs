const { app, BrowserWindow } = require('electron');
// Test shell only: an error here goes to stderr, which the UI script captures, instead of Electron's modal
// "A JavaScript error occurred in the main process" dialog popping up on the desktop of whoever runs the checks.
process.on('uncaughtException', error => { console.error('[ui-shell]', error); });
app.setPath('userData', process.env.SPARK_UI_PROFILE);
app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 1360, height: 1000, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
  // Read once: requests still in flight while the check closes the app would otherwise touch a destroyed window.
  const contentsId = window.webContents.id;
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
