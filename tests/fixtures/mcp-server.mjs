import { createInterface } from "node:readline";
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  try {
    const request = JSON.parse(line); if (request.id === undefined) continue;
    let result;
    if (request.method === "initialize") result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "spark-test", version: "1" } };
    else if (request.method === "tools/list") result = { tools: [{ name: "echo", description: "Return supplied text", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] };
    else if (request.method === "tools/call") result = { content: [{ type: "text", text: String(request.params.arguments.text) }] };
    else if (request.method === "ping") result = {};
    else { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Unsupported" } }) + "\n"); continue; }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
  } catch { process.exitCode = 1; }
}
