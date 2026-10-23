// Owned isolated test shell: no server, model, app profile, preload or provider credentials.
const { app, BrowserWindow } = require('electron');
const { resolve } = require('node:path');
if (!process.env.SPARK_BROWSER_ACCEPTANCE_PROFILE) throw new Error('An isolated browser acceptance profile is required.');
app.setPath('userData', resolve(process.env.SPARK_BROWSER_ACCEPTANCE_PROFILE));
if (process.env.SPARK_BROWSER_ACCEPTANCE_RENDERER !== 'native') {
  app.commandLine.appendSwitch('use-angle', 'swiftshader');
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
}
process.on('uncaughtException', error => { console.error('[browser-acceptance-shell]', error); app.exit(1); });
app.whenReady().then(async () => {
  const { installHtmlVerifier } = await import('../electron/html-verifier.js');
  installHtmlVerifier();
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
  await window.loadURL('about:blank');
}).catch(error => { console.error('[browser-acceptance-shell]', error); app.exit(1); });
app.on('window-all-closed', () => app.quit());
