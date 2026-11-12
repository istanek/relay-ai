import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { db, dbPath, getSetting, setSetting } from "./db";
import { taskTransaction } from "./taskSchema";
import { log } from "../platform/log";
import { configPath, isSecretName, MCP_KEYS_FILE, replaceFile, SECRET_STORE_FILE, secretProtection, type SecureStorage } from "../security/secretStore";

const COMMIT = "settings.config.commit", JOURNAL = "config.transaction.json";
const host = globalThis as typeof globalThis & { __sparkChatSecureStorage?: SecureStorage; __sparkChatSecrets?: unknown;
  __sparkChatSecretsLoaded?: boolean; __sparkChatConfigFiles?: readonly string[]; __sparkChatLaunchEnvironment?: Readonly<NodeJS.ProcessEnv> };
type Before = { files: (string | null | false)[]; names: string[] };
type Journal = { version: 1; token: string; database: string; sealed: boolean; data: string };
const paths = () => [configPath(), join(dirname(configPath()), SECRET_STORE_FILE), join(dirname(configPath()), MCP_KEYS_FILE)];
const journalPath = () => join(dirname(configPath()), JOURNAL);
const database = () => dbPath() === ":memory:" ? ":memory:" : resolve(dbPath());
function bytes(path: string): string | null {
  try { return readFileSync(/* turbopackIgnore: true */ path).toString("base64"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
function remove(path: string) { try { unlinkSync(/* turbopackIgnore: true */ path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } }
function restore(before: Before) {
  if (before.files.length !== 3 || before.files.some(value => value !== null && value !== false && typeof value !== "string") || !before.names.every(name => /^[A-Z][A-Z0-9_]*$/.test(name))) throw new Error("Invalid settings recovery journal.");
  paths().forEach((path, i) => { const value = before.files[i]; if (value === false) return; if (value === null) remove(path); else replaceFile(path, Buffer.from(value, "base64")); });
}
/** Rebuild only changed names from startup inputs. Secret markers are opened by loadSecrets afterwards. */
function reloadEnvironment(names: string[]) {
  const values = new Map<string, string>();
  for (const file of new Set([configPath(), ...(host.__sparkChatConfigFiles ?? [])])) {
    const content = bytes(file); if (content === null) continue;
    for (const line of Buffer.from(content, "base64").toString("utf8").split(/\r?\n/)) {
      const pair = /^\s*([A-Z][A-Z0-9_]*)\s*=(.*)$/.exec(line);
      if (pair && !values.has(pair[1])) values.set(pair[1], pair[2].trim());
    }
  }
  for (const name of names) {
    const value = host.__sparkChatLaunchEnvironment?.[name] ?? values.get(name);
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  delete host.__sparkChatSecrets; delete host.__sparkChatSecretsLoaded;
}

/** Must run before keys, scheduler or other state consumers. Failure deliberately blocks mixed-state startup. */
function recoverLocked(): void {
  const raw = bytes(journalPath()); if (raw === null) return;
  try {
    const journal = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as Journal;
    if (journal.version !== 1 || journal.database !== database() || typeof journal.token !== "string") throw new Error();
    if (getSetting(COMMIT) !== journal.token) {
      const plain = journal.sealed ? host.__sparkChatSecureStorage?.decrypt(journal.data) : journal.data;
      if (typeof plain !== "string") throw new Error();
      const before = JSON.parse(plain) as Before;
      restore(before); reloadEnvironment(before.names);
    }
    remove(journalPath());
  } catch { throw new Error("An interrupted settings save could not be recovered. Restore access to this profile's configuration and key store before starting the app."); }
}

export function recoverConfigTransaction(): void {
  if (bytes(journalPath()) !== null) taskTransaction(db(), recoverLocked);
}

/** A durable before-image plus SQLite commit marker makes file/key/harness changes one recoverable save. */
export function configTransaction<T>(names: string[], work: () => T): T {
  const handle = db();
  // Own the actual commit, never a savepoint inside another caller's unfinished transaction.
  handle.exec("BEGIN IMMEDIATE");
  let before: Before | undefined, environment: Map<string, string | undefined> | undefined, secretState: unknown;
  let journalWritten = false, result: T;
  try {
    recoverLocked();
    if (names.length) {
      const protection = secretProtection();
      const touchesStore = names.some(isSecretName) && protection.store && (protection.reason === null || protection.reason === "failed");
      before = { files: paths().map((path, index) => {
        if (index && !touchesStore) return false;
        try { return bytes(path); } catch {
          if (index) { log("warn", "secrets.store_read_failed", { store: index === 1 ? SECRET_STORE_FILE : MCP_KEYS_FILE, at: "save" }); throw new Error("Nothing was saved: the encrypted key store (config.secrets.json) could not be read, perhaps because another program such as a backup or a virus scan holds it. Try again in a moment."); }
          throw new Error("Nothing was saved: the configuration file could not be read. Restore access and try again.");
        }
      }), names };
      environment = new Map(names.map(name => [name, process.env[name]]));
      secretState = host.__sparkChatSecrets === undefined ? undefined : structuredClone(host.__sparkChatSecrets);
      const plain = JSON.stringify(before), storage = host.__sparkChatSecureStorage;
      // Store backups are already ciphertext. Encrypt the whole journal only when config.env itself contains an old plaintext key.
      const config = typeof before.files[0] === "string" ? Buffer.from(before.files[0], "base64").toString("utf8") : "";
      const hasPlainKeys = config.split(/\r?\n/).some(line => { const pair = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=(.*)$/.exec(line); return pair && isSecretName(pair[1]) && pair[2] && pair[2] !== "not-needed" && !pair[2].startsWith("saved-encrypted:"); });
      let sealed = false, data = plain;
      try { if (hasPlainKeys && storage?.isAvailable()) { const encrypted = storage.encrypt(plain); if (storage.decrypt(encrypted) === plain) { data = encrypted; sealed = true; } } } catch { /* Same protected-file fallback as the already-plaintext input; never decrypt stored keys into this journal. */ }
      const token = randomUUID();
      const journal: Journal = { version: 1, token, database: database(), sealed, data };
      // Same 0600 permissions as config files; desktop journals use OS encryption, standalone uses its documented plaintext fallback.
      replaceFile(journalPath(), JSON.stringify(journal)); journalWritten = true;
      result = work(); setSetting(COMMIT, token);
    } else result = work();
    handle.exec("COMMIT");
  } catch (error) {
    if (journalWritten && before && environment) {
      try {
        restore(before);
        for (const [name, value] of environment) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
        host.__sparkChatSecrets = secretState;
        remove(journalPath());
      } catch { handle.exec("ROLLBACK"); throw new Error("Settings were not committed and recovery is pending. Restart after restoring access to the profile files."); }
    }
    handle.exec("ROLLBACK");
    throw error;
  }
  // A leftover committed journal is harmless: startup verifies the DB token before removing it.
  if (journalWritten) try { recoverConfigTransaction(); } catch { /* Recover on next startup/save. */ }
  return result;
}
