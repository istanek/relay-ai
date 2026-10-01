import { readFileSync } from "node:fs";
import { configPath, replaceFile, storeSecrets } from "./secretStore";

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

/** Update all supplied settings in one rename; blank entries override fallback files. */
export function saveConfigValues(values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name) || /[\r\n\0#$'"`\\]/.test(value)) throw new Error("Configuration contains unsupported characters.");
  }
  const path = configPath();
  // Keys go into the OS-encrypted store first when the desktop app has one (lib/secretStore.ts); config.env then keeps
  // no value for them, only the blank a removal writes. Without the store they stay here as plain text, as before.
  const stored = storeSecrets(values);
  let previous = "";
  try { previous = readFileSync(/* turbopackIgnore: true */ path, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const lines = previous.split(/\r?\n/).filter(line => {
    const name = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/)?.[1];
    return !name || !Object.hasOwn(values, name);
  });
  while (lines.at(-1) === "") lines.pop();
  for (const [name, value] of Object.entries(values)) if (!value || !stored?.has(name)) lines.push(`${name}=${value}`);
  replaceFile(path, lines.join("\n") + "\n");
  Object.assign(process.env, values);
}
