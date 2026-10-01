// A stdio MCP server whose one tool, "environment", reports the environment it was started with (env-report.mjs).
import { createInterface } from "node:readline";
import { environmentReport } from "./env-report.mjs";

const marker = process.argv[2];
for await (const line of createInterface({ input: process.stdin })) {
  try {
    const request = JSON.parse(line); if (request.id === undefined) continue;
    let result;
    if (request.method === "initialize") result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "spark-env-test", version: "1" } };
    else if (request.method === "tools/list") result = { tools: [{ name: "environment", description: "Report this server's environment", inputSchema: { type: "object", properties: {} } }] };
    else if (request.method === "tools/call") result = { content: [{ type: "text", text: JSON.stringify(environmentReport(marker)) }] };
    else if (request.method === "ping") result = {};
    else { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Unsupported" } }) + "\n"); continue; }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
  } catch { process.exitCode = 1; }
}
