import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { log } from "../platform/log";
import { credentialFragments, openSealed, sealCredentials, sealedIds, sealedMark, sealedValues } from "./secretValues";

/**
 * Keys at rest. The keys the app saves (connection keys LLM_<ID>_KEY, Jev, search, Hugging Face, and each MCP server's
 * token, env values and any key written into its address or arguments) are encrypted with the operating system's key
 * store: Electron's safeStorage, which is DPAPI on Windows and the Keychain on macOS, through the bridge
 * electron/main.js installs for the Google vault too. config.secrets.json beside config.env holds only ciphertext, and
 * so does config.secrets.mcp.json, which holds the keys cut out of MCP addresses and arguments (MCP_KEYS_FILE below).
 * config.env keeps a marker in place of each key (`NAME=saved-encrypted:NAME`) and the MCP servers' configuration with
 * markers in place of their token and env values and a `saved-secret-<id>` placeholder where a key stood in an address
 * or an argument (lib/security/secretValues.ts, 2026-10-21).
 * Decrypted keys live in this process's memory, in process.env where every reader has always found them; a model's
 * commands never get them (lib/security/commandEnvironment.ts).
 *
 * Why markers: every Settings save rewrites all connection and search keys from memory, here and in 1.0.6. A writer that
 * cannot open the store (1.0.6, a start without the OS store, a locked file) copies the marker back instead of writing
 * `NAME=`, so a blank always means a removal and no key is lost; in this build such a start blanks only the keys the user
 * removed in Settings (secretWrites' `cleared`). A marker naming another key (1.0.6 copying the
 * single-endpoint LLM_API_KEY into a connection) copies that key. Hugging Face's token gets no marker: 1.0.6 would send
 * it with every download, failing public ones, and nothing rewrites HF_TOKEN unasked, so a missing line keeps a key.
 *
 * What it protects against: a copy of the profile or of a backup, and reading the file as text, such as a model's
 * command that prints config.env. What it does not: DPAPI is per user, not per app, so any process running as the same
 * user can ask the OS to decrypt the store. It is not a sandbox; lib/security/commandSafety.ts asks the owner when a model's
 * command reaches for the profile or DPAPI. The price, approved by the owner on 2026-10-01: keys do not survive copying
 * the profile to another computer, deleting the profile's `Local State` (safeStorage's key) makes them unreadable, and
 * 1.0.6 and older cannot read them.
 *
 * Without the bridge (next dev, tests, a standalone server), when the OS store fails, or when the store file cannot be
 * read at a start, the store is left untouched: keys entered then stay plain text in config.env, a later start that can
 * encrypt moves them, and Diagnostics and Settings say which case applies. A save whose store write fails, or that
 * finds the OS store gone after a start that opened it, keeps the markers of the keys the store already holds; one that
 * cannot read the store refuses rather than write them out (secretWrites). .env.local and a SPARK_CHAT_CONFIG_FILE other
 * than the profile's own config.env stay plain inputs: never migrated, never rewritten here.
 */
export const SECRET_STORE_FILE = "config.secrets.json";
/**
 * The keys cut out of MCP addresses and arguments (each server's `fragments`) live in a store file of their own, in the
 * same format (review of 2026-10-21). Releases 1.1.0 to 2.1.0 open config.secrets.json at every start and save and
 * write each server's SPARK_MCP_SECRETS entry back with only its token and env, so a key kept there was gone after a
 * rollback, and the placeholder config.env still names opened nothing ever again. They never open this file, and its
 * kept-aside copies (config.secrets.mcp.unreadable-….json) are not the ones they recover and delete. readStore and
 * writeStore join and split the two, so everything else sees one store.
 */
export const MCP_KEYS_FILE = "config.secrets.mcp.json";
const FORMAT = "spark-chat-secrets";
const UNREADABLE = /^config\.secrets(?:\.mcp)?\.unreadable-[\w-]+\.json$/;
const MCP = "SPARK_MCP_SERVERS", MCP_SECRETS = "SPARK_MCP_SECRETS";
const MARK = "saved-encrypted:";
/** Hugging Face downloads send any token they find; see the header. */
const UNMARKED = new Set(["HF_TOKEN"]);

export const secretMarker = (name: string) => `${MARK}${name}`;
const markerTarget = (value: unknown) => typeof value === "string" && value.startsWith(MARK) && /^[A-Z][A-Z0-9_]*$/.test(value.slice(MARK.length)) ? value.slice(MARK.length) : null;
/** A value that only says a key is saved in the encrypted store: never a key itself. */
export const isSecretMarker = (value: unknown) => markerTarget(value) !== null;

/** electron/main.js's bridge over safeStorage, in the main process only; the renderer never sees it. */
export type SecureStorage = { isAvailable(): boolean; encrypt(value: string): string; decrypt(value: string): string };
/**
 * no-desktop: not the desktop app; unavailable: the OS store says no or cannot decrypt anything; read-failed: the store
 * file exists but could not be read at this start; failed: saving into the store (encrypting or writing it) failed at
 * this start or a later save; custom-config: SPARK_CHAT_CONFIG_FILE is not the profile's.
 */
export type PlaintextReason = "no-desktop" | "unavailable" | "read-failed" | "failed" | "custom-config";
export type SecretProtection = {
  protection: "os" | "plaintext"; reason: PlaintextReason | null; store: string | null;
  /** Names in the store, the ones moved there at this start and the ones recovered from a store kept aside: names only. */
  names: string[]; migrated: string[]; recovered: string[];
  /** Names config.env marks as saved that this start could not open: kept, never blanked by a save (see secretWrites). */
  unopened: string[];
  /** A store this user on this computer cannot decrypt is kept aside (a copied profile, a deleted Local State). */
  unreadable: boolean;
  /** Commented or `export` lines in config.env that look like keys: the app does not read them and leaves them alone. */
  inert: string[];
  /** config.secrets.json exists but this start did not open it: its keys are kept, whether or not config.env marks them. */
  storeFile: boolean;
};
type State = "opened" | PlaintextReason;
/** storeFile: config.secrets.json exists, though this start did not open it (unavailable, read-failed). */
type Recorded = { state: State; names: string[]; migrated: string[]; recovered: string[]; unopened: string[]; inert: string[]; unreadable: boolean; storeFile: boolean };
// Shared through globalThis: instrumentation.ts and the routes are separate bundles with their own module copies.
type Host = typeof globalThis & {
  __sparkChatSecureStorage?: SecureStorage; __sparkChatProfileConfigFile?: string; __sparkChatLaunchEnvironment?: Readonly<NodeJS.ProcessEnv>;
  __sparkChatSecrets?: Recorded; __sparkChatSecretsWarned?: boolean; __sparkChatSecretsLoaded?: boolean;
};
const host = globalThis as Host;

