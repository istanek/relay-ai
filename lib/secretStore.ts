import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { log } from "./log";

/**
 * Keys at rest. The keys the app saves (connection keys LLM_<ID>_KEY, Jev, search, Hugging Face, and the MCP servers'
 * configuration with their tokens and env) are encrypted with the operating system's key store: Electron's safeStorage,
 * which is DPAPI on Windows and the Keychain on macOS, through the bridge electron/main.js installs for the Google vault
 * too. config.secrets.json beside config.env holds only ciphertext; config.env keeps no key, only the blank a removal
 * writes. Decrypted keys live in this process's memory, in process.env where every reader has always found them; a
 * model's commands never get them (lib/commandEnvironment.ts).
 *
 * What it protects against: a copy of the profile or of a backup, and reading the file as text, such as a model's
 * command that prints config.env. What it does not: DPAPI is per user, not per app, so any process running as the same
 * user can ask the OS to decrypt the store. It is not a sandbox; lib/commandSafety.ts asks the owner when a model's
 * command reaches for the key files or DPAPI. The price, approved by the owner on 2026-10-01: keys do not survive
 * copying the profile to another computer, and 1.0.6 and older cannot read them.
 *
 * Without the bridge (next dev, tests, a standalone server) or when the OS store fails, keys stay plain text in
 * config.env as before and Diagnostics says so; no key is dropped. .env.local and a SPARK_CHAT_CONFIG_FILE other than
 * the profile's own config.env stay plain inputs: never migrated, never rewritten here.
 */
export const SECRET_STORE_FILE = "config.secrets.json";
const FORMAT = "spark-chat-secrets";

/** electron/main.js's bridge over safeStorage, in the main process only; the renderer never sees it. */
export type SecureStorage = { isAvailable(): boolean; encrypt(value: string): string; decrypt(value: string): string };
/** no-desktop: not the desktop app; unavailable: the OS store says no; failed: encrypting failed; custom-config: SPARK_CHAT_CONFIG_FILE is not the profile's. */
export type PlaintextReason = "no-desktop" | "unavailable" | "failed" | "custom-config";
export type SecretProtection = {
  protection: "os" | "plaintext"; reason: PlaintextReason | null; store: string | null;
  /** Names in the store and the ones moved there at this start: names only, never values. */
  names: string[]; migrated: string[];
  /** A store exists that this user on this computer cannot decrypt, such as a copied profile. */
  unreadable: boolean;
};
type Recorded = { names: string[]; migrated: string[]; unreadable: boolean; failed: boolean };
// Shared through globalThis: instrumentation.ts and the routes are separate bundles with their own module copies.
type Host = typeof globalThis & {
  __sparkChatSecureStorage?: SecureStorage; __sparkChatProfileConfigFile?: string; __sparkChatLaunchEnvironment?: Readonly<NodeJS.ProcessEnv>;
  __sparkChatSecrets?: Recorded; __sparkChatSecretsWarned?: boolean; __sparkChatSecretsLoaded?: boolean;
};
const host = globalThis as Host;

/** A key's name. SPARK_MCP_SERVERS is the MCP servers' whole configuration, which carries their tokens and env. */
const SECRET_NAME = /^(?:(?!SPARK_)[A-Z][A-Z0-9_]*_(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?)|SPARK_MCP_SERVERS)$/;
export const isSecretName = (name: string) => SECRET_NAME.test(name);

/** Where saveConfigValues writes: the profile's config.env in the desktop app, .env.local beside a development server. */
export const configPath = () => process.env.SPARK_CHAT_CONFIG_FILE || join(/* turbopackIgnore: true */ process.cwd(), ".env.local");

