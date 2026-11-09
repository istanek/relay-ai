import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitForPreviewStartup } from '../scripts/start-local-fix.mjs';

// Native child processes exercise exit/event races and the launch receipt.
// These protocol regressions supplement the actual Electron launcher proof.
function child(t, mode) {
  const directory = mkdtempSync(join(tmpdir(), 'relay-startup-test-')), status = join(directory, 'status.json');
  const script = `const {writeFileSync,renameSync}=require('node:fs');
    const [path,mode]=process.argv.slice(1);
    if(mode==='exit') process.exit(0);
    setTimeout(()=>{
      const value=mode==='blocked'?{state:'blocked',message:'Another Relay instance is already using this profile.'}
        :mode==='failed'?{state:'failed',message:'The requested app could not load.'}
        :{state:'ready',visible:mode!=='hidden',buildId:mode==='wrong-build'?'old-build':'new-build'};
      value.pid=mode==='wrong-pid'?process.pid+1:process.pid;
      writeFileSync(path+'.tmp',JSON.stringify(value));renameSync(path+'.tmp',path);
      if(mode==='ready-then-exit') process.exit(0);
    }, mode==='never'?5000:100);
    setTimeout(()=>process.exit(0),6000);`;
  const processChild = spawn(process.env.SPARK_TEST_NODE || process.execPath, ['-e', script, status, mode], { stdio: 'ignore', windowsHide: true });
  t.after(async () => {
    if (processChild.exitCode === null && processChild.signalCode === null) {
      const ended = new Promise(resolve => processChild.once('exit', resolve));
      processChild.kill(); await ended;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  return { processChild, status };
}

test('startup succeeds only for the matching live child, requested build and visible window', async t => {
  const { processChild, status } = child(t, 'ready');
  const result = await waitForPreviewStartup(processChild, status, 'new-build', 2500);
  assert.equal(result.pid, processChild.pid); assert.equal(result.buildId, 'new-build');
  assert.equal(processChild.exitCode, null, 'launcher confirmation does not wait for or stop the app');
});

for (const [mode, message] of [
  ['exit', /exited before confirming startup.*exit 0/],
  ['blocked', /Another Relay instance/],
  ['failed', /could not load/],
  ['wrong-build', /requested build and visible window/],
  ['wrong-pid', /different process/],
  ['hidden', /requested build and visible window/],
  ['ready-then-exit', /closed during startup|exited before confirming/],
]) test(`startup refuses ${mode}`, async t => {
  const { processChild, status } = child(t, mode);
  await assert.rejects(waitForPreviewStartup(processChild, status, 'new-build', 2500), message);
});

test('startup timeout reports uncertainty and never kills the child', async t => {
  const { processChild, status } = child(t, 'never');
  await assert.rejects(waitForPreviewStartup(processChild, status, 'new-build', 150), /startup was not confirmed/);
  assert.equal(processChild.exitCode, null); assert.equal(processChild.killed, false);
});
