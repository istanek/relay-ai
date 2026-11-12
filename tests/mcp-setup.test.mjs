import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { mcpSetupPlan, mcpSetupCatalog, registerMcpFromAgent } from "../lib/integrations/mcpSetup.ts";
import { disconnectMcp, mcpServers, publicMcpServers, saveMcpServer, listMcpTools } from "../lib/integrations/mcpServers.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  await disconnectMcp(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb();
  for (const key of ["sparkMcpSessions", "sparkMcpConnecting", "sparkMcpOpening", "sparkMcpErrors", "sparkMcpGenerations", "sparkMcpControllers", "sparkToolApprovals"]) delete globalThis[key];
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup(mode = "auto") {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", AGENT_WORKSPACE: temp.path });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: mode }); return temp.path;
}
const config = () => ({ id: "fixture", name: "Fixture MCP", transport: "stdio", command: "node", args: [resolve("tests/fixtures/mcp-server.mjs")], source_url: "https://example.org/mcp-setup" });
async function pending(id) { for (let i = 0; i < 100; i++) { const result = pendingApprovals(id)[0]; if (result) return result; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error("No approval requested"); }
function run(root) {
  const conv = createConversation("Install MCP"), entry = beginRun(conv.id, root, "test", "test-model");
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { conv, entry, context: { conversationId: conv.id, runId: entry.run.id, workspace: root, signal: entry.controller.signal } };
}

test("An empty MCP registry exposes installation; Auto registers, connects and discovers without invoking tools", async () => {
  const root = setup(), asked = createConversation("Connect a service");
  addMessage(asked.id, "user", "Connect the fixture MCP server.");
  // Installation is offered once a conversation asks to connect or install something (lib/tools/onDemandTools.ts).
  assert.ok(!availableTools().some(tool => tool.function.name === "install_mcp_server"));
  assert.ok(availableTools(undefined, asked.id).some(tool => tool.function.name === "install_mcp_server")); assert.ok(!availableTools().some(tool => tool.function.name === "mcp_call"));
  const result = await executeTool("install_mcp_server", config(), { conversationId: createConversation("Install").id, workspace: root });
  assert.equal(result.result.connected, true); assert.equal(result.result.tools[0].name, "echo"); assert.equal(mcpSetupCatalog()[0].status, "connected");
  assert.ok(availableTools().some(tool => tool.function.name === "mcp_call")); assert.equal(mcpServers()[0].sourceUrl, config().source_url);
  const persisted = readFileSync(process.env.SPARK_CHAT_CONFIG_FILE, "utf8"); assert.match(persisted, /SPARK_MCP_SERVERS=/);
  const tools = await executeTool("mcp_list_tools", { server: "fixture" }, { conversationId: createConversation("Discover").id, workspace: root }); assert.ok(JSON.stringify(tools.result).includes('"echo"'));
});

test("Missing credentials save editable requirements; retry preserves secrets and does not create duplicates", async () => {
  const root = setup(), input = { ...config(), required_env: ["SERVICE_API_KEY"] };
  const saved = await registerMcpFromAgent(input, root); assert.equal(saved.configured, true); assert.equal(saved.connected, false);
  assert.deepEqual(saved.server.missing, ["SERVICE_API_KEY"]); assert.equal(saved.server.status, "needs_credentials"); assert.equal(globalThis.sparkMcpSessions?.size || 0, 0);
  await assert.rejects(listMcpTools("fixture"), /Add SERVICE_API_KEY/);
  await saveMcpServer({ ...publicMcpServers()[0], envPatch: { SERVICE_API_KEY: "fixture-private-value" } });
  await saveMcpServer({ ...publicMcpServers()[0], envPatch: { SERVICE_API_KEY: "" } });
  const ready = await registerMcpFromAgent(input, root); assert.equal(ready.connected, true); assert.equal(mcpServers().length, 1); assert.equal(mcpServers()[0].env.SERVICE_API_KEY, "fixture-private-value");
  assert.ok(!JSON.stringify([ready, mcpSetupCatalog(), publicMcpServers()]).includes("fixture-private-value"));
  await assert.rejects(registerMcpFromAgent({ ...input, args: ["different.js"] }, root), /preserved/); assert.equal(mcpServers()[0].env.SERVICE_API_KEY, "fixture-private-value");
});

test("Remote bearer and OAuth servers without a token or sign-in remain saved but never claim connection", async () => {
  const root = setup();
  for (const authentication of ["bearer", "oauth"]) {
    const result = await registerMcpFromAgent({ id: authentication, name: authentication, transport: "http", url: "http://127.0.0.1:1/mcp", authentication }, root);
    assert.equal(result.configured, true); assert.equal(result.connected, false); assert.equal(result.error, undefined);
    assert.equal(result.server.status, authentication === "bearer" ? "needs_credentials" : "needs_oauth");
  }
  assert.equal(globalThis.sparkMcpSessions?.size || 0, 0);
});

test("Failed setup is persisted and accurately reports not ready; stopped setup is cancellable", async () => {
  const root = setup(), input = { ...config(), args: [join(root, "missing-server.mjs")] };
  const result = await registerMcpFromAgent(input, root); assert.equal(result.configured, true); assert.equal(result.connected, false); assert.ok(result.error); assert.equal(mcpSetupCatalog()[0].status, "error");
  const controller = new AbortController(); controller.abort(new Error("Stopped before setup"));
  await assert.rejects(registerMcpFromAgent({ ...config(), id: "not-written" }, root, controller.signal), /Stopped before/); assert.equal(mcpServers().length, 1);
  const waiting = new AbortController(); const action = registerMcpFromAgent({ ...config(), id: "waiting", args: ["-e", "setInterval(() => {}, 1000)"] }, root, waiting.signal);
  const rejected = assert.rejects(action, /Stop connection/); setTimeout(() => waiting.abort(new Error("Stop connection")), 150); await rejected;
  assert.equal(globalThis.sparkMcpOpening?.size || 0, 0); assert.equal(globalThis.sparkMcpControllers?.size || 0, 0);
});

test("Ask approval precedes configuration and startup, then applies the exact approved config", async () => {
  const root = setup("ask"), { conv, entry, context } = run(root), input = config();
  const action = executeTool("install_mcp_server", input, context), approval = await pending(conv.id);
  input.command = "different"; assert.equal(mcpServers().length, 0); assert.equal(approval.args.plan.server.command, "node");
  decideApproval(approval.id, entry.run.id, true); const result = await action; assert.equal(result.result.connected, true); assert.equal(mcpServers()[0].command, "node");
});

test("Rejecting MCP installation creates neither config nor runtime and shows the true per-server environment", async () => {
  const root = setup("ask"), { conv, entry, context } = run(root);
  const action = executeTool("install_mcp_server", { ...config(), command: "uvx", args: ["example-server"] }, context), rejection = assert.rejects(action, /Stopped/), approval = await pending(conv.id);
  assert.equal(approval.args.plan.runtimeSetup.projectEnvironment, join(root, "agent", "mcp", "fixture", ".venv"));
  assert.equal(mcpServers().length, 0); assert.equal(existsSync(join(root, "agent", "mcp")), false);
  decideApproval(approval.id, entry.run.id, false); await rejection; assert.equal(mcpServers().length, 0); assert.equal(existsSync(join(root, "agent", "runtimes")), false);
});

test("Setup rejects credentials in URLs/arguments and invalid transport-specific authentication", () => {
  const root = setup();
  for (const args of [["--token", "private"], ["--api-key=private"], ["--password", "private"]]) assert.throws(() => mcpSetupPlan({ ...config(), args }, root), /credentials/);
  assert.throws(() => mcpSetupPlan({ ...config(), source_url: "https://example.org?api_key=secret" }, root), /credentials/);
  assert.throws(() => mcpSetupPlan({ ...config(), authentication: "bearer" }, root), /local server credentials/);
  assert.throws(() => mcpSetupPlan({ id: "remote", name: "Remote", transport: "http", url: "https://example.org/mcp", required_env: ["KEY"] }, root), /environment variables/);
  assert.equal(mcpServers().length, 0);
});
