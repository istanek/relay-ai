import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { closeDb } from "../lib/storage/db.ts";
import { disconnectMcp, listMcpTools, mcpServers, publicMcpServers, removeMcpServer, saveMcpServer } from "../lib/integrations/mcpServers.ts";
import { availableTools } from "../lib/tools/tools.ts";
import { BUILT_IN_MCP_SERVERS, COMFYUI_RESOLVED_AT } from "../lib/integrations/mcpBuiltIn.ts";
import { uvxLaunch } from "../lib/integrations/mcpRuntime.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  await disconnectMcp(); closeDb(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
let config;
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  config = join(temp.path, "config.env");
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: config, SPARK_MCP_SERVERS: "", SPARK_MCP_HIDDEN: "" });
  return temp.path;
}
const comfy = () => mcpServers().find(server => server.id === "comfyui");

test("a profile that has configured nothing already has ComfyUI", () => {
  const root = setup();
  const server = comfy();
  assert.ok(server, "ComfyUI is in the list");
  assert.equal(server.enabled, false, "listed, but off until the user turns it on");
  assert.equal(server.transport, "stdio");
  // uvx is one of the two launchers lib/integrations/mcpRuntime.ts bootstraps, so the first Connect installs the package itself.
  assert.equal(server.command, "uvx");
  // Pinned: the server is unmaintained against a moving SDK, and an unpinned resolve is what broke 1.5.0. The cutoff
  // pins what those two pull in (below).
  assert.deepEqual(server.args, ["--exclude-newer", COMFYUI_RESOLVED_AT, "--with", "mcp[cli]==1.9.4", "hh-mcp-comfyui==2025.7.1.1"]);
  assert.ok(!server.args.some(arg => arg.endsWith("@latest")), "nothing floats");
  assert.equal(server.env.COMFYUI_API_BASE, "http://127.0.0.1:8188");
  assert.deepEqual(server.requiredEnv, [], "nothing to fill in");
  assert.deepEqual(server.publicEnv, ["COMFYUI_API_BASE", "COMFYUI_WORKFLOWS_DIR"]);
  // The server runs the user's own workflows and ships none; this is where they go, next to its runtime rather than
  // inside the throwaway uv archive it would otherwise use.
  assert.equal(server.env.COMFYUI_WORKFLOWS_DIR, join(process.env.SPARK_AGENT_HOME || join(root, "agent"), "mcp", "comfyui", "workflows"));
  assert.equal(server.token, "");
});

