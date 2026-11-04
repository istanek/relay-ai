import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
// Actual local MCP process: records one effect, then loses its response.
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line); if (request.id === undefined) continue;
  let result;
  if (request.method === 'initialize') result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'lost-response-fixture', version: '1' } };
  else if (request.method === 'tools/list') result = { tools: [{ name: 'send', inputSchema: { type: 'object', properties: {} } }] };
  else if (request.method === 'tools/call') { writeFileSync(process.argv[2], '1'); process.exit(0); }
  else result = {};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
}
