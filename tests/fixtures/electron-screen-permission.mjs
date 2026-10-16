// Native permission-chain probe. Never selects or captures any OS screen source.
import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import { trustedAppSession, createDesktopHttpSession } from '../../electron/http-session.js';
import { createScreenPicker } from '../../electron/screen-sharing.js';
async function main() {
await app.whenReady();
const server = createServer((_req, res) => res.end('<button id="capture">Capture fixture</button><script>document.querySelector("button").onclick=async()=>{try{await fetch("/ping");await navigator.mediaDevices.getDisplayMedia({video:true,audio:false})}catch(e){document.body.dataset.result=e.name+": "+e.message}}</script>'));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let picker;
const trusted = trustedAppSession(createDesktopHttpSession(origin), { screenCapture: true, hasScreenSelection: contents => picker?.pendingFor(contents) === true });
const window = new BrowserWindow({ show: false, webPreferences: { session: trusted.session, sandbox: true, contextIsolation: true, nodeIntegration: false } });
trusted.register(window.webContents);
globalThis.probe = [];
picker = createScreenPicker({ contents: window.webContents, origin, getSources: async () => [{ id: 'window:fixture-only', name: 'Not a real source' }] });
globalThis.armProbe = async () => { await picker.sources(); picker.select('window:fixture-only'); };
trusted.session.setDisplayMediaRequestHandler((request, callback) => {
  globalThis.probe.push({ stage: 'display', securityOrigin: request.securityOrigin, frameMatches: request.frame === window.webContents.mainFrame, userGesture: request.userGesture, videoRequested: request.videoRequested, audioRequested: request.audioRequested });
  picker.handle(request, value => {
    globalThis.probe.push({ stage: 'selection', allowed: Boolean(value?.video) });
    callback({}); // Always terminate here: no pixels are captured.
  });
});
await window.loadURL(`${origin}/portable`);
app.on('window-all-closed', () => { server.close(); app.quit(); });
}
void main().catch(error => { console.error(error); app.exit(1); });
