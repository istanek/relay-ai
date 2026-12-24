import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// How long a preview that reported ready must stay open. Its exit reaches this process only after its report, so one
// that closes right behind the report would otherwise be announced as running.
const SETTLE_MS = 500;

/** A zero exit can mean Electron focused an older instance. Only the requested
 * child confirming its loaded build and visible main window is startup success. */
export async function waitForPreviewStartup(child, statusFile, buildId, timeoutMs = 95000) {
  let failure;
  const onError = error => { failure = error; };
  const onExit = (code, signal) => { failure = new Error(`The requested Relay preview exited before confirming startup (${signal || `exit ${code}`}). Close the installed Relay app, then run this launcher again.`); };
  child.on('error', onError); child.on('exit', onExit);
  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (existsSync(statusFile)) {
        const status = JSON.parse(readFileSync(statusFile, 'utf8'));
        if (status.pid !== child.pid) throw new Error('Preview startup confirmation came from a different process. Startup was not confirmed.');
        if (status.state !== 'ready') throw new Error(status.message || `Preview startup failed: ${status.state}.`);
        if (status.buildId !== buildId || status.visible !== true) throw new Error('The preview did not confirm the requested build and visible window. Startup was not confirmed.');
        if (!failure) await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
        if (failure || child.exitCode !== null || child.signalCode !== null) throw failure || new Error('The preview closed during startup.');
        return status;
      }
      if (failure) throw failure;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Relay preview startup was not confirmed within ${Math.round(timeoutMs / 1000)} seconds (PID ${child.pid}). It may still be starting; inspect or close that preview before retrying. No existing app or model was stopped.`);
  } finally {
    child.off('error', onError); child.off('exit', onExit);
  }
}

async function main() {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const build = process.env.SPARK_BUILD_DIR || '.next-preview';
  const executable = join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron');
  for (const file of [executable, join(root, build, 'BUILD_ID'), join(root, build, 'standalone', 'server.js')]) {
    if (!existsSync(file)) throw new Error(`Local fix is not built: ${file}`);
  }
  const buildId = readFileSync(join(root, build, 'BUILD_ID'), 'utf8').trim();
  console.log(`Starting Relay AI preview (${buildId}).`);
  console.log('Close the installed app first. This launch uses your existing settings and history.');
  if (process.argv.includes('--check')) return;
  const directory = mkdtempSync(join(tmpdir(), 'relay-preview-start-')), statusFile = join(directory, 'status.json');
  const env = { ...process.env, NODE_ENV: 'production', SPARK_BUILD_DIR: build };
  env.RELAY_PREVIEW_LAUNCH_STATUS = statusFile;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SPARK_CHAT_DEV_URL;
  // This child is the requested desktop application. SW_HIDE can suppress its
  // first native window even when Electron later calls BrowserWindow.show().
  const wait = process.argv.includes('--wait');
  const child = spawn(executable, [root], { cwd: root, env, stdio: wait ? 'inherit' : 'ignore', detached: !wait, windowsHide: false });
  // Install the exit listener immediately so --wait cannot miss a close between
  // receiving the startup handshake and starting to wait for the window's exit.
  const ended = new Promise(resolve => { child.once('error', () => resolve(1)); child.once('exit', code => resolve(code ?? 1)); });
  try {
    await waitForPreviewStartup(child, statusFile, buildId);
    console.log(`Relay AI preview is ready (${buildId}, PID ${child.pid}).`);
    if (wait) process.exitCode = await ended;
  } finally {
    child.unref();
    // These are only the two fixed files inside this launch's private temp dir.
    for (const file of [statusFile, statusFile + '.tmp']) rmSync(file, { force: true });
    rmdirSync(directory);
  }
}

const invoked = process.argv[1] && resolve(process.argv[1]), own = fileURLToPath(import.meta.url);
if (invoked && (process.platform === 'win32' ? invoked.toLowerCase() === own.toLowerCase() : invoked === own)) {
  await main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