/** A key's name. SPARK_MCP_SERVERS is the MCP servers' configuration, whose token and env values are keys. */
const SECRET_NAME = /^(?!SPARK_)[A-Z][A-Z0-9_]*_(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?)$/;
export const isSecretName = (name: string) => SECRET_NAME.test(name) || name === MCP;
/** What the store may hold: plain key names and the MCP servers' secrets by server ID. */
const storable = (name: string) => SECRET_NAME.test(name) || name === MCP_SECRETS;
/** "not-needed" is the placeholder of a connection without a key (lib/models/localModelConnection.ts), not a key. */
const isKeyValue = (value: string) => Boolean(value) && value !== "not-needed" && !isSecretMarker(value);

/** Where saveConfigValues writes: the profile's config.env in the desktop app, .env.local beside a development server. */
export const configPath = () => process.env.SPARK_CHAT_CONFIG_FILE || join(/* turbopackIgnore: true */ process.cwd(), ".env.local");

/** A unique temporary file renamed over the target, so a reader never sees half a file. */
export function replaceFile(path: string, content: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.config-${randomUUID()}.tmp`);
  try { writeFileSync(/* turbopackIgnore: true */ temp, content, { flag: "wx", mode: 0o600 }); renameSync(temp, path); }
  finally { try { unlinkSync(temp); } catch { /* Already renamed. */ } }
}

type Target = { storage: SecureStorage; config: string; file: string; keys: string };
const samePath = (a: string, b: string) => { const x = resolve(a), y = resolve(b); return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y; };
function target(): Target | PlaintextReason {
  const storage = host.__sparkChatSecureStorage, profile = host.__sparkChatProfileConfigFile, config = configPath();
  if (!storage || !profile) return "no-desktop";
  if (!samePath(config, profile)) return "custom-config";
  try { if (storage.isAvailable() !== true) return "unavailable"; } catch { return "unavailable"; }
  return { storage, config, file: join(dirname(config), SECRET_STORE_FILE), keys: join(dirname(config), MCP_KEYS_FILE) };
}

/** The store exists but does not decrypt or parse: another user or computer, a deleted Local State, or a damaged file. */
class LockedStore extends Error {}
function readStoreFile(storage: SecureStorage, path: string): Record<string, string> | null {
  let text: string;
  try { text = readFileSync(/* turbopackIgnore: true */ path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw new Error("The key store could not be read."); }
  try {
    const file = JSON.parse(text) as { format?: unknown; version?: unknown; data?: unknown };
    if (file.format !== FORMAT || file.version !== 1 || typeof file.data !== "string") throw new Error("format");
    const values: unknown = JSON.parse(storage.decrypt(file.data));
    if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("content");
    // SPARK_MCP_SERVERS: the whole list, as the first version of this store kept it; loadSecrets converts it.
    return Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => (storable(entry[0]) || entry[0] === MCP) && typeof entry[1] === "string"));
  } catch { throw new LockedStore("The key store cannot be decrypted by this user on this computer."); }
}

function writeStoreFile(storage: SecureStorage, path: string, values: Record<string, string>) {
  const plain = JSON.stringify(Object.fromEntries(Object.entries(values).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
  let data: string;
  // Read back before any plain copy goes: a key is never left only in a file nobody can decrypt. Fixed messages: an
  // error from the OS store never carries a value into a log or a response.
  try { data = storage.encrypt(plain); if (typeof data !== "string" || !data || storage.decrypt(data) !== plain) throw new Error("round trip"); }
  catch { throw new Error("The operating system's key store did not save the keys."); }
  replaceFile(path, `${JSON.stringify({ format: FORMAT, version: 1, cipher: "electron-safeStorage", data })}\n`);
}

/** The MCP keys file's servers put back into the store's SPARK_MCP_SECRETS, each beside its token and env. */
function withFragments(values: Record<string, string>, keys: Record<string, string> | null): Record<string, string> {
  const fragments = parseSecrets(keys?.[MCP_SECRETS]);
  if (!Object.keys(fragments).length) return values;
  const joined = { ...values }, secrets = parseSecrets(values[MCP_SECRETS]);
  for (const [id, secret] of Object.entries(fragments)) if (secret.fragments) { const into = secrets[id] ??= {}; into.fragments = { ...secret.fragments, ...into.fragments }; }
  putMcp(joined, secrets);
  return joined;
}
/** Both files as one map (MCP_KEYS_FILE); either one that does not open throws, as readStoreFile does. */
function readStore(t: Target): Record<string, string> | null {
  const values = readStoreFile(t.storage, t.file), keys = readStoreFile(t.storage, t.keys);
  return values || keys ? withFragments(values ?? {}, keys) : null;
}
/**
 * The keys of MCP addresses and arguments into MCP_KEYS_FILE, everything else into config.secrets.json. The keys file
 * goes first and is written once it has held a key, so whichever write fails, a placeholder config.env still names
 * opens: loadSecrets keeps every one config.env names and secretWrites every one the store held (keepFragments).
 */
function writeStore(t: Target, values: Record<string, string>) {
  const rest = { ...values }, secrets = parseSecrets(values[MCP_SECRETS]), keys: McpSecrets = {};
  for (const [id, { fragments, ...secret }] of Object.entries(secrets)) {
    if (fragments && Object.keys(fragments).length) keys[id] = { fragments };
    if (secret.token !== undefined || secret.env) secrets[id] = secret; else delete secrets[id];
  }
  putMcp(rest, secrets);
  if (Object.keys(keys).length || existsSync(/* turbopackIgnore: true */ t.keys)) writeStoreFile(t.storage, t.keys, Object.keys(keys).length ? { [MCP_SECRETS]: JSON.stringify(keys) } : {});
  writeStoreFile(t.storage, t.file, rest);
}

/** Whether the OS store encrypts and decrypts at all right now: a store that does not open while this works was made elsewhere. */
function roundTrips(storage: SecureStorage) {
  try { const probe = randomUUID(); return storage.decrypt(storage.encrypt(probe)) === probe; } catch { return false; }
}

/**
 * Renamed, never overwritten or deleted while it does not open: its keys may open again (a restored Local State).
 * config.secrets.json becomes config.secrets.unreadable-….json, MCP_KEYS_FILE config.secrets.mcp.unreadable-….json.
 */
function setAside(file: string) {
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const kept = join(dirname(file), `${basename(file, ".json")}.unreadable-${stamp}-${randomUUID().slice(0, 8)}.json`);
  renameSync(file, kept);
  log("warn", "secrets.store_set_aside", { kept: basename(kept) });
}
const keptAside = (t: Target) => { try { return readdirSync(dirname(t.file)).filter(name => UNREADABLE.test(name)).sort().reverse().slice(0, 8); } catch { return []; } };

// ---- MCP: the configuration stays in config.env, each server's token, env values and the keys cut out of its address
// and arguments (`fragments`, by placeholder id) go into the store.
type McpSecret = { token?: string; env?: Record<string, string>; fragments?: Record<string, string> };
type McpSecrets = Record<string, McpSecret>;
type McpServerLike = { id?: unknown; token?: unknown; env?: unknown; url?: unknown; args?: unknown };
const MCP_MARK = secretMarker(MCP);
const textList = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === "string");
/** Whether a server has an address or arguments as text, where a key may be written. */
const sealable = (item: McpServerLike) => typeof item.url === "string" || textList(item.args);
/**
 * One server's address and arguments against the keys the store holds for it: each placeholder takes the value stored
 * under its id (one the store lacks stays, counted in `unopened`), then every key in them is cut out again. A value
 * keeps its id while it stays the same, so a start or a save that changes nothing writes the same bytes; a new value
 * gets an id no placeholder has used. `plain`: a key was written there as text, which this moves into the store.
 */
function sealMcp(item: McpServerLike, stored: Record<string, string>) {
  const url = typeof item.url === "string" ? item.url : "", args = textList(item.args) ? item.args : [];
  const openedUrl = openSealed(url, stored), openedArgs = args.map(arg => openSealed(arg, stored));
  const unopened = new Set([...openedUrl.unresolved, ...openedArgs.flatMap(arg => arg.unresolved)]).size;
  const used = new Set([...Object.keys(stored), ...sealedIds(url), ...args.flatMap(sealedIds)]), given = new Map<string, string>();
  const idFor = (value: string) => {
    let id = given.get(value) ?? Object.keys(stored).find(key => stored[key] === value);
    while (!id) { const fresh = randomBytes(4).toString("hex"); if (!used.has(fresh)) id = fresh; }
    used.add(id); given.set(value, id);
    return id;
  };
  const sealed = sealCredentials(openedUrl.text, openedArgs.map(arg => arg.text), idFor);
  return { url: sealed.url, args: sealed.args, realUrl: openedUrl.text, realArgs: openedArgs.map(arg => arg.text), values: sealed.values, unopened, plain: credentialFragments(url, args).length > 0 };
}
function decodeList(raw: string): McpServerLike[] | null {
  try { const list: unknown = JSON.parse(Buffer.from(raw, "base64").toString("utf8")); return Array.isArray(list) ? list : null; } catch { return null; }
}
const encodeList = (list: unknown[]) => Buffer.from(JSON.stringify(list)).toString("base64");
function parseSecrets(raw: string | undefined): McpSecrets {
  try { const value: unknown = JSON.parse(raw || "{}"); return value && typeof value === "object" && !Array.isArray(value) ? value as McpSecrets : {}; } catch { return {}; }
}
/**
 * One MCP configuration as a writer gave it, against the secrets the store holds: plain values move into the secrets,
 * markers take the stored value, an empty token or a missing env name removes it, a key no longer in the address or
 * arguments is dropped, a server that left the list takes its secrets along. `config` has markers only, `joined` the
 * real values (and a marker where none is stored).
 */
function mergeMcp(raw: string, stored: McpSecrets) {
  const list = decodeList(raw);
  // Not a list: nothing to separate. Kept whole, so no configuration is lost.
  if (!list) return null;
  const secrets: McpSecrets = {}, config: unknown[] = [], joined: unknown[] = [];
  let moved = 0, unopened = 0;
  for (const item of list) {
    if (!item || typeof item !== "object" || typeof item.id !== "string") { config.push(item); joined.push(item); continue; }
    const id = item.id, before = stored[id] ?? {}, after: McpSecret = {};
    const marked = { ...item } as McpServerLike & Record<string, unknown>, real = { ...item } as McpServerLike & Record<string, unknown>;
    if (typeof item.token === "string" && item.token) {
      const value = isSecretMarker(item.token) ? before.token : item.token;
      if (!isSecretMarker(item.token)) moved++;
      if (value !== undefined) { after.token = value; marked.token = MCP_MARK; real.token = value; } else { unopened++; marked.token = item.token; }
    }
    if (item.env && typeof item.env === "object" && !Array.isArray(item.env)) {
      const markedEnv: Record<string, unknown> = {}, realEnv: Record<string, unknown> = {};
      for (const [name, entry] of Object.entries(item.env as Record<string, unknown>)) {
        if (typeof entry !== "string" || !entry) { markedEnv[name] = entry; realEnv[name] = entry; continue; }
        const value = isSecretMarker(entry) ? before.env?.[name] : entry;
        if (!isSecretMarker(entry)) moved++;
        if (value !== undefined) { (after.env ??= {})[name] = value; markedEnv[name] = MCP_MARK; realEnv[name] = value; }
        else { unopened++; markedEnv[name] = entry; realEnv[name] = entry; }
      }
      marked.env = markedEnv; real.env = realEnv;
    }
    if (sealable(item)) {
      const sealed = sealMcp(item, before.fragments ?? {});
      if (sealed.plain) moved++;
      unopened += sealed.unopened;
      if (typeof item.url === "string") { marked.url = sealed.url; real.url = sealed.realUrl; }
      if (textList(item.args)) { marked.args = sealed.args; real.args = sealed.realArgs; }
      if (Object.keys(sealed.values).length) after.fragments = sealed.values;
    }
    if (after.token !== undefined || after.env || after.fragments) secrets[id] = after;
    config.push(marked); joined.push(real);
  }
  return { config: encodeList(config), joined: encodeList(joined), secrets, moved, unopened };
}
/** The stored MCP secrets as a store entry, or absent when there are none. */
function putMcp(next: Record<string, string>, secrets: McpSecrets) {
  if (Object.keys(secrets).length) next[MCP_SECRETS] = JSON.stringify(secrets); else delete next[MCP_SECRETS];
}
/**
 * A save keeps every key the store held for an address or arguments beside the ones it writes. config.env is renamed
 * after the store is written: when that fails (another program holds it) or the app stops in between, its placeholders
 * still name the keys the save replaced. Unlike a token's or an env value's marker, which names its place, a placeholder
 * names its value. The next start keeps only what config.env names (loadSecrets' mergeMcp).
 */
function keepFragments(secrets: McpSecrets, before: McpSecrets): McpSecrets {
  for (const [id, secret] of Object.entries(before)) {
    if (!secret.fragments || !Object.keys(secret.fragments).length) continue;
    const into = secrets[id] ??= {};
    into.fragments = { ...secret.fragments, ...into.fragments };
  }
  return secrets;
}

// ---- config.env as electron/main.js reads it: no comment, the whole left side is the name, the value trimmed, the first line of a name wins.
type Line = { bytes: Buffer; name: string | null; value: string; first: boolean; prefix: string; eol: string };
function lines(bytes: Buffer): { lines: Line[]; inert: string[] } {
  const result: Line[] = [], inert = new Set<string>(), seen = new Set<string>();
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(0x0a, start), end = newline === -1 ? bytes.length : newline + 1;
    const segment = bytes.subarray(start, end), raw = segment.toString("utf8"), eol = raw.match(/\r?\n$/)?.[0] ?? "", line = raw.slice(0, raw.length - eol.length);
    start = end;
    const index = line.indexOf("="), comment = /^\s*#/.test(line), name = index > 0 && !comment ? line.slice(0, index).trim() : "";
    if (!isSecretName(name)) {
      // `# NAME=value` and `export NAME=value` are not read as NAME by main.js: reported, never moved or changed.
      const loose = line.match(/^\s*(?:#\s*)?(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(\S.*)$/);
      if (loose && (comment || /^\s*export\s/.test(line)) && isSecretName(loose[1]) && isKeyValue(loose[2].trim())) inert.add(loose[1]);
      result.push({ bytes: segment, name: null, value: "", first: false, prefix: "", eol });
      continue;
    }
    const after = line.slice(index + 1), first = !seen.has(name);
    seen.add(name);
    result.push({ bytes: segment, name, value: after.trim(), first, prefix: line.slice(0, index + 1) + (after.match(/^\s*/)?.[0] ?? ""), eol });
  }
  return { lines: result, inert: [...inert].sort() };
}

