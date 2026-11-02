// Owned browser-mechanics test process; never loads app settings, a provider or the user's browser profile.
const { app, BrowserWindow } = require('electron');
const { resolve } = require('node:path');
if (!process.env.RELAY_VIEWPORT_TEST_PROFILE) throw new Error('An isolated test profile is required.');
app.setPath('userData', resolve(process.env.RELAY_VIEWPORT_TEST_PROFILE));
app.commandLine.appendSwitch('host-resolver-rules', 'MAP viewport-relay.example 127.0.0.1');
process.on('uncaughtException', error => { console.error(error); app.exit(1); });
app.whenReady().then(async () => {
  const { installAgentBrowser } = await import('../electron/browser-sessions.js');
  installAgentBrowser();
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
  await window.loadURL('about:blank');
}).catch(error => { console.error(error); app.exit(1); });
app.on('window-all-closed', () => app.quit());
