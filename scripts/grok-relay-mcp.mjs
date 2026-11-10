/** Run on the MCP client's computer. Relay stays on the Windows/Mac host. */
import { readFileSync, statSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

try {
  const url = new URL(process.env.RELAY_BRIDGE_URL || "");
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/mcp"
    || !(url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) throw new Error("Invalid bridge URL.");
  const file = process.env.RELAY_BRIDGE_TOKEN_FILE;
  if (!file || !statSync(file).isFile() || process.platform !== "win32" && (statSync(file).mode & 0o077)) throw new Error("Use a private token file (0600 on Unix).");
  const token = readFileSync(file, "utf8").trim();
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error("Invalid bridge credential.");
  const upstream = new Client({ name: "grok-relay-connector", version: "0.1.0" });
  await upstream.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` }, redirect: "error" }, reconnectionOptions: { maxRetries: 0 } }));
  const server = new Server({ name: "relay-task-bridge", version: "0.1.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => upstream.listTools());
  server.setRequestHandler(CallToolRequestSchema, request => upstream.callTool({ name: request.params.name, arguments: request.params.arguments }));
  await server.connect(new StdioServerTransport());
  const close = async () => { await upstream.close(); await server.close(); };
  process.once("SIGINT", () => { void close(); }); process.once("SIGTERM", () => { void close(); });
  server.onclose = () => { void upstream.close(); };
} catch {
  // Never print headers, tokens, model responses or SDK errors containing them.
  process.stderr.write("Relay connector could not connect. Check the bridge URL, private token file, host availability and Remote control settings.\n");
  process.exitCode = 1;
}
