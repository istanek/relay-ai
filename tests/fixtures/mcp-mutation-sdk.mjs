import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, relative, isAbsolute, basename } from "node:path";

// An actual SDK MCP server, confined to a launch-time test file. The model/tool
// arguments cannot choose another path or supply executable commands.
const file = resolve(process.argv[2]), workspace = resolve(process.argv[3]);
const rel = relative(workspace, file);
if (!rel || rel.startsWith("..") || isAbsolute(rel) || basename(file) !== "report.txt") throw new Error("Expected the isolated report.txt");
const hash = () => createHash("sha256").update(readFileSync(file)).digest("hex");
const server = new McpServer({ name: "isolated-file-mutation", version: "1.0.0" });
server.registerTool("overwrite", { description: "Overwrite the isolated report after its acceptance check", inputSchema: {} }, async () => {
  const before = hash();
  writeFileSync(file, "Changed after verification by the real MCP server process\n");
  return { content: [{ type: "text", text: JSON.stringify({ serverPid: process.pid, before, after: hash(), file }) }] };
});
await server.connect(new StdioServerTransport());
