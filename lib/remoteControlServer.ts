import { createServer, type Server } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { remoteControlConfig, remoteTokenAccepted } from "./remoteControlSettings";
import { remoteCatalog, remoteTaskStatus, stopRemoteTask, submitRemoteTask } from "./remoteTasks";
import { maskKnownSecrets } from "./secretValues";

type Runtime = { server?: Server; port?: number; error: string; pending: Promise<void>; window: number; calls: number };
const shared = globalThis as typeof globalThis & { relayRemoteServer?: Runtime; __sparkStopRemoteControl?: () => Promise<void> };
const state = shared.relayRemoteServer ??= { error: "", pending: Promise.resolve(), window: 0, calls: 0 };
export function remoteControlState() { return { listening: Boolean(state.server?.listening), port: state.port ?? null, error: state.error, bindAddress: "127.0.0.1" }; }
function mcpServer() {
  const server = new McpServer({ name: "relay-task-bridge", version: "0.1.0" });
  const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
  const call = (work: () => unknown) => { try { return result(work()); } catch (e) { return { ...result({ error: maskKnownSecrets(e instanceof Error ? e.message : "Remote action failed.").slice(0, 2000) }), isError: true }; } };
  server.registerTool("relay_catalog", { description: "List owner-approved projects and model profiles. A profile is a choice, not proof its model is loaded. No automatic cloud fallback.", inputSchema: {}, annotations: { readOnlyHint: true } }, () => call(remoteCatalog));
  server.registerTool("relay_submit_task", { description: "Start a task in an approved Relay project. Choose an approved profile. Supply one stable requestId and reuse it for all retries of this exact request. Returns immediately; poll status/result. Disconnecting does not stop work. Tool approvals must be answered in Relay.", inputSchema: {
    requestId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), projectId: z.string().min(1).max(64), profileId: z.string().min(1).max(64), prompt: z.string().min(1).max(24000),
  }, annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: true } }, args => call(() => submitRemoteTask(args)));
  server.registerTool("relay_task_status", { description: "Read the current attempt status and approval count for a remote task. Running is not evidence of completion.", inputSchema: { taskId: z.string().min(1).max(80) }, annotations: { readOnlyHint: true } }, ({ taskId }) => call(() => remoteTaskStatus(taskId)));
  server.registerTool("relay_task_result", { description: "Read a remote task's terminal answer and status. A stopped/failed/needs_review result must not be reported as successful completion. Does not expose arbitrary host files.", inputSchema: { taskId: z.string().min(1).max(80) }, annotations: { readOnlyHint: true } }, ({ taskId }) => call(() => remoteTaskStatus(taskId, true)));
  server.registerTool("relay_stop_task", { description: "Explicitly stop this remote task and its owned work through Relay's normal Stop lifecycle. It does not restart automatically.", inputSchema: { taskId: z.string().min(1).max(80) }, annotations: { readOnlyHint: false, idempotentHint: true } }, ({ taskId }) => call(() => stopRemoteTask(taskId)));
  return server;
}
async function closeListener() {
  const server = state.server; state.server = undefined; state.port = undefined;
  if (server) await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
}
/** Separate opt-in loopback listener. The desktop HTTP session/perimeter is never exposed. */
export function syncRemoteControlServer(): Promise<void> {
  const next = state.pending.catch(() => {}).then(async () => {
    const config = remoteControlConfig();
    if (!config.enabled) { await closeListener(); state.error = ""; return; }
    if (state.server?.listening && state.port === config.port) return;
    await closeListener();
    state.error = "";
    const server = createServer(async (request, response) => {
      response.setHeader("cache-control", "no-store"); response.setHeader("x-content-type-options", "nosniff");
      const fail = (status: number, error: string) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify({ error })); };
      const current = remoteControlConfig();
      const hosts = [`127.0.0.1:${current.port}`, `localhost:${current.port}`, ...(current.publicUrl ? [new URL(current.publicUrl).host] : [])];
      if (!hosts.includes(request.headers.host || "") || request.url !== "/mcp" || request.headers.origin) { fail(403, "Invalid bridge request."); return; }
      if (!remoteTokenAccepted(request.headers.authorization)) { response.setHeader("www-authenticate", "Bearer"); fail(401, "Bridge authorization required."); return; }
      if (request.method !== "POST") { fail(405, "Use MCP POST requests."); return; }
      if (Date.now() - state.window > 60000) { state.window = Date.now(); state.calls = 0; }
      if (++state.calls > 120) { response.setHeader("retry-after", "60"); fail(429, "Bridge request limit reached."); return; }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: 65536 });
      const mcp = mcpServer();
      response.on("close", () => { void mcp.close().catch(() => {}); });
      try { await mcp.connect(transport); await transport.handleRequest(request, response); }
      catch { if (!response.headersSent) fail(500, "Bridge request failed."); else response.end(); }
    });
    server.requestTimeout = 10000; server.headersTimeout = 10000; server.keepAliveTimeout = 5000;
    try {
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(config.port, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); }); });
      state.server = server; state.port = config.port;
      server.on("error", () => { state.error = "The remote listener failed. Disable and enable it in Settings."; });
      server.unref();
    } catch { state.error = "The remote listener could not start. Choose an unused port."; server.close(); }
  });
  state.pending = next; return next;
}
export async function stopRemoteControlServer() { await state.pending.catch(() => {}); await closeListener(); }
shared.__sparkStopRemoteControl = stopRemoteControlServer;