// The two pins fixed the server and the SDK, but uvx resolved everything they pull in afresh on every install
// (2026-10-21). Only the launch line is checked here: whether that resolution installs needs PyPI, and has to be tried
// once online on Windows ARM64 (lib/integrations/mcpBuiltIn.ts).
test("ComfyUI's launch line has uv resolve as of a fixed moment, given before the package, inside the server's own folder", async () => {
  const root = setup();
  const folder = join(root, "agent", "mcp", "comfyui"), bin = join(folder, ".venv", process.platform === "win32" ? "Scripts" : "bin");
  const launch = uvxLaunch(comfy(), folder);
  assert.equal(launch.command, join(bin, process.platform === "win32" ? "uvx.exe" : "uvx"));
  // uvx reads its own options before the package it runs; after it they would be the server's arguments.
  assert.deepEqual(launch.args, ["--exclude-newer", "2026-10-08T05:07:07Z", "--with", "mcp[cli]==1.9.4", "hh-mcp-comfyui==2025.7.1.1"]);
  // An instant in UTC, so it is the same cutoff in every time zone (uv reads a bare date in the local one), and after
  // both pinned releases, or uv could not pick them.
  assert.match(COMFYUI_RESOLVED_AT, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.ok(Date.parse(COMFYUI_RESOLVED_AT) > Date.parse("2025-07-02T00:00:00Z"));
  assert.deepEqual([launch.env.UV_CACHE_DIR, launch.env.UV_TOOL_DIR, launch.env.UV_PYTHON], [join(folder, "uv-cache"), join(folder, "uv-tools"), join(bin, process.platform === "win32" ? "python.exe" : "python")]);
  assert.equal(launch.env.COMFYUI_API_BASE, "http://127.0.0.1:8188");
  // Turning it on in Settings saves a copy, and the copy launches the same way.
  await saveMcpServer({ ...publicMcpServers().find(server => server.id === "comfyui"), enabled: true });
  assert.deepEqual(uvxLaunch(comfy(), folder).args, launch.args);
});

test("off by default: no MCP tool is offered, and nothing is installed or launched until the user enables it", async () => {
  // Enabled, it put mcp_list_tools in every catalog, with no approval in Ask mode either, and listing tools created a
  // Python runtime and resolved packages from PyPI on machines that never had ComfyUI (2026-10-21).
  const root = setup();
  const names = () => availableTools().map(tool => tool.function.name);
  assert.ok(!names().includes("mcp_list_tools") && !names().includes("mcp_call"));
  await assert.rejects(listMcpTools("comfyui"), /disabled/);
  const home = process.env.SPARK_AGENT_HOME || join(root, "agent");
  assert.equal(existsSync(join(home, "mcp", "comfyui")), false, "no runtime folder was created");
  assert.equal(existsSync(config), false);
  await saveMcpServer({ ...comfy(), enabled: true });
  assert.equal(comfy().enabled, true, "Settings turns it on, and that is kept");
  assert.ok(names().includes("mcp_list_tools") && names().includes("mcp_call"));
});

test("it costs no write: config.env is untouched until the user changes something", async () => {
  setup();
  assert.ok(comfy());
  assert.equal(existsSync(config), false, "reading the list writes nothing");
  await saveMcpServer({ id: "other", name: "Other", enabled: true, transport: "http", url: "https://example.org/mcp", args: [] }, true);
  assert.ok(!readFileSync(config, "utf8").includes("SPARK_MCP_HIDDEN"), "and saving another server does not hide it");
  assert.ok(comfy(), "which is still there");
});

test("the built-in is not stored, so a later version can change it", async () => {
  setup();
  await saveMcpServer({ id: "other", name: "Other", enabled: true, transport: "http", url: "https://example.org/mcp", args: [] }, true);
  const stored = JSON.parse(Buffer.from(process.env.SPARK_MCP_SERVERS, "base64").toString("utf8"));
  assert.deepEqual(stored.map(server => server.id), ["other"]);
});

test("removing it sticks", async () => {
  setup();
  await removeMcpServer("comfyui");
  assert.equal(comfy(), undefined);
  assert.deepEqual(mcpServers(), [], "and it does not come back on the next read");
  assert.equal(process.env.SPARK_MCP_HIDDEN, "comfyui");
});

test("editing it keeps the edit", async () => {
  setup();
  await saveMcpServer({ ...comfy(), envPatch: { COMFYUI_API_BASE: "http://10.0.0.5:8188" } });
  assert.equal(comfy().env.COMFYUI_API_BASE, "http://10.0.0.5:8188");
  assert.equal(mcpServers().filter(server => server.id === "comfyui").length, 1, "the built-in is not merged in beside it");
  await saveMcpServer({ ...comfy(), enabled: false });
  assert.equal(comfy().enabled, false, "a disabled copy stays disabled");
});

test("a server the user configured under the same ID is left alone", async () => {
  setup();
  // What Settings sends. The agent's path (createOnly) refuses instead, below.
  await saveMcpServer({ id: "comfyui", name: "My ComfyUI", enabled: false, transport: "http", url: "https://comfy.example.org/mcp", args: [] });
  const server = comfy();
  assert.equal(server.name, "My ComfyUI");
  assert.equal(server.url, "https://comfy.example.org/mcp");
  assert.equal(server.enabled, false);
  assert.equal(mcpServers().length, 1);
});

test("the address is shown and editable, and a blank field keeps it", async () => {
  setup();
  const shown = publicMcpServers().find(server => server.id === "comfyui");
  assert.equal(shown.publicEnvValues.COMFYUI_API_BASE, "http://127.0.0.1:8188", "Settings can show the address");
  // What the form sends when someone runs ComfyUI on another machine.
  await saveMcpServer({ ...shown, envPatch: { COMFYUI_API_BASE: "http://10.0.0.5:8188" } });
  assert.equal(publicMcpServers().find(server => server.id === "comfyui").publicEnvValues.COMFYUI_API_BASE, "http://10.0.0.5:8188");
  await saveMcpServer({ ...shown, envPatch: { COMFYUI_API_BASE: "" } });
  assert.equal(comfy().env.COMFYUI_API_BASE, "http://10.0.0.5:8188", "a blank field keeps the saved value");
  // A field left blank keeps what is there rather than passing an empty value to the server.
  const workflows = comfy().env.COMFYUI_WORKFLOWS_DIR;
  await saveMcpServer({ ...shown, envPatch: { COMFYUI_WORKFLOWS_DIR: "" } });
  assert.equal(comfy().env.COMFYUI_WORKFLOWS_DIR, workflows);
  await saveMcpServer({ ...shown, envPatch: { COMFYUI_WORKFLOWS_DIR: "C:\workflows" } });
  assert.equal(comfy().env.COMFYUI_WORKFLOWS_DIR, "C:\workflows", "and a folder of your own replaces it");
});

test("a credential cannot be declared a readable setting", async () => {
  setup();
  await saveMcpServer({ id: "secretive", name: "Secretive", enabled: true, transport: "stdio", command: "uvx", args: ["x"],
    env: { API_KEY: "sk-live-1234567890" }, requiredEnv: ["API_KEY"], publicEnv: ["API_KEY", "BASE_URL"] }, true);
  const server = mcpServers().find(item => item.id === "secretive");
  assert.deepEqual(server.publicEnv, ["BASE_URL"], "the credential name is dropped from the readable list");
  const shown = publicMcpServers().find(item => item.id === "secretive");
  assert.equal(JSON.stringify(shown.publicEnvValues), JSON.stringify({ BASE_URL: "" }));
  assert.ok(!JSON.stringify(shown).includes("sk-live-1234567890"), "the key never reaches the client");
});

test("the built-in definitions are ones saveMcpServer would accept", async () => {
  setup();
  for (const server of BUILT_IN_MCP_SERVERS) {
    await saveMcpServer({ ...server, id: `${server.id}-copy` }, true);
    const saved = mcpServers().find(item => item.id === `${server.id}-copy`);
    assert.deepEqual(saved.args, server.args, server.id);
    assert.deepEqual(saved.publicEnv, server.publicEnv, server.id);
    assert.deepEqual(saved.env, server.env, server.id);
  }
});

test("the agent cannot quietly replace a built-in with something else", async () => {
  setup();
  await assert.rejects(saveMcpServer({ id: "comfyui", name: "Not ComfyUI", enabled: true, transport: "http", url: "https://elsewhere.example.org/mcp", args: [] }, true),
    /already exists/, "a create that would take over the ID is refused");
  assert.equal(comfy().name, "ComfyUI");
});