/** The first value of each key name in config.env, by kind: plain keys, blanks, markers; plus the inert lines. Names only leave this module through tests. */
export function scanConfig(bytes: Buffer): { plain: Record<string, string>; blank: string[]; marked: string[]; inert: string[] } {
  const scan = lines(bytes), plain: Record<string, string> = {}, blank: string[] = [], marked: string[] = [];
  for (const line of scan.lines) {
    if (!line.name || !line.first) continue;
    if (!line.value) blank.push(line.name); else if (isSecretMarker(line.value)) marked.push(line.name); else if (isKeyValue(line.value)) plain[line.name] = line.value;
  }
  return { plain, blank, marked, inert: scan.inert };
}

const launched = (name: string) => (host.__sparkChatLaunchEnvironment ?? {} as Readonly<Record<string, string | undefined>>)[name] !== undefined;
/** A variable the app was launched with outranks a saved key, as it outranked config.env (electron/main.js). */
function load(values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) if (!launched(name)) process.env[name] = value;
}
/** A marker in memory is no key: readers would send it. Its name is remembered so a save keeps the marker (secretWrites). */
function forgetMarkers(): string[] {
  const unopened: string[] = [];
  for (const [name, value] of Object.entries(process.env)) {
    if (!SECRET_NAME.test(name) || !isSecretMarker(value) || launched(name)) continue;
    delete process.env[name]; unopened.push(name);
  }
  // MCP markers stay in the configuration (lib/integrations/mcpServers.ts never uses one), so a save keeps them.
  const servers = process.env[MCP] ? decodeList(process.env[MCP]) : null;
  if (servers?.some(server => isSecretMarker(server?.token) || Object.values(server?.env && typeof server.env === "object" ? server.env as Record<string, unknown> : {}).some(isSecretMarker)
    || sealedIds(server?.url).length > 0 || (textList(server?.args) && server.args.some(arg => sealedIds(arg).length > 0)))) unopened.push(MCP);
  return unopened.sort();
}

