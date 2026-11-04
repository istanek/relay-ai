import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { tempWorkspace } from './helpers.mjs';
import { startSpectreSupervisor } from '../electron/spectre-supervisor.js';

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

test('the independent observer reads changing evidence, approval and Stop from a real read-only database', { timeout: 30000 }, async t => {
  const temp = tempWorkspace(), path = join(temp.path, 'activity.db'), log = join(temp.path, 'spectre.log');
  const database = new DatabaseSync(path);
  database.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE runs(id TEXT PRIMARY KEY,status TEXT,started INTEGER,ended INTEGER,cancel_requested INTEGER,private TEXT);
    CREATE TABLE run_activity(run_id TEXT PRIMARY KEY,phase TEXT,last_evidence INTEGER,stalled_steps INTEGER);
    CREATE TABLE task_approvals(run_id TEXT,state TEXT,expires INTEGER,private TEXT);
    INSERT INTO runs VALUES('real-run','running',1,NULL,NULL,'PRIVATE_CONTENT');
    INSERT INTO run_activity VALUES('real-run','model_wait',NULL,0);`);
  database.prepare('INSERT INTO runs VALUES(?,?,?,?,?,?)').run('short-run', 'completed', Date.now(), Date.now(), null, 'PRIVATE_CONTENT');
  database.prepare('INSERT INTO run_activity VALUES(?,?,?,?)').run('short-run', 'finishing', 123, 0);
  let pid; const snapshots = [];
  const watcher = startSpectreSupervisor({ logPath: log, databasePath: path, intervalMs: 100, thresholdMs: 3000,
    observationIntervalMs: 100, onStarted: value => { pid = value; }, onObservation: value => { snapshots.push(value); } });
  t.after(() => { watcher.stop(); database.close(); temp.cleanup(); });
  const until = async predicate => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const events = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
      if (predicate(events)) return events;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Observer did not record the expected real database state.');
  };
  await until(events => events.some(event => event.event === 'run_activity' && event.phase === 'model_wait'));
  await until(events => events.some(event => event.event === 'run_activity' && event.runId === 'short-run' && event.status === 'completed' && event.lastEvidenceAt === 123));
  database.exec(`UPDATE run_activity SET phase='step',last_evidence=123456,stalled_steps=4 WHERE run_id='real-run';
    INSERT INTO task_approvals VALUES('real-run','pending',9999999999999,'PRIVATE_APPROVAL');
    UPDATE runs SET cancel_requested=987 WHERE id='real-run';`);
  await until(events => events.some(event => event.event === 'run_activity' && event.lastEvidenceAt === 123456 && event.stopping && event.waitingForApproval));
  const snapshotDeadline = Date.now() + 5000;
  while (!snapshots.some(snapshot => snapshot.runs.some(run => run.runId === 'real-run' && run.stopping && run.waitingForApproval))) {
    if (Date.now() > snapshotDeadline) throw new Error('Updated independent snapshot was not delivered.');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  database.exec("UPDATE runs SET status='stopped' WHERE id='real-run'");
  const events = await until(rows => rows.some(event => event.event === 'run_no_longer_observed' && event.runId === 'real-run'));
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_CONTENT|PRIVATE_APPROVAL/);
  assert.equal(database.prepare('SELECT private FROM runs').get().private, 'PRIVATE_CONTENT');
  watcher.stop();
  if (pid) {
    const deadline = Date.now() + 5000;
    while (true) {
      try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') break; throw error; }
      if (Date.now() > deadline) throw new Error('Observer did not stop.');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
});

test('an unavailable database is reported once and observed after it becomes available', { timeout: 30000 }, async t => {
  const temp = tempWorkspace(), path = join(temp.path, 'late.db'), log = join(temp.path, 'spectre.log');
  let database;
  const watcher = startSpectreSupervisor({ logPath: log, databasePath: path, intervalMs: 100, thresholdMs: 3000, observationIntervalMs: 100 });
  t.after(() => { watcher.stop(); database?.close(); temp.cleanup(); });
  const until = async predicate => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const events = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
      if (predicate(events)) return events;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Observer did not recover its database connection.');
  };
  await until(events => events.some(event => event.event === 'activity_unavailable'));
  database = new DatabaseSync(path);
  database.exec(`CREATE TABLE runs(id TEXT PRIMARY KEY,status TEXT,started INTEGER,ended INTEGER,cancel_requested INTEGER);
    CREATE TABLE run_activity(run_id TEXT PRIMARY KEY,phase TEXT,last_evidence INTEGER,stalled_steps INTEGER);
    CREATE TABLE task_approvals(run_id TEXT,state TEXT,expires INTEGER);
    INSERT INTO runs VALUES('late-run','running',1,NULL,NULL);
    INSERT INTO run_activity VALUES('late-run','step',123,0);`);
  const events = await until(rows => rows.some(event => event.event === 'run_activity' && event.runId === 'late-run'));
  assert.equal(events.filter(event => event.event === 'activity_unavailable').length, 1);
  assert.ok(events.some(event => event.event === 'activity_available'));
});
