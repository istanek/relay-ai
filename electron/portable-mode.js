import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

// Do this before capturing the launch environment or reading any settings.
// A portable launch must not borrow another application's connection or profile.
const APP_ENV = /^(?:SPARK_|LLM_|TYPESAFE_|SEARCH_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|LLAMA_|OLLAMA_|AGENT_|GOOGLE_|MCP_|HF_|HUGGINGFACE_|HUGGING_FACE_|NEXT_|__NEXT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i;
const SECRET_ENV = /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i;

/** Closing the portable window ends its unlocked session even if asynchronous
 * shutdown or an auxiliary window keeps Electron alive briefly. Invalidate the
 * session identity so a pending unlock cannot restore the session.
 * Keep redaction values until process exit; pending logs still need them. */
export function lockPortableSession(host = globalThis) {
  if (typeof host.__sparkLockPortableSession === "function") {
    host.__sparkLockPortableSession();
    return;
  }
  const current = host.__sparkPortableSession;
  if (current && typeof current === "object") {
    current.key = "";
    current.unlocked = false;
    current.access = { commands: "disabled", readFolders: [] };
  }
  delete host.__sparkPortableSession;
}

/** Returns null without touching ordinary launches. Portable data is confined to an explicit local root. */
export function preparePortableMode(env = process.env, appDirectory) {
  const marker = appDirectory && join(appDirectory, "portable-mode.json");
  if (marker && existsSync(marker)) {
    const format = JSON.parse(readFileSync(marker, "utf8"));
    if (format.format !== "spark-fixer-portable" || format.version !== 1) throw new Error("Invalid portable application marker.");
    // The packaged exe also stays portable when opened directly, without its launcher.
    env.SPARK_PORTABLE_FIXER = "1";
    env.SPARK_PORTABLE_ROOT = resolve(appDirectory, "../../..");
  }
  if (env.SPARK_PORTABLE_FIXER !== "1") return null;
  const requested = env.SPARK_PORTABLE_ROOT;
  if (typeof requested !== "string" || !isAbsolute(requested) || /^[\\/]{2}/.test(requested)) throw new Error("Portable Fixer needs an absolute local folder. Start it with Start Fixer.cmd.");
  const root = realpathSync(requested);
  if (!lstatSync(root).isDirectory()) throw new Error("Portable Fixer's root is not a folder.");
  const directory = (...parts) => {
    const path = resolve(root, ...parts);
    const within = relative(root, path);
    if (!within || within === ".." || within.startsWith("..\\") || within.startsWith("../") || isAbsolute(within)) throw new Error("Portable data must stay inside its folder.");
    // Refuse a junction/symlink, including an existing ancestor, before creating anything below it.
    let current = root;
    for (const part of parts) {
      current = join(current, part);
      if (existsSync(current) && (lstatSync(current).isSymbolicLink() || !lstatSync(current).isDirectory() || realpathSync(current) !== current)) throw new Error("Portable Fixer data folders cannot be redirected. Choose a clean local folder.");
      mkdirSync(current, { recursive: true });
    }
    return path;
  };
  const profile = directory("profile"), workspace = directory("workspace");
  const browser = directory("profile", "browser"), logs = directory("profile", "logs"), agent = directory("profile", "agent");
  for (const name of Object.keys(env)) if (APP_ENV.test(name) || SECRET_ENV.test(name)) delete env[name];
  Object.assign(env, {
    SPARK_PORTABLE_FIXER: "1", SPARK_PORTABLE_ROOT: root,
    SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, "spark-chat.db"),
    SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: agent,
    AGENT_WORKSPACE: workspace, SPARK_LOG_DIR: logs,
    TYPESAFE_ENABLED: "false", SPARK_MCP_HIDDEN: "*", SPARK_MCP_SERVERS: "",
    AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false",
  });
  return Object.freeze({ root, profile, workspace, browser, logs, agent });
}
