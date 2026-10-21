/**
 * The values of the keys this process holds, so they can be removed wherever text leaves it: the log, Diagnostics,
 * receipts and exports. A value counts when its name looks like a key (the rule the app has always masked by) and it
 * has at least 8 characters, plus each MCP server's whole configuration, its token and the env values it requires or
 * whose names look secret. Decrypted keys live in process.env (lib/secretStore.ts), so this sees them too. Exact
 * values only: a key a model reformatted is not found. No imports, so lib/log.ts can use it without a cycle.
 */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;
// A query parameter, flag or header that names a credential. Wider than SECRET_NAME: `auth`, `sig`, `cookie`.
const CREDENTIAL_NAME = /key|token|secret|passw(?:or)?d|credential|auth|signature|^-*sig$|cookie/i;
// `--key-file C:\keys\a.pem`, `--token-path ./t`: where a credential is, which is not one.
const LOCATION_FLAG = /(?:file|path|dir|directory|store)$/i, LOCATION = /^(?:[A-Za-z]:[\\/]|[\\/~.])|\\/;
// `--api-key-env OPENAI_API_KEY`, `--token-name`, `--auth-url …`, `--authority …`: what a key is called or where to get
// one, not a key, and neither is a value that is a variable's name (review of 2026-10-21: each was refused by
// install_mcp_server and masked everywhere as a secret). An address is still searched for a key inside it.
const NAMING_FLAG = /(?:env|var|variable|name|url|uri|endpoint|issuer|authority)$/i, ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const ADDRESS = /^[a-z][a-z0-9+.-]*:\/\//i;
// A reference the server or its launcher expands (`${API_KEY}`, `$API_KEY`, `%API_KEY%`) is the way to do it right.
const REFERENCE = /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|%[A-Za-z_][A-Za-z0-9_]*%/;
/** Long, letters and digits mixed, no word breaks: a generated key or ID rather than a word, a path or a version. */
const keyLike = (value: string) => value.length >= 20 && /^[A-Za-z0-9_-]+$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value);

/**
 * The credentials written into an MCP server's address or arguments rather than its token or env (2026-10-21): a
 * hosted server's URL with a key in its path or query (`/s/<key>/mcp`, `?api_key=`), or `--header "Authorization:
 * Bearer …"`, `--api-key=…`, `--token …` and `NAME_KEY=…` among the arguments. These are not moved into the
 * encrypted store as token and env values are (lib/secretStore.ts), so they are at least masked wherever text leaves
 * the process, and the agent may not register them (lib/mcpSetup.ts). A reference to a variable is not a credential.
 */
export function credentialFragments(url: unknown, args: unknown): string[] {
  const found: string[] = [];
  const add = (value: string | undefined) => { const trimmed = value?.trim().replace(/^["']|["']$/g, ""); if (trimmed && trimmed.length >= 8 && !REFERENCE.test(trimmed)) found.push(trimmed); };
  const fromUrl = (address: string) => {
    try {
      const parsed = new URL(address);
      add(decodeURIComponent(parsed.username)); add(decodeURIComponent(parsed.password));
      for (const [name, value] of parsed.searchParams) if (CREDENTIAL_NAME.test(name) || keyLike(value)) add(value);
      for (const segment of parsed.pathname.split("/")) { let value = segment; try { value = decodeURIComponent(segment); } catch { /* As written. */ } if (keyLike(value)) add(value); }
    } catch { /* Not a URL: nothing to find in it. */ }
  };
  if (typeof url === "string" && url) fromUrl(url);
  // The value of a flag or variable whose name says credential.
  const named = (name: string, value: string) => {
    if (LOCATION_FLAG.test(name) || LOCATION.test(value)) return;
    if (ADDRESS.test(value.trim())) fromUrl(value.trim());
    else if (!NAMING_FLAG.test(name) && !ENV_NAME.test(value.trim())) add(value);
  };
  const list = Array.isArray(args) ? args.filter((arg): arg is string => typeof arg === "string") : [];
  list.forEach((arg, index) => {
    const flagged = (flag: string, value: string | undefined) => {
      if (value !== undefined && CREDENTIAL_NAME.test(flag) && !value.startsWith("-")) named(flag, value);
    };
    const assigned = /^(--?[A-Za-z0-9_.-]+)=([\s\S]+)$/.exec(arg), variable = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]+)$/.exec(arg);
    if (assigned) flagged(assigned[1], assigned[2]);
    else if (variable && SECRET_NAME.test(variable[1])) named(variable[1], variable[2]);
    else if (/^--?[A-Za-z0-9_.-]+$/.test(arg)) flagged(arg, list[index + 1]);
    const header = /^\s*([A-Za-z0-9-]+)\s*:\s*(.+)$/.exec(arg);
    if (header && CREDENTIAL_NAME.test(header[1])) { add(header[2]); add(header[2].replace(/^(?:bearer|basic|token)\s+/i, "")); }
    for (const match of arg.matchAll(/\b(?:bearer|basic)\s+([^\s"',;]+)/gi)) add(match[1]);
  });
  return [...new Set(found)];
}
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
      const { token, env, requiredEnv, url, args } = server as { token?: unknown; env?: unknown; requiredEnv?: unknown; url?: unknown; args?: unknown };
      if (typeof token === "string" && !isMarker(token)) values.push(token);
      values.push(...credentialFragments(url, args));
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
