import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { closeDb } from "../lib/storage/db.ts";
import { disconnectMcp, listMcpTools, saveMcpServer } from "../lib/integrations/mcpServers.ts";
import { ContainedMcpTransport } from "../lib/integrations/containedMcpTransport.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  await disconnectMcp(); closeDb(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of ["sparkMcpSessions", "sparkMcpConnecting", "sparkMcpOpening", "sparkMcpErrors", "sparkMcpGenerations", "sparkMcpControllers"]) delete globalThis[key];
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", SPARK_MCP_HIDDEN: "*" });
  return temp.path;
}
/** A local server that refuses to start: it says why on stderr and never speaks the protocol at all. */
const dying = (script, env = {}) => ({ id: "dying", name: "Dying", enabled: true, transport: "stdio", command: "node", args: ["-e", script], env });

test("a server that dies at startup reports what it said, not only that the connection closed", async () => {
  setup();
  await saveMcpServer(dying("console.error('ModuleNotFoundError: No module named mcp.server.fastmcp'); process.exit(1);"), true);
  await assert.rejects(listMcpTools("dying"), error => {
    // Without this the client reports "MCP error -32000: Connection closed" and the reason is thrown away.
    assert.match(error.message, /No module named mcp\.server\.fastmcp/, error.message);
    return true;
  });
});

test("only the last lines are carried, and a configured secret is not among them", async () => {
  setup();
  const script = "for (let i = 0; i < 50; i++) console.error('line ' + i + ' ' + process.env.SERVICE_API_KEY); process.exit(1);";
  await saveMcpServer({ ...dying(script), env: { SERVICE_API_KEY: "sk-live-do-not-print-me" }, requiredEnv: ["SERVICE_API_KEY"] }, true);
  await assert.rejects(listMcpTools("dying"), error => {
    assert.ok(!error.message.includes("sk-live-do-not-print-me"), "the key never reaches the message");
    assert.match(error.message, /\[redacted\]/);
    assert.match(error.message, /line 49/, "the end of the output is the useful part");
    assert.ok(!error.message.includes("line 20"), "and only the end of it");
    return true;
  });
});

test("a server that starts and speaks is unaffected", async () => {
  const root = setup();
  await saveMcpServer({ id: "fixture", name: "Fixture", enabled: true, transport: "stdio", command: "node",
    args: [join(process.cwd(), "tests/fixtures/mcp-server.mjs")], cwd: root }, true);
  const tools = await listMcpTools("fixture");
  assert.ok(tools.length > 0, "the fixture advertises its tools");
});

test("an MCP initialization timeout retains uncertain process ownership without an unhandled close rejection", { skip: process.platform === "win32", timeout: 20000 }, async t => {
  const root = setup(), originalKill = process.kill;
  const transport = new ContainedMcpTransport({ command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], env: { ...process.env } }, root);
  const client = new Client({ name: "termination-check", version: "1" });
  // Exercise the actual child and SDK timeout while forcing only this child's
  // group signal to fail, like the observed OS-level denial on macOS.
  process.kill = (pid, signal) => {
    if (transport.pid && pid === -transport.pid && signal === "SIGKILL") { const error = new Error("signal denied"); error.code = "EPERM"; throw error; }
    return originalKill(pid, signal);
  };
  t.after(() => { process.kill = originalKill; if (transport.pid) try { originalKill(-transport.pid, "SIGKILL"); } catch { /* Already gone. */ } });
  await assert.rejects(client.connect(transport, { timeout: 150 }));
  assert.equal(await transport.settled, false, "A live process without termination proof stays unsettled.");
  await assert.doesNotReject(transport.close(), "The SDK's unawaited close must not become an unhandled rejection.");
});
