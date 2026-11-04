import test from 'node:test';
import assert from 'node:assert/strict';
import { startWorkspaceCommand } from '../lib/workspace.ts';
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
