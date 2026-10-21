import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve, join } from 'node:path';
import { _electron } from 'playwright';

// Opt-in integration check: creates only its own isolated Electron windows.
// It moves the real pointer and sends native wheel input exclusively to the
// verified fixture HWND/PID. No desktop capture or input to user windows occurs.
assert.equal(process.platform, 'win32', 'This native integration check needs Windows.');
assert.ok(process.argv.includes('--allow-own-window-input'), 'Pass --allow-own-window-input to allow native input to the isolated fixture.');
const sourceArg = process.argv.find(arg => arg.startsWith('--source='));
const source = readFileSync(resolve(sourceArg?.slice('--source='.length) || 'electron/window-input.ps1'), 'utf8');
const compare = process.argv.includes('--compare-current');
const iterations = Number(process.argv.find(arg => arg.startsWith('--iterations='))?.slice('--iterations='.length) || 3);
assert.ok(Number.isInteger(iterations) && iterations >= 1 && iterations <= 6, 'Use 1 to 6 bounded iterations.');
const output = resolve('tests/.tmp/native-scroll-e2e');
mkdirSync(output, { recursive: true });
const main = join(output, `fixture-${Date.now()}.cjs`);
writeFileSync(main, `
const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(join(output, `profile-${Date.now()}`))});
app.whenReady().then(async () => {
  const bounds = { width: 860, height: 620, x: 90, y: 90 };
  const target = new BrowserWindow({ ...bounds, title: 'Relay isolated native scroll target', show: false, webPreferences: { backgroundThrottling: false } });
  globalThis.fixture = { target, wheelMessages: 0 };
  target.hookWindowMessage(0x020a, () => globalThis.fixture.wheelMessages++);
  await target.loadURL('data:text/html,' + encodeURIComponent('<!doctype html><meta charset="utf-8"><title>Relay isolated native scroll target</title><style>body{margin:0;font:24px sans-serif;background:#17324f;color:white}section{height:300px;padding:30px;border-bottom:2px solid #abc}</style><h1>Isolated native scroll fixture</h1>' + Array.from({length:50},(_,i)=>'<section>Fixture row '+i+'</section>').join('') + '<script>window.events={wheel:0,lastDelta:0,moves:0};addEventListener("wheel",e=>{events.wheel++;events.lastDelta=e.deltaY},{passive:true});addEventListener("mousemove",()=>events.moves++);</script>'));
  target.show(); target.focus();
});
app.on('window-all-closed', () => app.quit());
`);
const overlayMain = join(output, `overlay-${Date.now()}.cjs`);
writeFileSync(overlayMain, `
const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(join(output, `overlay-profile-${Date.now()}`))});
app.whenReady().then(async () => {
  const approval = new BrowserWindow({ width:860, height:620, x:90, y:90, title:'Relay isolated approval overlay', show:false, webPreferences:{backgroundThrottling:false} });
  globalThis.fixture = { approval };
  await approval.loadURL('data:text/html,' + encodeURIComponent('<!doctype html><title>Relay isolated approval overlay</title><style>body{background:#38234f;color:white;font:24px sans-serif;padding:50px}</style>Isolated approval overlay. This test sends native wheel input only to its own target window.'));
  approval.show(); approval.focus();
});
app.on('window-all-closed', () => app.quit());
`);

// The product bridge intentionally refuses all electron.exe windows. This
// standalone test invokes the unmodified native helper directly, only after
// binding its target to this fixture's verified entry point and PID. No product
// guard or production allowlist is changed for the test.
function native(script, payload) {
  return new Promise((resolve, reject) => {
    const child = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    const timeout = setTimeout(() => child.kill(), 15000);
    child.stdout.on('data', data => { output += data; if (output.length > 32000) child.kill(); });
    child.stderr.resume();
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timeout);
      try {
        const result = JSON.parse(output);
        if (code !== 0) reject(new Error(`Native fixture guard stopped input: ${result.error_code || 'unknown'}`));
        else resolve(result);
      } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

let application, overlay;
const results = [];
try {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  application = await _electron.launch({ args: [main], cwd: output, env });
  const first = await application.firstWindow();
  await first.waitForFunction(() => Boolean(window.events));
  const identity = await application.evaluate(() => {
    const handle = globalThis.fixture.target.getNativeWindowHandle();
    return { hwnd: (handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())).toString(), pid: process.pid, entry: process.argv[1] };
  });
  // Electron's Windows launcher may have a different PID from its app process.
  // Verify the app entry before accepting the HWND/PID obtained from that app.
  assert.equal(resolve(identity.entry), main);
  overlay = await _electron.launch({ args: [overlayMain], cwd: output, env });
  await overlay.firstWindow();
  assert.notEqual(await overlay.evaluate(() => process.pid), identity.pid, 'Overlay and target must be separate processes');
  const scripts = [{ name: 'source', text: source }, ...(compare ? [{ name: 'current_production', text: readFileSync(resolve('electron/window-input.ps1'), 'utf8') }] : [])];
  for (const variant of scripts) {
    for (let iteration = 0; iteration < iterations; iteration++) {
      const bounds = await application.evaluate(async () => {
        const { target } = globalThis.fixture;
        await target.webContents.executeJavaScript('scrollTo(0,0); window.events={wheel:0,lastDelta:0,moves:0}');
        globalThis.fixture.wheelMessages = 0;
        return target.getBounds();
      });
      await overlay.evaluate((_electron, bounds) => { const { approval } = globalThis.fixture; approval.setBounds(bounds); approval.show(); approval.focus(); }, bounds);
      await new Promise(resolve => setTimeout(resolve, 250));
      assert.equal(await overlay.evaluate(() => globalThis.fixture.approval.isFocused()), true, 'Overlay must cover and focus before dispatch; stop on interference');
      const target = await native(variant.text, { action: 'inspect', hwnd: identity.hwnd });
      assert.equal(target.pid, identity.pid, 'Refuse input unless target belongs to the isolated fixture process');
      assert.equal(target.hwnd, identity.hwnd);
      assert.equal(application.process().exitCode, null, 'Fixture must still be running');
      const result = await native(variant.text, { target, hwnd: identity.hwnd, action: 'scroll', frame_id: 'isolated-fixture', x: 500, y: 500, steps: -3 });
      assert.equal(result.sent, true, 'Stop on any native guard/input failure');
      await new Promise(resolve => setTimeout(resolve, 700));
      const observed = await application.evaluate(async () => ({
        ...(await globalThis.fixture.target.webContents.executeJavaScript('({y:scrollY,...window.events})')),
        wheelMessages: globalThis.fixture.wheelMessages,
      }));
      const row = { variant: variant.name, iteration, sent: result.sent, ...observed };
      results.push(row); console.log(JSON.stringify(row));
      writeFileSync(join(output, 'result.json'), JSON.stringify(results, null, 2));
    }
  }
  writeFileSync(join(output, 'result.json'), JSON.stringify(results, null, 2));
  if (!compare) assert.ok(results.every(row => row.wheel > 0 && row.y > 0), 'Queued wheel must visibly scroll the isolated page');
} finally {
  if (overlay) await overlay.close();
  if (application) await application.close();
}
