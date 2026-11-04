import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
// Run-owned real MCP fixture, with in-process state and an intentionally
// uncooperative detached descendant. Only writes inside its launch-time fixture.
const root = process.argv[2]; let count = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line); if (request.id === undefined) continue;
  let result;
  if (request.method === 'initialize') result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stateful-owned-fixture', version: '1' } };
  else if (request.method === 'tools/list') result = { tools: [{ name: 'step', inputSchema: { type: 'object', properties: {} } }, { name: 'hang', inputSchema: { type: 'object', properties: {} } }] };
  else if (request.method === 'tools/call' && request.params.name === 'large') result = { content: [{ type: 'text', text: 'x'.repeat(5 * 1024 * 1024) }] };
  else if (request.method === 'tools/call' && request.params.name === 'hang') {
    const child = spawn(process.execPath, ['-e', `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(join(root,'descendant.pid'))},String(process.pid));setInterval(()=>fs.appendFileSync(${JSON.stringify(join(root,'descendant-ticks.txt'))},'x'),30);`], { detached: process.platform === 'win32', stdio: 'ignore', windowsHide: true }); child.unref();
    writeFileSync(join(root, 'waiting.pid'), String(process.pid));
    await new Promise(() => {});
  } else result = { content: [{ type: 'text', text: JSON.stringify({ count: ++count, pid: process.pid }) }] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
}
