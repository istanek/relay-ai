const { app, BrowserWindow } = require('electron');
app.setPath('userData', process.env.SPARK_UI_PROFILE);
app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 1360, height: 1000, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
  window.loadURL(process.env.SPARK_UI_URL);
});
app.on('window-all-closed', () => app.quit());
