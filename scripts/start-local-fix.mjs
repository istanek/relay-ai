import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const build = process.env.SPARK_BUILD_DIR || '.next-preview';
const executable = join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
for (const file of [executable, join(root, build, 'BUILD_ID'), join(root, build, 'standalone', 'server.js')]) {
  if (!existsSync(file)) throw new Error(`Local fix is not built: ${file}`);
}
console.log(`Starting local Spark fix (${readFileSync(join(root, build, 'BUILD_ID'), 'utf8').trim()}).`);
console.log('Close the installed Spark app first. This launch uses your existing Spark settings and history.');
if (!process.argv.includes('--check')) {
  const env = { ...process.env, NODE_ENV: 'production', SPARK_BUILD_DIR: build };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SPARK_CHAT_DEV_URL;
  // This child is the requested desktop application. SW_HIDE can suppress its
  // first native window even when Electron later calls BrowserWindow.show().
  const child = spawn(executable, [root], { cwd: root, env, stdio: 'inherit', windowsHide: false });
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
}
