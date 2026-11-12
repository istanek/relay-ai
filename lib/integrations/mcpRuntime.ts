import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentHome } from "../memory/agentMemory";
import { commandEnvironment } from "../security/commandEnvironment";
import { ensureDevelopmentRuntime, runDevelopmentHelper } from "../tools/developmentRuntime";
import type { McpServerConfig } from "./mcpServers";
import { prependPath } from "../tools/runtimePaths";

export function mcpRuntimeKind(command: string) {
  return /^(npx|npx\.cmd)$/i.test(command) ? "node" : /^(uvx|uvx\.exe)$/i.test(command) ? "python" : null;
}
/** Explicit server setup/Connect authorizes these bounded package launchers. A server gets the user's environment
 * without the app's secrets (lib/security/commandEnvironment.ts) and only its own configured env on top. */
export async function prepareMcpLaunch(server: McpServerConfig, signal: AbortSignal) {
  const kind = mcpRuntimeKind(server.command);
  if (!kind) return { command: server.command === "node" ? process.execPath : server.command, args: server.args,
    env: { ...commandEnvironment(), ...(server.command === "node" && process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}), ...server.env } };
  const home = agentHome(); if (!home) throw new Error("Agent storage is not configured.");
  const folder = join(home, "mcp", server.id); mkdirSync(folder, { recursive: true });
  const runtime = await ensureDevelopmentRuntime(kind, folder, signal);
  if (kind === "node") {
    const args = server.args.some(arg => arg === "-y" || arg === "--yes") ? server.args : ["--yes", ...server.args];
    return { command: runtime.executable, args: [join(dirname(runtime.executable), "node_modules", "npm", "bin", "npx-cli.js"), ...args],
      env: { ...prependPath(commandEnvironment(), [dirname(runtime.executable)]), npm_config_cache: join(folder, "npm-cache"), npm_config_ignore_scripts: "true", ...server.env } };
  }
  const launch = uvxLaunch(server, folder);
  if (!existsSync(launch.command)) await runDevelopmentHelper(launch.python, ["-I", "-m", "pip", "--isolated", "install", "--index-url", "https://pypi.org/simple", "--only-binary=:all:", "uv==0.12.17"], signal, folder, 180000);
  await runDevelopmentHelper(launch.command, ["--version"], signal, folder);
  return { command: launch.command, args: launch.args, env: launch.env };
}
/**
 * What uvx is started with once the server's private runtime is ready: its arguments exactly as configured, so a pin or
 * a resolution cutoff in them (the built-in ComfyUI's, lib/integrations/mcpBuiltIn.ts) reaches uv as written, with uv's cache, tools
 * and interpreter in the server's own folder. Apart from prepareMcpLaunch so the line can be checked without a runtime
 * or a network. `python` is the venv's, which installs uv itself.
 */
export function uvxLaunch(server: McpServerConfig, folder: string) {
  const bin = join(folder, ".venv", process.platform === "win32" ? "Scripts" : "bin"), python = join(bin, process.platform === "win32" ? "python.exe" : "python");
  return { command: join(bin, process.platform === "win32" ? "uvx.exe" : "uvx"), args: server.args, python,
    env: { ...prependPath(commandEnvironment(), [bin]), UV_CACHE_DIR: join(folder, "uv-cache"), UV_TOOL_DIR: join(folder, "uv-tools"), UV_PYTHON: python, ...server.env } };
}