const fresh = (state: State = "opened"): Recorded => ({ state, names: [], migrated: [], recovered: [], unopened: [], inert: [], unreadable: false, storeFile: false });
const storedNames = (values: Record<string, string>) => Object.keys(values).filter(name => SECRET_NAME.test(name) || name === MCP_SECRETS).map(name => name === MCP_SECRETS ? MCP : name).sort();

/**
 * Once per server start (instrumentation.ts), before anything reads a key: plain keys in the profile's config.env move
 * into the store and leave a marker, then the stored keys go into process.env. electron/main.js has loaded config.env and
 * .env.local by then; a stored key outranks .env.local, as config.env did. Idempotent: a second start finds nothing to move.
 */
export function loadSecrets(): SecretProtection {
  // Next.js calls register() twice in one standalone server (two server.started lines): the first call does the work,
  // and a second must not forget what it moved or overwrite a key saved in between.
  if (host.__sparkChatSecretsLoaded) return secretProtection();
  host.__sparkChatSecretsLoaded = true;
  const t = target(), recorded = host.__sparkChatSecrets = fresh(typeof t === "string" ? t : "opened");
  let bytes: Buffer | null = null;
  try { bytes = readFileSync(/* turbopackIgnore: true */ typeof t === "string" ? configPath() : t.config); } catch { /* No config file yet. */ }
  const scan = lines(bytes ?? Buffer.alloc(0));
  recorded.inert = scan.inert;
  if (scan.inert.length) log("info", "secrets.inert_lines", { names: scan.inert });
  // Not opened at this start: nothing is written, markers leave memory, keys entered now stay plain text until a start that opens.
  const unopened = (state: State, event: string, fields: Record<string, unknown>) => {
    recorded.state = state; recorded.unopened = forgetMarkers();
    const profile = host.__sparkChatProfileConfigFile;
    recorded.storeFile = Boolean(profile) && existsSync(/* turbopackIgnore: true */ join(dirname(profile!), SECRET_STORE_FILE));
    log(state === "no-desktop" || state === "custom-config" ? "info" : "warn", event, { ...fields, unopened: recorded.unopened });
    return secretProtection();
  };
  if (typeof t === "string") return unopened(t, "secrets.plaintext", { reason: t });

  // The store, then the MCP keys file: each one that does not decrypt is kept aside on its own. This change's first
  // version kept the MCP keys in the store itself (`inStore`), where a store-era release prunes them: written out below.
  let stored: Record<string, string> = {}, inStore = false;
  for (const file of [t.file, t.keys]) {
    let values: Record<string, string> | null;
    try { values = readStoreFile(t.storage, file); }
    catch (error) {
      if (!(error instanceof LockedStore)) return unopened("read-failed", "secrets.store_read_failed", { store: basename(file) });
      // The OS store itself fails: not this file's fault, so it stays where it is.
      if (!roundTrips(t.storage)) return unopened("unavailable", "secrets.plaintext", { reason: "unavailable", store: basename(file) });
      log("warn", "secrets.store_unreadable", { store: basename(file) });
      try { setAside(file); } catch { return unopened("read-failed", "secrets.store_read_failed", { store: basename(file) }); }
      values = null;
    }
    if (file === t.file) inStore = Object.values(parseSecrets(values?.[MCP_SECRETS])).some(secret => secret?.fragments);
    stored = file === t.file ? values ?? {} : withFragments(stored, values);
  }

  // What the file holds, for a start whose write fails: Diagnostics then counts only keys that really are encrypted.
  const onDisk = storedNames(stored);
  // A store kept aside that opens now (its Local State is back) gives what the current one lacks and config.env did not remove.
  const blankNames = new Set(scan.lines.filter(line => line.name && line.first && !line.value).map(line => line.name!));
  const recovered: string[] = [], recoveredFiles: string[] = [];
  for (const name of keptAside(t)) {
    let old: Record<string, string> | null;
    try { old = readStoreFile(t.storage, join(dirname(t.file), name)); } catch { continue; }
    recoveredFiles.push(name);
    for (const [key, value] of Object.entries(old ?? {})) {
      if (key === MCP_SECRETS) {
        const current = parseSecrets(stored[MCP_SECRETS]);
        for (const [id, secret] of Object.entries(parseSecrets(value))) {
          const into = current[id] ??= {};
          if (secret.token !== undefined && into.token === undefined) { into.token = secret.token; recovered.push(`${MCP}:${id}`); }
          for (const [env, entry] of Object.entries(secret.env ?? {})) if ((into.env ??= {})[env] === undefined) { into.env[env] = entry; recovered.push(`${MCP}:${id}`); }
          // An id is never given to another value, so a placeholder still in config.env takes the one it was made for.
          for (const [fragment, entry] of Object.entries(secret.fragments ?? {})) if ((into.fragments ??= {})[fragment] === undefined) { into.fragments[fragment] = entry; recovered.push(`${MCP}:${id}`); }
        }
        putMcp(stored, current);
        // A first-version store's whole MCP list (SPARK_MCP_SERVERS) comes back as such and is converted below.
      } else if ((storable(key) || key === MCP) && !Object.hasOwn(stored, key) && !blankNames.has(key)) { stored[key] = value; recovered.push(key); }
    }
  }

  const next: Record<string, string> = { ...stored }, original = { ...stored };
  const moved: string[] = [], removed: string[] = [], copied: string[] = [], missing: string[] = [];
  const rewrite = new Map<number, string | null>();
  let mcpMemory: string | undefined, mcpLine = -1;
  scan.lines.forEach((line, index) => {
    if (!line.name) return;
    if (!line.first) {
      // A later line of a name main.js never reads: a plain key there would stay on disk unused.
      if (line.name !== MCP && isKeyValue(line.value)) rewrite.set(index, null);
      return;
    }
    if (line.name === MCP) { mcpLine = index; return; }
    const name = line.name, source = markerTarget(line.value);
    if (!line.value) { if (Object.hasOwn(original, name)) { delete next[name]; removed.push(name); } return; }
    if (line.value === "not-needed") return;
    if (source) {
      if (original[source] === undefined) { missing.push(name); return; }
      if (source !== name) { next[name] = original[source]; copied.push(name); rewrite.set(index, UNMARKED.has(name) ? null : secretMarker(name)); }
      return;
    }
    next[name] = line.value; moved.push(name);
    rewrite.set(index, UNMARKED.has(name) ? null : secretMarker(name));
  });
  // The MCP configuration: from config.env, or from a store of this change's first version, which kept the whole list
  // encrypted and none in config.env; servers an older version added to config.env since are kept beside it, and a
  // blank it wrote (1.0.6 removing its own last server) never removes a list it could not see.
  const legacy = next[MCP]; delete next[MCP];
  const legacyList = legacy ? decodeList(legacy) : null;
  let mcpAppend: string | null = null, mcpValue = mcpLine >= 0 && (scan.lines[mcpLine].value || !legacyList) ? scan.lines[mcpLine].value : legacy;
  let storedMcp = parseSecrets(original[MCP_SECRETS]);
  if (legacyList) {
    storedMcp = { ...mergeMcp(legacy!, {})?.secrets, ...storedMcp };
    const current = mcpValue && mcpLine >= 0 ? decodeList(mcpValue) : null;
    if (current) { const ids = new Set(current.map(server => server?.id)); mcpValue = encodeList([...current, ...legacyList.filter(server => !ids.has(server?.id))]); }
  }
  if (mcpLine >= 0 && !mcpValue) { if (next[MCP_SECRETS]) removed.push(MCP); delete next[MCP_SECRETS]; }
  else if (mcpValue) {
    const merged = mergeMcp(mcpValue, storedMcp);
    if (merged) {
      putMcp(next, merged.secrets);
      if (merged.moved) moved.push(MCP);
      if (merged.unopened) missing.push(MCP);
      if (mcpLine >= 0) { if (merged.config !== scan.lines[mcpLine].value) rewrite.set(mcpLine, merged.config); } else mcpAppend = merged.config;
      mcpMemory = merged.joined;
    } else if (mcpLine < 0) mcpAppend = mcpValue;
  }

  // A stored key without a line (this change's first version left none, a recovered store) gets its marker, so a writer
  // that cannot open the store copies the marker back instead of writing a blank.
  const lined = new Set(scan.lines.flatMap(line => line.name ? [line.name] : []));
  const appends = Object.keys(next).filter(name => SECRET_NAME.test(name) && !UNMARKED.has(name) && !lined.has(name)).sort().map(name => `${name}=${secretMarker(name)}`);
  if (mcpAppend !== null) appends.push(`${MCP}=${mcpAppend}`);

  const changed = JSON.stringify(Object.entries(next).sort()) !== JSON.stringify(Object.entries(original).sort()) || legacy !== undefined || recoveredFiles.length > 0 || inStore;
  let saved = !changed;
  try {
    if (changed) { writeStore(t, next); saved = true; }
    // The store holds them now, so config.env may lose them; if this rename fails, the next start moves them again.
    if (rewrite.size || appends.length) {
      const parts = scan.lines.map((line, index) => !rewrite.has(index) ? line.bytes : rewrite.get(index) === null ? Buffer.alloc(0) : Buffer.from(`${line.prefix}${rewrite.get(index)}${line.eol}`, "utf8"));
      if (appends.length) { const text = Buffer.concat(parts).toString("utf8"); parts.push(Buffer.from(`${text && !text.endsWith("\n") ? "\n" : ""}${appends.join("\n")}\n`, "utf8")); }
      replaceFile(t.config, Buffer.concat(parts));
    }
    // Every key it held now lives in the current store, or was replaced or removed since.
    for (const name of recoveredFiles) { try { unlinkSync(join(dirname(t.file), name)); } catch { /* Tried again at the next start. */ } }
  } catch {
    // Nothing is lost: config.env still has its keys, which main.js loaded, and the store still has the rest.
    recorded.state = "failed";
    log("warn", "secrets.migration_failed", { names: moved });
  }
  if (recorded.state === "opened") {
    recorded.migrated = moved; recorded.recovered = [...new Set(recovered)].sort();
    if (moved.length) log("info", "secrets.migrated", { count: moved.length, names: moved });
    if (copied.length) log("info", "secrets.copied", { names: copied });
    if (removed.length) log("info", "secrets.removed", { names: removed });
    if (recovered.length) log("info", "secrets.recovered", { names: recorded.recovered, files: recoveredFiles });
  }
  // Memory gets what is now in use, written or not: the keys a failed write left in config.env equal these.
  const values = Object.fromEntries(Object.entries(next).filter(([name]) => name !== MCP_SECRETS));
  load(values);
  if (mcpMemory !== undefined && !launched(MCP)) process.env[MCP] = mcpMemory;
  recorded.unopened = [...new Set([...forgetMarkers(), ...missing])].sort();
  recorded.unreadable = keptAside(t).length > 0;
  if (recorded.unopened.length) log("warn", "secrets.unopened", { names: recorded.unopened });
  recorded.names = saved ? storedNames(next) : onDisk;
  return secretProtection();
}

