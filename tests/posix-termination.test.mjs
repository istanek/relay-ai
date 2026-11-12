import test from 'node:test';
import assert from 'node:assert/strict';
import { startWorkspaceCommand } from '../lib/tools/workspace.ts';
import { tempWorkspace } from './helpers.mjs';

test('POSIX commands retain empty-group proof after natural exit and cancellation', { skip: process.platform === 'win32' }, async () => {
  const temp = tempWorkspace();
  try {
    for (const cancel of [false, true]) {
      const controller = new AbortController();
      const result = await startWorkspaceCommand('owned containment regression', 10000, temp.path, controller.signal, {
        program: { executable: process.execPath, args: ['-e', cancel ? 'console.log("ready"); setInterval(()=>{},1000)' : 'process.exit(3)'] },
        onOutput: (_stream, text) => { if (cancel && text.includes('ready')) controller.abort(); },
      });
      assert.equal(result.terminationError || '', '', JSON.stringify(result));
      assert.equal(result.terminationProof?.empty, true, JSON.stringify(result));
      assert.equal(result.cancelled, cancel);
      if (!cancel) assert.equal(result.exitCode, 3);
    }
  } finally { temp.cleanup(); }
});

test('a denied signal does not hide later proof that the real process group exited', { skip: process.platform === 'win32', timeout: 15000 }, async () => {
  const temp = tempWorkspace(), originalKill = process.kill, controller = new AbortController();
  let pid, denied = false;
  process.kill = (target, signal) => {
    if (pid && target === -pid && signal === 'SIGKILL') { denied = true; const error = new Error('signal denied'); error.code = 'EPERM'; throw error; }
    return originalKill(target, signal);
  };
  try {
    const result = await startWorkspaceCommand('owned containment regression', 10000, temp.path, controller.signal, {
      program: { executable: process.execPath, args: ['-e', 'console.log("ready"); setTimeout(()=>process.exit(0),400)'] },
      onStart: value => { pid = value; },
      onOutput: (_stream, text) => { if (text.includes('ready')) controller.abort(); },
    });
    assert.equal(denied, true, 'The real child was still running when its signal was denied.');
    assert.equal(result.cancelled, true); assert.equal(result.terminationProof?.empty, true);
    assert.equal(result.terminationError || '', '', 'Closed streams and an empty group supersede a failed signal.');
  } finally {
    process.kill = originalKill;
    if (pid) try { originalKill(-pid, 'SIGKILL'); } catch { /* Already gone. */ }
    temp.cleanup();
  }
});
