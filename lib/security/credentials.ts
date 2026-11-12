import { configTransaction } from "../storage/configTransaction";
import { readFileSync } from "node:fs";
import { configPath, replaceFile, secretWrites } from "./secretStore";

export const typeSafeKeyConfigured = () => Boolean(process.env.TYPESAFE_API_KEY?.trim());

export function validateApiKey(value: unknown): string {
  if (typeof value !== "string") throw new Error("Enter an API key as text.");
  const key = value.trim();
  if (key && !/^[A-Za-z0-9_.\-+/=:]{1,4096}$/.test(key)) throw new Error("The API key contains unexpected characters.");
  return key;
}

/** The key is never returned to the browser, sent to a model, or saved in SQLite. */
export function saveTypeSafeKey(value: string) {
  saveConfigValues({ TYPESAFE_API_KEY: validateApiKey(value) });
}

/**
 * Update all supplied settings in one rename; blank entries override fallback files. `cleared` names the keys the user
 * removed (a key, its connection): only those blanks remove a saved key this start could not open (lib/security/secretStore.ts).
 */
export function saveConfigValues(values: Record<string, string>, cleared: Iterable<string> = [], commitSettings?: () => void, validateRevision?: () => void) {
  return configTransaction(Object.keys(values), () => { validateRevision?.(); if (Object.keys(values).length) applyConfigValues(values, cleared); commitSettings?.(); });
}
function applyConfigValues(values: Record<string, string>, cleared: Iterable<string>) {
  for (const [name, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name) || /[\r\n\0#$'"`\\]/.test(value)) throw new Error("Configuration contains unsupported characters.");
  }
  const path = configPath();
  // Keys go into the OS-encrypted store first when the desktop app has one (lib/security/secretStore.ts); config.env then keeps a
  // marker for them, or the blank a removal writes. Without the store they stay here as plain text, as before. A blank
  // for a key this start could not open keeps its marker line (null): that writer did not know the key.
  const { file, env } = secretWrites(values, cleared);
  let previous = "";
  try { previous = readFileSync(/* turbopackIgnore: true */ path, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const lines = previous.split(/\r?\n/).filter(line => {
    const name = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/)?.[1];
    return !name || !Object.hasOwn(values, name) || file.get(name) === null;
  });
  while (lines.at(-1) === "") lines.pop();
  for (const [name, value] of Object.entries(values)) {
    const line = file.has(name) ? file.get(name) : value;
    if (typeof line === "string") lines.push(`${name}=${line}`);
  }
  replaceFile(path, lines.join("\n") + "\n");
  for (const [name, value] of Object.entries(values)) {
    if (file.get(name) === null) continue;
    process.env[name] = Object.hasOwn(env, name) ? env[name] : value;
  }
}
