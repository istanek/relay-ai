import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";
import { FIXER_BOT, validateComputerAccess } from "../team/fixerBot";
import { FIXER_AVATAR_IMAGE } from "./portableAvatar";
import { normalizePortableConnectionImport } from "./portableConnectionImport";
import type { BotProfile, ComputerAccess } from "../team/botTypes";
import type { Endpoint } from "../models/provider";
import { replaceFile } from "../platform/replaceFile";
import { validatePortableConnection, parsePortableEnvelope, encryptPortableConnection, decryptPortableConnection,
  type PortableConnection, type PortableConnectionEnvelope } from "./portableConnection";

type Session = { profile: string; connection: PortableConnection; key: string; access: ComputerAccess; requiresKey: boolean;
  vault?: PortableConnectionEnvelope; unlocked: boolean };
const shared = globalThis as typeof globalThis & {
  __sparkPortableSession?: Session;
  __sparkPortableSecretValues?: Set<string>;
  __sparkLockPortableSession?: () => void;
};
export const isPortableFixer = () => process.env.SPARK_PORTABLE_FIXER === "1";

function profilePath(): string {
  if (!isPortableFixer()) throw new Error("Portable Fixer is not active.");
  const profile = process.env.SPARK_CHAT_PROFILE;
  if (!profile || !isAbsolute(profile)) throw new Error("Start Portable Fixer with its portable launcher.");
  return profile;
}

function session(): Session {
  const profile = profilePath();
  if (shared.__sparkPortableSession?.profile === profile) return shared.__sparkPortableSession;
  let connection: PortableConnection = { baseUrl: "", model: "", type: "openai" };
  let vault: PortableConnectionEnvelope | undefined;
  let requiresKey = false;
  try {
    const saved = JSON.parse(readFileSync(join(profile, "portable.json"), "utf8"));
    if (saved.version !== 1) throw new Error("Unsupported portable settings version.");
    connection = validatePortableConnection(saved.connection);
    if (saved.requiresKey !== undefined && typeof saved.requiresKey !== "boolean") throw new Error("Invalid key requirement.");
    requiresKey = saved.requiresKey === true;
    if (saved.vault !== undefined) vault = parsePortableEnvelope(saved.vault);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Portable connection settings could not be read. Restore or rename profile/portable.json before restarting.");
  }
  // These grants belong to this launch on this computer, never to the USB drive.
  return shared.__sparkPortableSession = { profile, connection, vault, requiresKey, unlocked: false, key: "", access: { commands: "disabled", readFolders: [] } };
}

/** No API credentials or machine-specific grants are returned from disk. */
export function portableStatus() {
  const current = session();
  return { bot: portableBot(), connection: { ...current.connection, hasKey: Boolean(current.key) },
    vault: { stored: Boolean(current.vault), locked: Boolean(current.vault && !current.unlocked) },
    ...(current.requiresKey && !current.key ? { requiresKey: true } : {}),
    configured: Boolean(current.connection.baseUrl && current.connection.model && (!current.vault || current.unlocked) && (!current.requiresKey || current.key)) };
}
export function portableBot(): BotProfile {
  const current = session();
  return { ...structuredClone(FIXER_BOT), endpoint: "portable", model: current.connection.model,
    avatarImage: FIXER_AVATAR_IMAGE,
    instructions: `${FIXER_BOT.instructions}\nYou are running in Portable Fixer. The user's connection and model are set in Connection & access. Repair commands and read-only folders are enabled there for this launch only. History is stored in this portable folder.`,
    computerAccess: structuredClone(current.access) };
}
export function portableEndpoint(): Endpoint {
  const current = session();
  if (current.vault && !current.unlocked) throw new Error("Unlock your saved connection in Connection & access first.");
  if (current.requiresKey && !current.key) throw new Error("This connection needs its API key. Import Fixer connection.json or enter the key in Connection & access before testing or chatting.");
  if (!current.connection.baseUrl || !current.connection.model) throw new Error("Set the server URL and model in Connection & access first.");
  return { id: "portable", label: current.connection.label || "Portable connection", ...current.connection, apiKey: current.key || "not-needed" };
}
function settingsCandidate(current: Session, input: unknown): Session {
  if (!input || typeof input !== "object") throw new Error("Expected portable settings.");
  const value = input as Record<string, unknown>;
  const connection = validatePortableConnection(value.connection);
  const access = validateComputerAccess({ commands: value.commands, readFolders: value.readFolders });
  const raw = value.connection as Record<string, unknown>;
  if (raw.apiKey !== undefined && (typeof raw.apiKey !== "string" || raw.apiKey.length > 8192 || /[\u0000-\u001f\u007f]/.test(raw.apiKey))) throw new Error("Enter a valid API key.");
  // A changed destination must not receive the previous service's credential.
  const sameDestination = connection.baseUrl === current.connection.baseUrl && connection.type === current.connection.type;
  const key = typeof raw.apiKey === "string" ? raw.apiKey.trim() : sameDestination ? current.key : "";
  // A modified connection cannot later unlock an old key for a different destination/model.
  const keepVault = sameDestination && connection.model === current.connection.model && raw.apiKey === undefined;
  return { ...current, connection, key, access, requiresKey: sameDestination && raw.apiKey === undefined ? current.requiresKey : false, vault: keepVault ? current.vault : undefined,
    unlocked: keepVault ? current.unlocked : false };
}
function commitSettings(next: Session) {
  mkdirSync(next.profile, { recursive: true });
  const file = join(next.profile, "portable.json"), temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ version: 1, connection: next.connection,
      ...(next.requiresKey ? { requiresKey: true } : {}),
      ...(next.vault ? { vault: next.vault } : {}) }, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
    replaceFile(temporary, file);
  }
  finally { try { unlinkSync(temporary); } catch { /* Renamed successfully, or cleanup will be retried by the user. */ } }
  // Retain old values for log/export redaction for the lifetime of this process.
  if (next.key) (shared.__sparkPortableSecretValues ??= new Set()).add(next.key);
  shared.__sparkPortableSession = next;
  return portableStatus();
}
export function savePortableSettings(input: unknown) {
  if ((input as Record<string, unknown> | null)?.rememberKey) throw new Error("Use the encrypted settings operation to save a key.");
  return commitSettings(settingsCandidate(session(), input));
}

