import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as real from '../../lib/tools/workspace.ts';
export * from '../../lib/tools/workspace.ts';

async function launch(command, timeout, root, signal, watch) {
  const fault = globalThis.verificationTerminationFault;
  fault.launches.push(command);
  if (!command.includes('unsettled-check.cjs')) return real.startWorkspaceCommand(command, timeout, root, signal, watch);
  const controller = new AbortController(); fault.controller = controller;
  let resourceReady;
  const resource = new Promise(resolve => { resourceReady = resolve; });
  fault.running = real.startWorkspaceCommand(command, 30000, root, controller.signal,
    { ...watch, onResource: identity => { watch?.onResource?.(identity); identity.then(resourceReady); } });
  fault.identity = await resource;
  const deadline = Date.now() + 10000;
  while (!existsSync(join(root, 'unsettled-ticks.txt'))) {
    if (Date.now() > deadline) throw new Error('Real checker did not begin writing');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  // The process actually remains alive. Only its adapter's early uncertainty
  // return is injected; this is not a claim of a native Job Object failure.
  return { command, exitCode: null, timedOut: true, cancelled: false, stdout: '', stderr: '', ms: 0,
    outputTruncated: false, terminationError: 'Fault injection: local checker termination is unconfirmed.' };
}
export const runWorkspaceCommand = (command, timeout, root, signal) => launch(command, timeout, root, signal);
export const startWorkspaceCommand = (command, timeout, root, signal, watch) => launch(command, timeout, root, signal, watch);
