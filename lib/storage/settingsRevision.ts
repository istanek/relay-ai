import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { connectionSettings } from "../models/connections";
import { harnessSettings } from "./harnessSettings";
import { configPath, isSecretName, MCP_KEYS_FILE, SECRET_STORE_FILE } from "../security/secretStore";

export { requireSettingsRevision, SettingsConflict } from "./settingsConcurrency";
import { settingsDigest } from "./settingsConcurrency";
export function agentSettingsRevision() {
  const files = [configPath(), join(dirname(configPath()), SECRET_STORE_FILE), join(dirname(configPath()), MCP_KEYS_FILE)].map(path => {
    try { return readFileSync(/* turbopackIgnore: true */ path).toString("base64"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; return { unavailable: (error as NodeJS.ErrnoException).code ?? "unreadable" }; }
  });
  return settingsDigest({ settings: harnessSettings(), connections: connectionSettings(), files });
}
const host = globalThis as typeof globalThis & { __sparkSettingsRevisionKey?: Buffer };
/** Opaque equality token, never a reusable hash of a credential. */
export function agentCredentialRevision() {
  const key = host.__sparkSettingsRevisionKey ??= randomBytes(32);
  return createHmac("sha256", key).update(JSON.stringify(Object.entries(process.env).filter(([name]) => isSecretName(name)).sort(([a], [b]) => a.localeCompare(b)))).digest("hex");
}
