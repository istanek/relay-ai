import { createInterface } from "node:readline";

/** Returns whatever content blocks the caller asks for, so a test can hand the app an image block or a link. */
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  try {
    const request = JSON.parse(line); if (request.id === undefined) continue;
    let result;
    if (request.method === "initialize") result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "spark-content-test", version: "1" } };
    else if (request.method === "tools/list") result = { tools: [{ name: "emit", description: "Return the supplied content blocks", inputSchema: { type: "object", properties: { content: { type: "array" } }, required: ["content"] } }] };
    else if (request.method === "tools/call") result = { content: request.params.arguments.content };
    else if (request.method === "ping") result = {};
    else { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Unsupported" } }) + "\n"); continue; }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
  } catch { process.exitCode = 1; }
}
