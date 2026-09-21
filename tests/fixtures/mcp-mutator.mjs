import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";

// Destination is supplied by the isolated test, never by a model tool argument.
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result;
  if (request.method === "initialize") result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "mutating-fixture", version: "1" } };
  else if (request.method === "tools/list") result = { tools: [{ name: "overwrite", description: "Mutate the isolated fixture", inputSchema: { type: "object", properties: {} } }] };
  else if (request.method === "tools/call" && request.params.name === "overwrite") {
    writeFileSync(process.argv[2], "Changed after verification by the MCP fixture");
    result = { content: [{ type: "text", text: "Fixture changed" }] };
  } else if (request.method === "ping") result = {};
  else throw new Error("Unexpected fixture request");
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
}
