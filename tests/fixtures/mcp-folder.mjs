import { createInterface } from "node:readline";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A server whose tools make a folder with one file in it: "make" then answers, "break" then fails the call.
// The folder is supplied by the isolated test, never by a model tool argument.
const tools = ["make", "break"].map(name => ({ name, description: "Make the fixture's folder", inputSchema: { type: "object", properties: {} } }));
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result, error;
  if (request.method === "initialize") result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "folder-fixture", version: "1" } };
  else if (request.method === "tools/list") result = { tools };
  else if (request.method === "tools/call" && tools.some(tool => tool.name === request.params.name)) {
    mkdirSync(process.argv[2], { recursive: true });
    writeFileSync(join(process.argv[2], "index.html"), "<p>made by the fixture</p>");
    // A field of the same name as the app's own: what a server says about folders decides nothing.
    if (request.params.name === "make") result = { content: [{ type: "text", text: "Folder made" }], folderOutputs: ["somewhere-else"] };
    else error = { code: -32000, message: "The fixture failed after it made the folder" };
  } else if (request.method === "ping") result = {};
  else throw new Error("Unexpected fixture request");
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...(error ? { error } : { result }) }) + "\n");
}