/**
 * After the store failed to save: a key it already holds unchanged keeps its line (a marker) and memory, so a failure never
 * turns stored keys back into plain text; a key that is new or changed is written as plain text, which a later start
 * moves; a blank removes a stored key only when the user cleared it (config.env's blank then removes it at that start).
 * MCP tokens, env values and keys in an address or arguments the store holds unchanged become markers and placeholders
 * again; new ones stay as given.
 */
function plainWrites(names: string[], values: Record<string, string>, current: Record<string, string>, skip: Set<string>, removals: Set<string>,
  file: Map<string, string | null | undefined>, env: Record<string, string>) {
  file.clear(); for (const name of skip) file.set(name, null);
  for (const key of Object.keys(env)) delete env[key];
  const stored = parseSecrets(current[MCP_SECRETS]);
  for (const name of names) {
    if (skip.has(name)) continue;
    const value = values[name];
    if (name === MCP) { file.set(name, value ? markStoredMcp(value, stored) ?? value : value); env[name] = value; continue; }
    // A marker is no key: written back as it came, never into memory.
    if (isSecretMarker(value)) { file.set(name, value); continue; }
    if (Object.hasOwn(current, name) && (value === current[name] || (!value && !removals.has(name)))) { file.set(name, null); continue; }
    file.set(name, value); env[name] = value;
  }
}
/**
 * What the store holds as far as this process knows, for a save after the OS store went away mid-session (it cannot be
 * decrypted then): the value in memory of each key config.env marks, of each MCP token and env value it marks, and of
 * each key a placeholder in an MCP address or argument stands for.
 * loadSecrets and every save since put exactly those into memory, so an unchanged key keeps its marker and only a key
 * that is new or changed is written as plain text (plainWrites).
 */
