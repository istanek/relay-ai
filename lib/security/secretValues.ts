/**
 * The values of the keys this process holds, so they can be removed wherever text leaves it: the log, Diagnostics,
 * receipts and exports. A value counts when its name looks like a key (the rule the app has always masked by) and it
 * has at least 8 characters, plus each MCP server's whole configuration, its token and the env values it requires or
 * whose names look secret. Decrypted keys live in process.env (lib/security/secretStore.ts), so this sees them too. Exact
 * values only: a key a model reformatted is not found. No imports, so lib/platform/log.ts can use it without a cycle.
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
 * `saved-secret-<id>` stands where a key was cut out of an MCP server's address or arguments (2026-10-21). In the
 * desktop app config.env keeps the address and arguments with these in place and the encrypted store keeps each key
 * under its id (lib/security/secretStore.ts); Settings is shown the same kind of placeholder, and one it sends back stands for
 * the key it replaced (lib/integrations/mcpServers.ts). An id is only ever given to one value, so a placeholder that was moved,
 * copied or left over from an older configuration puts back exactly the text it replaced, or nothing.
 */
const SEALED = /saved-secret-([0-9a-f]{8})/g, SEALED_PART = /saved-secret-[0-9a-f]{8}/, SEALED_WHOLE = /^saved-secret-[0-9a-f]{8}$/;
export const sealedMark = (id: string) => `saved-secret-${id}`;
export const sealedIds = (value: unknown): string[] => typeof value === "string" ? [...value.matchAll(SEALED)].map(match => match[1]) : [];
const literally = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Percent-decoded as far as it decodes, `+` as a space: how a parsed address reads the text it was written as. */
const decodedLoosely = (value: string) => value.replace(/\+/g, " ").replace(/(?:%[0-9A-Fa-f]{2})+/g, run => { try { return decodeURIComponent(run); } catch { return run; } });

/**
 * The credentials written into an MCP server's address or arguments rather than its token or env (2026-10-21): a
 * hosted server's URL with a key in its path or query (`/s/<key>/mcp`, `?api_key=`), or `--header "Authorization:
 * Bearer …"`, `--api-key=…`, `--token …` and `NAME_KEY=…` among the arguments. They are cut out and kept with the
 * token and env values (sealCredentials below), masked wherever text leaves the process, and the agent may not
 * register them (lib/integrations/mcpSetup.ts). A reference to a variable is not a credential, and neither is a placeholder.
 */
export function credentialFragments(url: unknown, args: unknown): string[] {
  const found: string[] = [];
  // A placeholder for a key already cut out is none; the text around it may still be one.
  const add = (value: string | undefined) => {
    for (const piece of (value ?? "").split(SEALED_PART)) { const trimmed = piece.trim().replace(/^["']|["']$/g, ""); if (trimmed && trimmed.length >= 8 && !REFERENCE.test(trimmed)) found.push(trimmed); }
  };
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

/**
 * The address and arguments with every key credentialFragments finds cut out and a placeholder in its place, and the
 * text each placeholder stands for. `idFor` names a value: the store keeps its ids, Settings derives its own. What is
 * cut is the text exactly as written, so openSealed puts the configuration back byte for byte. A key that a parsed
 * address found in a form not written as such (percent-encoded another way) takes its whole string with it, and if
 * anything is still found after that, every string goes whole: a key is never left behind.
 */
export function sealCredentials(url: string, args: readonly string[], idFor: (value: string) => string): { url: string; args: string[]; values: Record<string, string> } {
  const original = [url, ...args], values: Record<string, string> = {};
  const found = credentialFragments(url, args);
  // `Bearer <key>` is found whole and bare: only the key goes, so Settings still shows what kind of header it is.
  const keys = found.filter(value => { const bare = /^(?:bearer|basic|token)\s+(\S[\s\S]*)$/i.exec(value)?.[1]; return !bare || !found.includes(bare); });
  const forms = [...new Set(keys.flatMap(key => [key, encodeURIComponent(key), encodeURIComponent(key).replace(/%20/g, "+")]))].sort((a, b) => b.length - a.length);
  // One pass, longest first, so a placeholder already put in is never searched again.
  const pattern = forms.length ? new RegExp(forms.map(literally).join("|"), "g") : null;
  let strings = pattern ? original.map(text => text.replace(pattern, written => { const id = idFor(written); values[id] = written; return sealedMark(id); })) : [...original];
  for (let round = 0; round < 2; round++) {
    const left = credentialFragments(strings[0], strings.slice(1));
    if (!left.length) break;
    strings = strings.map((text, index) => {
      if (!text || SEALED_WHOLE.test(text) || (round === 0 && !left.some(key => text.includes(key) || decodedLoosely(text).includes(key)))) return text;
      const id = idFor(original[index]); values[id] = original[index]; return sealedMark(id);
    });
  }
  // Only what a placeholder still stands for: a key that went with its whole string is kept inside that string.
  const kept: Record<string, string> = {};
  for (const id of strings.flatMap(sealedIds)) if (Object.hasOwn(values, id)) kept[id] ??= values[id];
  return { url: strings[0], args: strings.slice(1), values: kept };
}

/** The text each placeholder stands for put back; one whose id `values` lacks stays as it is and is listed. */
export function openSealed(text: string, values: Readonly<Record<string, string>>): { text: string; unresolved: string[] } {
  const unresolved: string[] = [];
  return { text: text.replace(SEALED, (mark, id: string) => { if (Object.hasOwn(values, id)) return values[id]; unresolved.push(id); return mark; }), unresolved };
}

/** Which text each placeholder in `sealed` stands for, read off `real`, the same string with the text in place; null when they do not line up. */
export function sealedValues(sealed: string, real: string): Record<string, string> | null {
  const ids: string[] = [];
  const pattern = sealed.split(/saved-secret-([0-9a-f]{8})/).map((part, index) => {
    if (index % 2 === 0) return literally(part);
    if (ids.includes(part)) return `\\k<s${part}>`;
    ids.push(part); return `(?<s${part}>[\\s\\S]+?)`;
  }).join("");
  const match = new RegExp(`^${pattern}$`).exec(real);
  return match ? Object.fromEntries(ids.map(id => [id, match.groups![`s${id}`]])) : null;
}
// lib/security/secretStore.ts's marker for a key saved encrypted: no key, and masking it would hide where a key is kept.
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
      // As found, and as written there: a key in an address may be written percent-encoded.
      values.push(...credentialFragments(url, args));
      if (typeof url === "string" && Array.isArray(args) && args.every(arg => typeof arg === "string")) {
        let count = 0;
        values.push(...Object.values(sealCredentials(url, args, () => (count++).toString(16).padStart(8, "0")).values));
      }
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
function maskValues(text: string, values: readonly string[], replacement: string): string {
  for (const secret of values) {
    text = text.replaceAll(secret, replacement);
    const escaped = JSON.stringify(secret).slice(1, -1);
    if (escaped !== secret) text = text.replaceAll(escaped, replacement);
  }
  return text;
}

export function maskKnownSecrets(text: string, replacement = "[redacted]"): string {
  return maskValues(text, knownSecretValues(), replacement);
}

/** One synchronous export can mask thousands of fields. Snapshot its keys once,
 * not once per field; never retain this closure across requests or async work.
 * The next export takes a fresh snapshot, including newly configured keys. */
export function snapshotSecretMasker(): (text: string) => string {
  const values = knownSecretValues();
  return text => maskValues(text, values, "[redacted]");
}
