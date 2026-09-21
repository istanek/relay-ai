const { app, BrowserWindow } = require('electron');
app.setPath('userData', process.env.SPARK_UI_PROFILE);
app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 1360, height: 1000, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
  if (process.env.SPARK_HTTP_TOKEN && process.env.SPARK_HTTP_ORIGIN) {
    const origin = process.env.SPARK_HTTP_ORIGIN;
    window.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...details.requestHeaders };
      for (const name of Object.keys(headers)) if (name.toLowerCase() === "x-spark-desktop-session") delete headers[name];
      if (new URL(details.url).origin === origin && details.webContentsId === window.webContents.id) headers["x-spark-desktop-session"] = process.env.SPARK_HTTP_TOKEN;
      callback({ requestHeaders: headers });
    });
  }
  window.loadURL(process.env.SPARK_UI_URL);
});
app.on('window-all-closed', () => app.quit());
