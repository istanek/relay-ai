import { readFileSync } from "node:fs";
import { join } from "node:path";
import { storedSecretNames } from "./secretStore";

/**
 * The environment of every process a model controls: run_command and background commands (lib/tools/workspace.ts), the
 * development runtimes (lib/tools/developmentRuntime.ts) and stdio MCP servers (lib/integrations/mcpRuntime.ts). No key the app holds is
 * one `$env:` away from a command, a package's install script or a prompt-injected one-liner. It is not a sandbox:
 * such a process runs as the user, can read any file the user can and can ask the OS to decrypt the key store that
 * keeps the keys out of config.env (lib/security/secretStore.ts); lib/security/commandSafety.ts asks the owner before such a command.
 *
 * The base is the environment the app was launched with. electron/main.js records it before it loads config.env and
 * before the server sets PORT, NODE_ENV and Next.js's private config, so nothing the app sets while running reaches a
 * command, secret-looking or not. Elsewhere (next dev, tests) the environment when this module first loaded stands in.
 * From that base go every name a config file defines, the app's internal and session variables, and a key in the app's
 * own settings that a launcher or the OS handed it. PATH, the Windows basics, proxies and tools like JAVA_HOME stay:
 * the shell is the user's shell.
 */
type Shared = typeof globalThis & { __sparkChatLaunchEnvironment?: Readonly<NodeJS.ProcessEnv>; __sparkChatConfigFiles?: readonly string[] };
const shared = globalThis as Shared;
shared.__sparkChatLaunchEnvironment ??= Object.freeze({ ...process.env });

// Windows treats Path and PATH as one variable.
const fold = process.platform === "win32" ? (name: string) => name.toUpperCase() : (name: string) => name;
/** What Next.js loads from its working directory; saveConfigValues writes .env.local there without SPARK_CHAT_CONFIG_FILE. */
const WORKING_FILES = [".env", ".env.local", ".env.development", ".env.development.local", ".env.production", ".env.production.local"];
/** What a process needs to start: a config file that names one of these never takes it away. */
const ESSENTIAL = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "SYSTEMDRIVE", "TEMP", "TMP", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"]);
/**
 * The HTTP perimeter's token and origin, the app's own paths and MCP servers (whose secrets SPARK_MCP_SERVERS holds),
 * Electron's run-as-Node switch, and the server's mode and Next.js internals: with NODE_ENV=production `npm install`
 * leaves devDependencies out, and with __NEXT_PRIVATE_STANDALONE_CONFIG a `next build` in the workspace uses this app's config.
 */
const INTERNAL = /^(?:SPARK_(?:HTTP|DESKTOP|CHAT|MCP|PORTABLE)_\w*|SPARK_AGENT_HOME|SPARK_BUILD_DIR|ELECTRON_RUN_AS_NODE|NODE_ENV|NEXT_RUNTIME|__NEXT_\w*|NEXT_PRIVATE_\w*)$/i;
/** A secret-looking name in the app's own settings (.env.example) is the app's key, however it arrived. */
const APP_SECRET = /^(?:LLM|TYPESAFE|SEARCH|X_SEARCH|IMAGE_GENERATOR|REDUCER)_\w*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i;

/** The names the app's config files define, read at each call so a key saved in Settings counts at once. Values are never kept. */
function configuredNames(): Set<string> {
  if (process.env.SPARK_PORTABLE_FIXER === "1") return new Set();
  const files = new Set([process.env.SPARK_CHAT_CONFIG_FILE, ...(shared.__sparkChatConfigFiles ?? []), ...WORKING_FILES.map(name => join(/* turbopackIgnore: true */ process.cwd(), name))]);
  const names = new Set<string>();
  for (const file of files) {
    if (!file) continue;
    let text: string;
    try { text = readFileSync(/* turbopackIgnore: true */ file, "utf8"); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      const index = line.indexOf("=");
      if (index < 1 || /^\s*#/.test(line)) continue;
      // electron/main.js takes the whole left side as the name; dotenv and saveConfigValues also read `export NAME=`.
      const name = line.slice(0, index).trim();
      names.add(fold(name)).add(fold(name.replace(/^export\s+/, "")));
    }
  }
  // A key the encrypted store holds (lib/security/secretStore.ts) counts like the config.env name it was.
  for (const name of storedSecretNames()) names.add(fold(name));
  return names;
}

/** A fresh copy each call: callers add to it and prepend to its PATH. */
export function commandEnvironment(): NodeJS.ProcessEnv {
  // Next.js types every environment as having NODE_ENV; this one deliberately has none.
  const configured = configuredNames(), env = {} as NodeJS.ProcessEnv;
  for (const [name, value] of Object.entries(shared.__sparkChatLaunchEnvironment!)) {
    if (value === undefined || INTERNAL.test(name) || APP_SECRET.test(name)) continue;
    if (configured.has(fold(name)) && !ESSENTIAL.has(name.toUpperCase())) continue;
    env[name] = value;
  }
  return env;
}
