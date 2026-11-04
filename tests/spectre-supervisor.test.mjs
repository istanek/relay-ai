import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tempWorkspace } from './helpers.mjs';

test('an independent process records a real blocked event loop and recovery without stopping the parent', { timeout: 30000 }, async t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const log = join(temp.path, 'spectre.log'), script = join(temp.path, 'parent.mjs');
  const module = pathToFileURL(join(process.cwd(), 'electron/spectre-supervisor.js')).href;
  writeFileSync(script, `import {startSpectreSupervisor} from ${JSON.stringify(module)};\n` +
    `const deadline=setTimeout(()=>process.exit(2),15000);\n` +
    `const watcher=startSpectreSupervisor({logPath:${JSON.stringify(log)},intervalMs:100,thresholdMs:600,onRecovered:()=>process.stdout.write('recovered\\n'),onReady:()=>{clearTimeout(deadline);setTimeout(()=>{process.stdout.write('blocking\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2500);process.stdout.write('unblocked\\n');},100);setTimeout(()=>{watcher.stop();process.stdout.write('stopped\\n');},4500);}});\n`);
  const child = spawn(process.execPath, [script], { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code)); });
  const deadline = Date.now() + 20000;
  while (!(existsSync(log) && readFileSync(log, 'utf8').includes('unresponsive'))) {
    if (Date.now() > deadline) throw new Error(`Observer did not record the block: ${stdout} ${stderr}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.match(stdout, /blocking/); assert.doesNotMatch(stdout, /unblocked/, 'Detection happened while the parent was still blocked');
  assert.equal(await exited, 0, stderr);
  const events = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => event.event), ['unresponsive', 'responsive']);
  assert.match(stdout, /recovered/); assert.match(stdout, /stopped/);
});

test('an unexpectedly killed observer is replaced, and stopping prevents another restart', { timeout: 30000 }, async t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const log = join(temp.path, 'spectre.log'), script = join(temp.path, 'restart-parent.mjs');
  const module = pathToFileURL(join(process.cwd(), 'electron/spectre-supervisor.js')).href;
  writeFileSync(script, `import {startSpectreSupervisor} from ${JSON.stringify(module)};\n` +
    `let count=0;const deadline=setTimeout(()=>process.exit(2),20000);const watcher=startSpectreSupervisor({logPath:${JSON.stringify(log)},intervalMs:100,thresholdMs:600,restartDelayMs:100,onStarted:pid=>{count++;process.stdout.write('started '+pid+'\\n');if(count===1)process.kill(pid);if(count===2){setTimeout(()=>watcher.stop(),300);setTimeout(()=>{clearTimeout(deadline);process.stdout.write('total '+count+'\\n');},1600);}}});\n`);
  const child = spawn(process.execPath, [script], { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  assert.equal(code, 0, stderr);
  const pids = [...stdout.matchAll(/started (\d+)/g)].map(match => match[1]);
  assert.equal(pids.length, 2, stdout); assert.notEqual(pids[0], pids[1]); assert.match(stdout, /total 2/);
});

test('the observer records an unexpected parent disconnect and exits rather than becoming orphaned', { timeout: 30000 }, async t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const log = join(temp.path, 'spectre.log'), script = join(temp.path, 'parent-exit.mjs');
  const module = pathToFileURL(join(process.cwd(), 'electron/spectre-supervisor.js')).href;
  writeFileSync(script, `import {startSpectreSupervisor} from ${JSON.stringify(module)};\n` +
    `startSpectreSupervisor({logPath:${JSON.stringify(log)},intervalMs:100,thresholdMs:600,onReady:pid=>process.stdout.write('ready '+pid+'\\n')});setInterval(()=>{},1000);\n`);
  const parent = spawn(process.execPath, [script], { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  let pid;
  t.after(() => { if (parent.exitCode === null) parent.kill(); if (pid) try { process.kill(pid); } catch { /* Already exited. */ } });
  let stdout = ''; parent.stdout.on('data', chunk => { stdout += chunk; });
  const exited = new Promise((resolve, reject) => { parent.once('error', reject); parent.once('exit', resolve); });
  const deadline = Date.now() + 20000;
  while (!/ready \d+/.test(stdout)) {
    if (Date.now() > deadline) throw new Error('Observer did not become ready.');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  pid = Number(/ready (\d+)/.exec(stdout)[1]);
  parent.kill(); await exited;
  while (!(existsSync(log) && readFileSync(log, 'utf8').includes('parent_disconnected'))) {
    if (Date.now() > deadline) throw new Error('Observer did not record the parent disconnect.');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  while (true) {
    try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') break; throw error; }
    if (Date.now() > deadline) throw new Error('Observer remained running after its parent exited.');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  pid = undefined;
});