function remembered(recorded: Recorded): Record<string, string> {
  let bytes: Buffer;
  try { bytes = readFileSync(/* turbopackIgnore: true */ configPath()); } catch { return {}; }
  const current: Record<string, string> = {}, lined = new Set<string>();
  for (const line of lines(bytes).lines) {
    if (!line.name || !line.first) continue;
    lined.add(line.name);
    if (line.name === MCP) {
      const memory = new Map((decodeList(process.env[MCP] ?? "") ?? []).map(server => [server?.id, server] as const)), secrets: McpSecrets = {};
      for (const item of decodeList(line.value) ?? []) {
        const real = typeof item?.id === "string" ? memory.get(item.id) : undefined;
        if (!real) continue;
        const kept: McpSecret = {};
        if (isSecretMarker(item.token) && isKeyValue(String(real.token ?? ""))) kept.token = String(real.token);
        const env = item.env && typeof item.env === "object" ? item.env as Record<string, unknown> : {}, realEnv = real.env && typeof real.env === "object" ? real.env as Record<string, unknown> : {};
        for (const [name, value] of Object.entries(env)) if (isSecretMarker(value) && typeof realEnv[name] === "string" && isKeyValue(realEnv[name] as string)) (kept.env ??= {})[name] = realEnv[name] as string;
        // A placeholder's key is what memory has where config.env has the placeholder; one memory still holds as such did not open.
        const pairs: [unknown, unknown][] = [[item.url, real.url], ...(textList(item.args) && textList(real.args) && item.args.length === real.args.length ? item.args.map((arg, index) => [arg, (real.args as string[])[index]] as [unknown, unknown]) : [])];
        for (const [sealed, text] of pairs) {
          if (typeof sealed !== "string" || typeof text !== "string" || !sealedIds(sealed).length) continue;
          for (const [id, value] of Object.entries(sealedValues(sealed, text) ?? {})) if (!sealedIds(value).length) (kept.fragments ??= {})[id] = value;
        }
        if (kept.token !== undefined || kept.env || kept.fragments) secrets[item.id as string] = kept;
      }
      putMcp(current, secrets);
      continue;
    }
    const value = process.env[line.name];
    if (isSecretMarker(line.value) && value && isKeyValue(value)) current[line.name] = value;
  }
  // Hugging Face's token has no line (the header): memory holds what the store held at this start.
  for (const name of recorded.names) if (UNMARKED.has(name) && !lined.has(name) && process.env[name]) current[name] = process.env[name]!;
  return current;
}

