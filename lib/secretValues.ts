/**
 * The values of the keys this process holds, so they can be removed wherever text leaves it: the log, Diagnostics,
 * receipts and exports. A value counts when its name looks like a key (the rule the app has always masked by) and it
 * has at least 8 characters, plus each MCP server's whole configuration, its token and the env values it requires or
 * whose names look secret. Decrypted keys live in process.env (lib/secretStore.ts), so this sees them too. Exact
 * values only: a key a model reformatted is not found. No imports, so lib/log.ts can use it without a cycle.
 */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;
// lib/secretStore.ts's marker for a key saved encrypted: no key, and masking it would hide where a key is kept.
const isMarker = (value: string) => value.startsWith("saved-encrypted:");
let mcp: { raw: string; values: string[] } | null = null;

function mcpValues(raw: string | undefined): string[] {
  if (!raw) return [];
  if (mcp?.raw === raw) return mcp.values;
  const values = [raw];
  try {
    const list: unknown = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    if (Array.isArray(list)) for (const server of list) {
      if (!server || typeof server !== "object") continue;
      const { token, env, requiredEnv } = server as { token?: unknown; env?: unknown; requiredEnv?: unknown };
      if (typeof token === "string" && !isMarker(token)) values.push(token);
      const required = Array.isArray(requiredEnv) ? requiredEnv : [];
      if (env && typeof env === "object") for (const [name, value] of Object.entries(env)) if (typeof value === "string" && !isMarker(value) && (SECRET_NAME.test(name) || required.includes(name))) values.push(value);
    }
  } catch { /* Not a configuration: only the raw value counts. */ }
  mcp = { raw, values };
  return values;
}

export function knownSecretValues(): string[] {
  const values = new Set<string>();
  const portable = (globalThis as typeof globalThis & { __sparkPortableSecretValues?: Set<string> }).__sparkPortableSecretValues;
  for (const value of portable ?? []) values.add(value);
  for (const [name, value] of Object.entries(process.env)) if (value && SECRET_NAME.test(name)) values.add(value);
  for (const value of mcpValues(process.env.SPARK_MCP_SERVERS)) values.add(value);
  // Longest first, so a key that contains another one is removed whole.
  return [...values].filter(value => (value.length >= 8 || Boolean(value && portable?.has(value))) && value !== "not-needed" && !isMarker(value)).sort((a, b) => b.length - a.length);
}

/** Every known key in `text`, also in its JSON-escaped form, becomes the replacement. */
export function maskKnownSecrets(text: string, replacement = "[redacted]"): string {
  for (const secret of knownSecretValues()) {
    text = text.replaceAll(secret, replacement);
    const escaped = JSON.stringify(secret).slice(1, -1);
    if (escaped !== secret) text = text.replaceAll(escaped, replacement);
  }
  return text;
}
