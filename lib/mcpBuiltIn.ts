import { join } from "node:path";
import { agentHome } from "./agentMemory";
import type { McpServerConfig } from "./mcpServers";

/**
 * The servers the app ships ready to use. ComfyUI runs on the user's own machine and answers on a fixed address, so
 * there is nothing to fill in: the entry is there from the first start, and lib/mcpRuntime.ts installs uv and the
 * package into that server's private folder on the first Connect. The address is a public setting, so Settings shows
 * it and someone whose ComfyUI runs on another machine or port can change it there.
 *
 * It ships disabled (2026-10-21). Enabled, it put mcp_list_tools in every catalog, and that tool asks for no
 * approval: a model's tool discovery, in Ask mode too and on machines without ComfyUI, created a Python runtime,
 * pip-installed uv and had uvx resolve a single-maintainer package and its unpinned dependencies from PyPI. Turning
 * it on in Settings is the consent mcpRuntime.ts assumes; a saved copy, enabled or not, is left as it is.
 *
 * They are merged into the list on every read rather than written into the configuration at startup: a profile that
 * has configured nothing should have an untouched `config.env`, and `scripts/ui-keys-at-rest.mjs` checks that a start
 * leaves every byte of it alone bar the key it migrates. Saving one stores a full copy, so an edit or a disable is
 * kept; removing one records its ID in `SPARK_MCP_HIDDEN`, so a delete is final too.
 */
export const BUILT_IN_MCP_SERVERS: readonly McpServerConfig[] = [{
  id: "comfyui", name: "ComfyUI", enabled: false, transport: "stdio",
  // Pinned, both of them, and the first pin is why. hh-mcp-comfyui asks for `mcp[cli]>=1.6.0` with no upper bound and
  // has not been released since 2025-07-01; the SDK moved on, and 1.5.0 shipped `@latest`, which resolved to an `mcp`
  // whose FastMCP no longer takes the arguments this server passes it. The process died at startup every time.
  url: "", command: "uvx", args: ["--with", "mcp[cli]==1.9.4", "hh-mcp-comfyui==2025.7.1.1"], cwd: "",
  env: { COMFYUI_API_BASE: "http://127.0.0.1:8188" }, token: "",
  sourceUrl: "https://mcpservers.org/servers/zjf2671/hh-mcp-comfyui", requiredEnv: [],
  // Shown in Settings with its value. COMFYUI_WORKFLOWS_DIR has none: the field is there to fill in, and an empty
  // one is never passed to the process, so the server keeps its own default.
  publicEnv: ["COMFYUI_API_BASE", "COMFYUI_WORKFLOWS_DIR"], authentication: "none",
}];

export const isBuiltInMcpServer = (id: string) => BUILT_IN_MCP_SERVERS.some(server => server.id === id);

/**
 * The definitions with the paths only a running app knows filled in. hh-mcp-comfyui runs *your* workflows and ships
 * none of its own, and its default folder is inside the throwaway uv archive, so a workflow dropped there would be
 * gone on the next start. This points it at the server's own folder next to its runtime, where it keeps.
 */
export function builtInMcpServers(): McpServerConfig[] {
  const home = agentHome();
  return BUILT_IN_MCP_SERVERS.map(server => {
    if (server.id !== "comfyui" || !home) return server;
    return { ...server, env: { ...server.env, COMFYUI_WORKFLOWS_DIR: join(home, "mcp", server.id, "workflows") } };
  });
}

/**
 * The built-in servers the user removed: a comma-separated list of IDs, so `config.env` reads as what it is. `*` is
 * all of them, which the test runner sets so fixtures see the neutral profile they were written against - the same
 * reason it sets SPARK_DEFAULT_TEAM=presets. tests/mcp-built-in.test.mjs clears it and checks the real behaviour.
 */
export const EVERY_BUILT_IN_HIDDEN = "*";
export const hiddenBuiltInMcpServers = () => (process.env.SPARK_MCP_HIDDEN || "").split(",").map(id => id.trim()).filter(Boolean);