/** A unique temporary file renamed over the target, so a reader never sees half a file. */
export function replaceFile(path: string, content: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.config-${randomUUID()}.tmp`);
  try { writeFileSync(/* turbopackIgnore: true */ temp, content, { flag: "wx", mode: 0o600 }); renameSync(temp, path); }
  finally { try { unlinkSync(temp); } catch { /* Already renamed. */ } }
}

type Target = { storage: SecureStorage; config: string; file: string };
const samePath = (a: string, b: string) => { const x = resolve(a), y = resolve(b); return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y; };
function target(): Target | PlaintextReason {
  const storage = host.__sparkChatSecureStorage, profile = host.__sparkChatProfileConfigFile, config = configPath();
  if (!storage || !profile) return "no-desktop";
  if (!samePath(config, profile)) return "custom-config";
  try { if (storage.isAvailable() !== true) return "unavailable"; } catch { return "unavailable"; }
  return { storage, config, file: join(dirname(config), SECRET_STORE_FILE) };
}

/** The store exists but does not decrypt or parse: another user or computer, or a damaged file. */
class LockedStore extends Error {}
function readStore(t: Target): Record<string, string> | null {
  let text: string;
  try { text = readFileSync(/* turbopackIgnore: true */ t.file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw new Error("The key store could not be read."); }
  try {
    const file = JSON.parse(text) as { format?: unknown; version?: unknown; data?: unknown };
    if (file.format !== FORMAT || file.version !== 1 || typeof file.data !== "string") throw new Error("format");
    const values: unknown = JSON.parse(t.storage.decrypt(file.data));
    if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("content");
    return Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => isSecretName(entry[0]) && typeof entry[1] === "string"));
  } catch { throw new LockedStore("The key store cannot be decrypted by this user on this computer."); }
}

function writeStore(t: Target, values: Record<string, string>) {
  const plain = JSON.stringify(Object.fromEntries(Object.entries(values).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
  let data: string;
  // Read back before any plain copy goes: a key is never left only in a file nobody can decrypt. Fixed messages: an
  // error from the OS store never carries a value into a log or a response.
  try { data = t.storage.encrypt(plain); if (typeof data !== "string" || !data || t.storage.decrypt(data) !== plain) throw new Error("round trip"); }
  catch { throw new Error("The operating system's key store did not save the keys."); }
  replaceFile(t.file, `${JSON.stringify({ format: FORMAT, version: 1, cipher: "electron-safeStorage", data })}\n`);
}

/** A store this user or computer cannot decrypt is kept beside the new one, never overwritten: its keys may still open where they were made. */
function setAside(t: Target) {
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const kept = join(dirname(t.file), `config.secrets.unreadable-${stamp}-${randomUUID().slice(0, 8)}.json`);
  renameSync(t.file, kept);
  log("warn", "secrets.store_set_aside", { kept: basename(kept) });
}

/**
 * config.env as electron/main.js reads it: no comment, the whole left side is the name, the value trimmed, the first
 * line of a name wins. A key's lines leave (the first one's value is the one in use); a blank stays, because it keeps
 * a fallback file from bringing a removed key back. Every other byte stays as it was.
 */
export function scanConfig(bytes: Buffer): { plain: Record<string, string>; blank: string[]; rest: Buffer } {
  const kept: Buffer[] = [], plain: Record<string, string> = {}, blank: string[] = [], seen = new Set<string>();
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(0x0a, start), end = newline === -1 ? bytes.length : newline + 1;
    const segment = bytes.subarray(start, end), line = segment.toString("utf8").replace(/\r?\n$/, "");
    start = end;
    const index = line.indexOf("="), name = index > 0 && !/^\s*#/.test(line) ? line.slice(0, index).trim() : "";
    if (!isSecretName(name)) { kept.push(segment); continue; }
    const value = line.slice(index + 1).trim();
    if (!seen.has(name)) { seen.add(name); if (value) plain[name] = value; else blank.push(name); }
    if (!value) kept.push(segment);
  }
  return { plain, blank, rest: Buffer.concat(kept) };
}

/** A variable the app was launched with outranks a saved key, as it outranked config.env (electron/main.js). */
function load(values: Record<string, string>) {
  const launch: Readonly<Record<string, string | undefined>> = host.__sparkChatLaunchEnvironment ?? {};
  for (const [name, value] of Object.entries(values)) if (launch[name] === undefined) process.env[name] = value;
}

const fresh = (): Recorded => ({ names: [], migrated: [], unreadable: false, failed: false });

/**
 * Once per server start (instrumentation.ts), before anything reads a key: plain keys in the profile's config.env move
 * into the store, then the stored keys go into process.env. electron/main.js has loaded config.env and .env.local by
 * then; a stored key outranks .env.local, as config.env did. Idempotent: a second start finds nothing to move.
 */
export function loadSecrets(): SecretProtection {
  // Next.js calls register() twice in one standalone server (two server.started lines): the first call does the work,
  // and a second must not forget what it moved or overwrite a key saved in between.
  if (host.__sparkChatSecretsLoaded) return secretProtection();
  host.__sparkChatSecretsLoaded = true;
  const recorded = host.__sparkChatSecrets = fresh();
  const t = target();
  if (typeof t === "string") {
    // Said once per start; Diagnostics shows it as well.
    log(t === "unavailable" ? "warn" : "info", "secrets.plaintext", { reason: t });
    return secretProtection();
  }
  let stored: Record<string, string> = {};
  try { stored = readStore(t) ?? {}; }
  catch (error) {
    if (!(error instanceof LockedStore)) { recorded.failed = true; log("warn", "secrets.store_read_failed", { store: basename(t.file) }); return secretProtection(); }
    recorded.unreadable = true;
    log("warn", "secrets.store_unreadable", { store: basename(t.file) });
  }
  let bytes: Buffer | null = null;
  try { bytes = readFileSync(/* turbopackIgnore: true */ t.config); } catch { /* No config.env yet. */ }
  const scan = bytes ? scanConfig(bytes) : { plain: {}, blank: [], rest: Buffer.alloc(0) };
  const moved = Object.keys(scan.plain), removed = scan.blank.filter(name => Object.hasOwn(stored, name));
  const next: Record<string, string> = { ...stored, ...scan.plain };
  for (const name of scan.blank) delete next[name];
  if (moved.length || removed.length) {
    try {
      if (recorded.unreadable && moved.length) { setAside(t); recorded.unreadable = false; }
      writeStore(t, next);
      // The store holds them now, so config.env may lose them; if this rename fails, the next start moves them again.
      if (moved.length) replaceFile(t.config, scan.rest);
      recorded.migrated = moved;
      if (moved.length) log("info", "secrets.migrated", { count: moved.length, names: moved });
    } catch {
      // Nothing is lost: config.env still has its keys, which main.js loaded, and the old store keeps the rest.
      recorded.failed = true;
      log("warn", "secrets.migration_failed", { names: moved });
      load(Object.fromEntries(Object.entries(stored).filter(([name]) => !moved.includes(name) && !scan.blank.includes(name))));
      recorded.names = Object.keys(stored).sort();
      return secretProtection();
    }
  }
  load(next);
  recorded.names = Object.keys(next).sort();
  return secretProtection();
}

/**
 * For saveConfigValues, before config.env changes: the keys among `values` go into the store (a blank removes one).
 * Returns their names, which config.env then leaves out, or null when they stay plain text in config.env.
 */
export function storeSecrets(values: Record<string, string>): Set<string> | null {
  const names = Object.keys(values).filter(isSecretName);
  if (!names.length) return new Set();
  const t = target();
  if (typeof t === "string") return null;
  const recorded = host.__sparkChatSecrets ??= fresh();
  try {
    let current: Record<string, string> = {};
    try { current = readStore(t) ?? {}; }
    catch (error) { if (!(error instanceof LockedStore)) throw error; setAside(t); }
    for (const name of names) if (values[name]) current[name] = values[name]; else delete current[name];
    writeStore(t, current);
    Object.assign(recorded, { names: Object.keys(current).sort(), unreadable: false, failed: false });
    return new Set(names);
  } catch {
    recorded.failed = true;
    if (!host.__sparkChatSecretsWarned) { host.__sparkChatSecretsWarned = true; log("warn", "secrets.plaintext", { reason: "failed" }); }
    return null;
  }
}

/** Names only, for lib/commandEnvironment.ts: a stored key's name stays out of a model's commands like a config.env name. */
export const storedSecretNames = (): readonly string[] => host.__sparkChatSecrets?.names ?? [];

export function secretProtection(): SecretProtection {
  const t = target(), recorded = host.__sparkChatSecrets ?? fresh();
  if (typeof t === "string") return { protection: "plaintext", reason: t, store: null, names: [], migrated: [], unreadable: false };
  return { protection: recorded.failed ? "plaintext" : "os", reason: recorded.failed ? "failed" : null, store: t.file,
    names: [...recorded.names], migrated: [...recorded.migrated], unreadable: recorded.unreadable };
}

/** One sentence for Diagnostics: where the keys are and how they are protected. */
export function protectionNote(state: SecretProtection): string {
  if (state.unreadable) return "Saved keys in config.secrets.json cannot be decrypted by this user on this computer (a profile copied from elsewhere?). Enter them again in Settings; the old file is kept.";
  if (state.protection === "os") return `${state.names.length} saved key${state.names.length === 1 ? "" : "s"} encrypted with the operating system's key store in config.secrets.json; config.env holds none.${state.migrated.length ? ` ${state.migrated.length} moved out of config.env at this start.` : ""} A program running as this user can still decrypt them.`;
  return { "no-desktop": "Keys stay as plain text in the configuration file: the operating system's key store is available only in the desktop app.",
    unavailable: "Keys stay as plain text in config.env: the operating system's key store is unavailable.",
    failed: "Keys stay as plain text in config.env: encrypting them with the operating system's key store failed. They move into the encrypted store at a later start that succeeds.",
    "custom-config": "Keys stay as plain text in the configuration file SPARK_CHAT_CONFIG_FILE names, outside the profile." }[state.reason ?? "no-desktop"];
}
