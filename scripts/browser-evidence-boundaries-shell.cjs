// Isolated native browser + verifier only. No application settings, providers or trusted preload.
const { app, BrowserWindow } = require('electron');
const { resolve } = require('node:path');
if (!process.env.SPARK_BROWSER_ACCEPTANCE_PROFILE) throw new Error('An isolated test profile is required.');
app.setPath('userData', resolve(process.env.SPARK_BROWSER_ACCEPTANCE_PROFILE));
process.on('uncaughtException', error => { console.error(error); app.exit(1); });
app.whenReady().then(async () => {
  (await import('../electron/html-verifier.js')).installHtmlVerifier();
  (await import('../electron/browser-sessions.js')).installAgentBrowser();
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
  await window.loadURL('about:blank');
}).catch(error => { console.error(error); app.exit(1); });
app.on('window-all-closed', () => app.quit());
