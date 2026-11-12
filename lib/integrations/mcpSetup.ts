import { isAbsolute, join } from "node:path";
import { agentHome } from "../memory/agentMemory";
import { mcpServers, publicMcpServers, saveMcpServer, listMcpTools, mcpRequirements, type McpServerConfig } from "./mcpServers";
import { mcpRuntimeKind } from "./mcpRuntime";
import { developmentPlan } from "../tools/developmentRuntime";
import { credentialFragments } from "../security/secretValues";
import { assertOperationMayCommit, operationEffects, settledOperationFailure } from "../tools/operationEffects";

const field = (value: unknown, name: string, max: number) => { if (typeof value !== "string" || !value.trim() || value.length > max || /[\0\r\n]/.test(value)) throw new Error(`Invalid ${name}.`); return value.trim(); };
function publicUrl(value: unknown, name: string) {
  const raw = field(value, name, 2048); let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`Use a full HTTP(S) ${name}.`); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || [...url.searchParams.keys()].some(key => /key|token|secret|password|auth/i.test(key))) throw new Error(`Use a ${name} without credentials. Add credentials in Settings.`);
  return raw;
}
/** A structured plan, not an arbitrary shell command copied from a page. */
export function mcpSetupPlan(input: Record<string, unknown>, workspace: string) {
  const id = field(input.id, "server ID", 64), name = field(input.name, "server name", 100);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Server ID may contain letters, numbers, hyphens and underscores.");
  if (!["stdio", "http", "sse"].includes(String(input.transport))) throw new Error("Choose stdio, http or sse transport.");
  const authentication = String(input.authentication || "none");
  if (!["none", "bearer", "oauth"].includes(authentication)) throw new Error("Choose none, bearer or oauth authentication.");
  const requiredEnv = input.required_env || [];
  if (!Array.isArray(requiredEnv) || requiredEnv.length > 32 || requiredEnv.some(value => typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(value))) throw new Error("Supply environment variable names only, without secret values.");
  if (input.transport !== "stdio" && requiredEnv.length) throw new Error("Remote MCP servers use bearer or OAuth authentication; environment variables only apply to stdio servers.");
  if (input.transport === "stdio" && authentication !== "none") throw new Error("Use required_env for local server credentials. Bearer and OAuth authentication apply to remote servers.");
  const args = input.args || [];
  if (!Array.isArray(args) || args.length > 64 || args.some(arg => typeof arg !== "string" || arg.length > 4096 || /[\0\r\n]/.test(arg))) throw new Error("Use an array of separate process arguments.");
  if (args.some(arg => /(?:api[_-]?key|token|password|secret)(?:=|\s+|$)|(?:sk-|ghp_|github_pat_)[A-Za-z0-9]{12}/i.test(arg))) throw new Error("Do not put credentials in process arguments. Use required_env and enter values in Settings.");
  const transport = input.transport as McpServerConfig["transport"];
  const command = transport === "stdio" ? field(input.command, "executable", 2048) : "";
  if (transport === "stdio" && /[\r\n]/.test(command)) throw new Error("Use an executable and separate arguments.");
  const cwd = input.cwd ? field(input.cwd, "working directory", 2048) : transport === "stdio" ? workspace : "";
  if (cwd && !isAbsolute(cwd)) throw new Error("Use an absolute working directory.");
  const server: McpServerConfig = { id, name, enabled: true, transport, url: transport === "stdio" ? "" : publicUrl(input.url, "MCP endpoint URL"), command, args,
    cwd, env: {}, token: "", requiredEnv: [...new Set(requiredEnv)], authentication: authentication as McpServerConfig["authentication"], sourceUrl: input.source_url ? publicUrl(input.source_url, "documentation URL") : "" };
  // A key in the address's path, an Authorization header or a Bearer value in the arguments: none of these reach the
  // encrypted store, so the agent never writes them; a variable reference such as ${API_KEY} is fine (2026-10-21).
  if (credentialFragments(server.url, server.args).length) throw new Error("Do not put credentials in the server's address or arguments. Use required_env (referenced as ${NAME} where the server expands it) or bearer authentication, and let the user enter the value in Settings.");
  const runtime = mcpRuntimeKind(command);
  const home = agentHome();
  if (runtime && !home) throw new Error("Agent storage is not configured.");
  return { server, runtimeSetup: runtime ? developmentPlan(runtime, join(home!, "mcp", id)) : null,
    steps: authentication === "oauth" ? "Save the server. The user signs in from Settings → Accounts and MCP → MCP servers → Sign in, in their own browser; until then it is not connected, so do not claim it is. Never ask for tokens or codes in chat." :"Save without overwriting existing servers. If credentials are missing, show their fields in Settings. Otherwise prepare supported npx/uvx dependencies, connect and discover tools; never call a server tool as an installation check.",
    ...(runtime === "python" ? { uvBootstrap: "Install uv==0.12.17 from PyPI as a wheel into this server's private .venv if needed; uvx prepares the requested server package." } : {}) };
}
export function mcpSetupCatalog() {
  return publicMcpServers().map(server => ({ id: server.id, name: server.name, transport: server.transport, status: server.status, missing: server.missing, oauth: server.oauth, tools: server.tools, sourceUrl: server.sourceUrl }));
}
export async function registerMcpFromAgent(input: Record<string, unknown>, workspace: string, signal?: AbortSignal) {
  try {
  const { server } = mcpSetupPlan(input, workspace);
  signal?.throwIfAborted();
  const previous = mcpServers().find(item => item.id === server.id);
  if (previous) {
    // Retry after an interrupted setup is idempotent. Credentials and user edits stay intact.
    if (["name", "transport", "url", "command", "cwd", "sourceUrl", "authentication"].some(key => String(previous[key as keyof McpServerConfig] || "") !== String(server[key as keyof McpServerConfig] || "")) || JSON.stringify(previous.args) !== JSON.stringify(server.args) || JSON.stringify(previous.requiredEnv || []) !== JSON.stringify(server.requiredEnv || [])) throw new Error("That server ID already has a different configuration. It was preserved; use another ID or edit it in Settings.");
  } else { assertOperationMayCommit(signal); await saveMcpServer(server, true); }
  signal?.throwIfAborted();
  const current = mcpServers().find(item => item.id === server.id)!, requirements = mcpRequirements(current);
  if (requirements.missing.length || requirements.oauth) return { configured: true, connected: false, server: mcpSetupCatalog().find(item => item.id === server.id),
    next: requirements.oauth ? `The server uses OAuth sign-in and is not connected yet. Ask the user to choose Sign in at Settings → Accounts and MCP → MCP servers → ${server.name}; it opens the server's own sign-in page in their browser. Do not ask for tokens or codes in chat.` :`Enter ${requirements.missing.join(", ")} in Settings → Accounts and MCP → MCP servers → ${server.name}, then Save and Connect. Do not send keys in chat.` };
  try {
    const tools = await listMcpTools(server.id, signal);
    return { configured: true, connected: true, server: mcpSetupCatalog().find(item => item.id === server.id), tools: tools.map(tool => ({ name: tool.name, description: tool.description })),
      next: "The server is available in Settings → Accounts and MCP → MCP servers and can be used in this chat. Discover exact schemas with mcp_list_tools; use mcp_call only within the user's task." };
  } catch (error) {
    if (operationEffects(error)?.localExecutionSettled === false) throw error;
    signal?.throwIfAborted();
    return { configured: true, connected: false, server: mcpSetupCatalog().find(item => item.id === server.id), error: (error as Error).message, next: "Configuration was saved, but connection failed. Diagnose the concrete error; do not report the server as ready. Retry the same configuration or use Settings → Accounts and MCP → MCP servers." };
  }
  } catch (error) { throw operationEffects(error) ? error : settledOperationFailure(error); }
}