/** Forget only this launch's unlocked credential and permissions. Replacing the
 * session also invalidates any crypto operation still holding the old session.
 * Keep the encrypted file untouched so it can be unlocked with the same password. */
export function lockPortableSession() {
  const current = shared.__sparkPortableSession;
  if (!current) return;
  shared.__sparkPortableSession = { ...current, key: "", unlocked: false,
    access: { commands: "disabled", readFolders: [] } };
}
// The native window can lock immediately on close, before asynchronous shutdown.
shared.__sparkLockPortableSession = lockPortableSession;

/** Async crypto prepares a replacement; no live state changes until the caller rechecks active runs. */
export async function updatePortableVault(input: unknown, beforeCommit: () => void = () => {}) {
  const current = session();
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected portable settings.");
  const value = input as Record<string, unknown>;
  if (value.action === "lock") {
    if (Object.keys(value).length !== 1) throw new Error("Locking uses the current saved connection.");
    beforeCommit();
    lockPortableSession();
    return portableStatus();
  }
  let next: Session;
  if (value.action === "import" || value.action === "unlock") {
    const vault = parsePortableEnvelope(value.action === "import" ? normalizePortableConnectionImport(value.envelope) : current.vault);
    const secret = await decryptPortableConnection(vault, value.password);
    // Restore authenticated metadata as well as the key. Plain profile edits must not redirect it.
    next = { ...current, connection: validatePortableConnection(secret), key: secret.apiKey, vault, requiresKey: false, unlocked: true };
  } else if (value.action === "forget") {
    next = { ...current, requiresKey: Boolean(current.key || current.requiresKey || current.vault && !current.unlocked), key: "", vault: undefined, unlocked: false };
  } else if (value.action === undefined || value.action === "save") {
    next = settingsCandidate(current, value);
    if (value.rememberKey !== undefined && typeof value.rememberKey !== "boolean") throw new Error("Choose whether to save the key.");
    if (value.rememberKey) {
      if (!next.key) throw new Error("Enter or unlock an API key before saving it encrypted.");
      next.vault = await encryptPortableConnection({ ...next.connection, apiKey: next.key }, value.vaultPassword);
      next.unlocked = true;
    }
  } else throw new Error("Unknown portable settings operation.");
  beforeCommit();
  if (session() !== current) throw new Error("Settings changed while unlocking. Try again.");
  return commitSettings(next);
}

/** Restart semantics, also used by isolated tests; never writes a key to disk. */
export function clearPortableSession() {
  (globalThis as { __sparkScreenStop?: () => void }).__sparkScreenStop?.();
  delete shared.__sparkPortableSession;
}