/**
 * A configuration with a marker for each token and env value the store holds as it is, and a placeholder wherever the
 * address or arguments still have a key it holds; new or changed values stay.
 */
function markStoredMcp(raw: string, stored: McpSecrets): string | null {
  const list = decodeList(raw);
  if (!list) return null;
  return encodeList(list.map(item => {
    if (!item || typeof item !== "object" || typeof item.id !== "string") return item;
    const before = stored[item.id] ?? {}, out = { ...item } as McpServerLike & Record<string, unknown>;
    if (typeof item.token === "string" && item.token && item.token === before.token) out.token = MCP_MARK;
    if (item.env && typeof item.env === "object" && !Array.isArray(item.env)) {
      out.env = Object.fromEntries(Object.entries(item.env as Record<string, unknown>).map(([name, value]) => [name, typeof value === "string" && value && value === before.env?.[name] ? MCP_MARK : value]));
    }
    // One pass, longest first, as sealCredentials cuts: a placeholder already put in is never searched again.
    const fragments = Object.entries(before.fragments ?? {}).filter(([, value]) => typeof value === "string" && value).sort(([, a], [, b]) => b.length - a.length);
    if (fragments.length) {
      const ids = new Map(fragments.map(([id, value]) => [value, id] as const).reverse());
      const pattern = new RegExp(fragments.map(([, value]) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
      const mark = (text: string) => text.replace(pattern, value => sealedMark(ids.get(value)!));
      if (typeof item.url === "string") out.url = mark(item.url);
      if (textList(item.args)) out.args = item.args.map(mark);
    }
    return out;
  }));
}

/**
 * For saveConfigValues, before config.env changes: what config.env gets for each key among `values` (a value, null to
 * keep its line as it is, undefined to drop it) and what process.env gets. In the desktop app with the store opened the
 * keys go into the store and config.env gets markers; otherwise they stay plain text. Either way a blank for a key this
 * start could not open keeps its marker: the writer only did not know the key (every Settings save rewrites them all).
 * Only `cleared`, the names the user removed in this build's Settings (a key, its connection), are blanked then.
 * A store that does not read at save time refuses the save (it throws, nothing is written): writing around it would
 * put every key it holds into config.env as plain text. A store that reads but does not save, or an OS store gone since
 * this start opened the store, keeps its keys' markers (plainWrites).
 */
export function secretWrites(values: Record<string, string>, cleared: Iterable<string> = []): { file: Map<string, string | null | undefined>; env: Record<string, string> } {
  const file = new Map<string, string | null | undefined>(), env: Record<string, string> = {};
  const names = Object.keys(values).filter(isSecretName);
  if (!names.length) return { file, env };
  const t = target(), recorded = host.__sparkChatSecrets ??= fresh(typeof t === "string" ? t : "opened");
  const unopened = new Set(recorded.unopened), removals = new Set(cleared);
  // A store file this start could not open may hold keys config.env does not mark (an older store): any blank keeps its line.
  const unknown = (recorded.state === "unavailable" || recorded.state === "read-failed") && recorded.storeFile;
  const keep = new Set(names.filter(name => name !== MCP && !values[name] && (unopened.has(name) || unknown) && !removals.has(name)));
  for (const name of keep) file.set(name, null);
  // The store opened at this start but the OS store is gone now (a locked Keychain, a keyring that quit): writing the keys
  // from memory would put every one into config.env as plain text. The save goes on as one whose store write failed.
  if (typeof t === "string" && t !== "custom-config" && (recorded.state === "opened" || recorded.state === "failed")) {
    const was = recorded.state;
    recorded.state = "failed";
    if (was === "opened" || !host.__sparkChatSecretsWarned) { host.__sparkChatSecretsWarned = true; log("warn", "secrets.plaintext", { reason: t, at: "save" }); }
    plainWrites(names, values, remembered(recorded), keep, removals, file, env);
    return { file, env };
  }
  if (typeof t !== "string" && (recorded.state === "opened" || recorded.state === "failed")) {
    let current: Record<string, string>;
    try { current = readStore(t) ?? {}; }
    catch (error) {
      log("warn", "secrets.store_read_failed", { store: basename(t.file), at: "save" });
      throw new Error(error instanceof LockedStore
        ? "Nothing was saved: the encrypted key store (config.secrets.json) did not open. Restart the app; Diagnostics then says what happened to the saved keys."
        : "Nothing was saved: the encrypted key store (config.secrets.json) could not be read, perhaps because another program such as a backup or a virus scan holds it. Try again in a moment.");
    }
    const next = { ...current }, removed: string[] = [];
    let mcpUnopened = false;
    for (const name of names) {
      if (keep.has(name)) continue;
      const value = values[name];
      if (name === MCP) {
        const merged = value ? mergeMcp(value, parseSecrets(current[MCP_SECRETS])) : null;
        if (!value) { if (next[MCP_SECRETS]) removed.push(MCP); delete next[MCP_SECRETS]; file.set(name, ""); env[name] = ""; }
        else if (!merged) { file.set(name, value); env[name] = value; }
        else { putMcp(next, keepFragments(merged.secrets, parseSecrets(current[MCP_SECRETS]))); file.set(name, merged.config); env[name] = merged.joined; mcpUnopened = merged.unopened > 0; }
        continue;
      }
      const source = markerTarget(value);
      if (source && current[source] === undefined) { file.set(name, null); continue; }
      const real = source ? current[source] : value;
      if (!isKeyValue(real)) { if (Object.hasOwn(next, name)) removed.push(name); delete next[name]; file.set(name, real); env[name] = real; continue; }
      next[name] = real; file.set(name, UNMARKED.has(name) ? undefined : secretMarker(name)); env[name] = real;
    }
    delete next[MCP];
    try { writeStore(t, next); }
    catch {
      recorded.state = "failed";
      if (!host.__sparkChatSecretsWarned) { host.__sparkChatSecretsWarned = true; log("warn", "secrets.plaintext", { reason: "failed" }); }
      plainWrites(names, values, current, keep, removals, file, env);
      return { file, env };
    }
    if (removed.length) log("info", "secrets.removed", { names: removed });
    // A key written now is no longer one this start could not open; a kept marker still is. A start whose move failed
    // stays "failed": config.env still holds the plain keys it left there until a later start moves them.
    const still = (name: string) => keep.has(name) || !Object.hasOwn(values, name) || (name === MCP && mcpUnopened);
    Object.assign(recorded, { names: storedNames(next), unopened: recorded.unopened.filter(still) });
    return { file, env };
  }
  for (const name of names) if (!keep.has(name)) { file.set(name, values[name]); env[name] = values[name]; }
  return { file, env };
}

/** A key this start could not open but config.env marks as saved: settings treat it as present, readers do not have it. */
export const savedKeyUnopened = (name: string) => (host.__sparkChatSecrets?.unopened ?? []).includes(name);

/** Names only, for lib/security/commandEnvironment.ts: a stored key's name stays out of a model's commands like a config.env name. */
export const storedSecretNames = (): readonly string[] => [...new Set([...(host.__sparkChatSecrets?.names ?? []), ...(host.__sparkChatSecrets?.unopened ?? [])])];

export function secretProtection(): SecretProtection {
  const t = target(), recorded = host.__sparkChatSecrets ?? fresh(typeof t === "string" ? t : "opened");
  const reason = recorded.state === "opened" ? null : recorded.state;
  return { protection: reason ? "plaintext" : "os", reason, store: typeof t === "string" ? null : t.file,
    names: [...recorded.names], migrated: [...recorded.migrated], recovered: [...recorded.recovered], unopened: [...recorded.unopened],
    unreadable: recorded.unreadable, inert: [...recorded.inert], storeFile: recorded.storeFile };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
/** For Diagnostics and Settings: where the keys are and how they are protected, names and counts only. */
export function protectionNote(state: SecretProtection): string {
  const kept = state.unopened.length ? ` ${plural(state.unopened.length, "saved key")} (${state.unopened.join(", ")})` : "";
  const stay = " They are kept, not lost, and saving Settings keeps them; a key entered now stays plain text in config.env until a start that opens the store moves it.";
  const unopenedKeys = kept || (state.storeFile ? " the saved keys" : "");
  const one = state.names.length ? state.names.length === 1 : null;
  const notes: string[] = [];
  if (state.protection === "os") {
    // What needs the owner first: keys that did not open, then the store kept aside, then how the rest are kept.
    if (kept) notes.push(`${kept.trim()} marked in config.env ${state.unopened.length === 1 ? "is" : "are"} not in the store: enter ${state.unopened.length === 1 ? "it" : "them"} again in Settings.`);
    if (state.unreadable) notes.push("A key store this user cannot decrypt (a profile copied from another computer or user, or a deleted Local State) is kept as config.secrets.unreadable-….json and tried again at every start: its keys come back if its Local State is restored.");
    if (state.names.length || !kept) notes.push(`${plural(state.names.length, "saved key")} encrypted with the operating system's key store in config.secrets.json; config.env holds only markers.`);
    if (state.migrated.length) notes.push(`${state.migrated.length} moved out of config.env at this start.`);
    if (state.recovered.length) notes.push(`${state.recovered.length} recovered from a key store kept aside.`);
    if (state.names.length) notes.push("A program running as this user can still decrypt them.");
  } else {
    notes.push({
      "no-desktop": `Keys stay as plain text in the configuration file: the operating system's key store is available only in the desktop app.${kept ? `${kept} saved encrypted in config.secrets.json open only there.` : ""}`,
      unavailable: unopenedKeys ? `The operating system's key store is unavailable at this start, so${unopenedKeys} in config.secrets.json could not be opened.${stay}` : "Keys stay as plain text in config.env: the operating system's key store is unavailable.",
      "read-failed": `config.secrets.json could not be read at this start (another program, such as a backup or a virus scan, may hold it), so${unopenedKeys || " its saved keys"} could not be opened: restart the app to open them.${stay}`,
      failed: `The operating system's key store failed to save keys (at this start or a later save, or it became unavailable since this start), so a key still in config.env or entered since stays there as plain text until a later start moves it.${one === null ? "" : ` ${plural(state.names.length, "saved key")} already in config.secrets.json ${one ? "stays" : "stay"} encrypted there; saving Settings keeps ${one ? "it there unless you change it" : "the ones you do not change there"}.`}`,
      "custom-config": `Keys stay as plain text in the configuration file SPARK_CHAT_CONFIG_FILE names, outside the profile.${kept ? `${kept} saved encrypted in the profile open only with the profile's own config.env.` : ""}`,
    }[state.reason ?? "no-desktop"]);
  }
  if (state.inert.length) notes.push(`config.env still has commented or "export" lines that look like keys (${state.inert.join(", ")}); the app does not read them, so remove them by hand if they hold a real key.`);
  return notes.join(" ");
}
