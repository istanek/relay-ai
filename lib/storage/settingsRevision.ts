import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { connectionSettings, hasKey } from "../models/connections";
import { harnessSettings } from "./harnessSettings";
import { configPath, isSecretName, MCP_KEYS_FILE, SECRET_STORE_FILE } from "../security/secretStore";
import type { SettingsBase, SettingsStep } from "../types";

export { requireSettingsRevision, SettingsConflict } from "./settingsConcurrency";
import { settingsDigest } from "./settingsConcurrency";
/** The three files the saved settings live in: their bytes, null for one that does not exist, and a note for one that cannot be read. */
function settingsFiles() {
  return [configPath(), join(dirname(configPath()), SECRET_STORE_FILE), join(dirname(configPath()), MCP_KEYS_FILE)].map(path => {
    try { return readFileSync(/* turbopackIgnore: true */ path).toString("base64"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; return { unavailable: (error as NodeJS.ErrnoException).code ?? "unreadable" }; }
  });
}
export function agentSettingsRevision() {
  return settingsDigest({ settings: harnessSettings(), connections: connectionSettings(), files: settingsFiles() });
}
/**
 * A settings file exists and cannot be read at this moment, usually because a backup or a virus scan holds it. That
 * changes the revision, and it is not a change of the settings: a save now is refused by the configuration
 * transaction, which says so and that trying again helps (lib/storage/configTransaction.ts). The editor is told, so
 * that it lets the save reach that refusal instead of reporting an edit made elsewhere and offering to discard the
 * draft (UI check ui-keys-at-rest, 2026-11-12).
 */
export const settingsFilesHeld = (): boolean => settingsFiles().some(file => file !== null && typeof file === "object");
const host = globalThis as typeof globalThis & { __sparkSettingsRevisionKey?: Buffer };
/**
 * Opaque equality token of the saved keys, never a reusable hash of a credential. It counts keys: the placeholder of a
 * connection without one is none (hasKey). Loading a local model saves its connection with that placeholder, and an
 * open settings editor then refused its own Save as "Saved connection keys changed" although no key had
 * (UI check ui-local-model-connection, 2026-11-12); the connection itself reaches the draft by the three-way merge.
 */
export function agentCredentialRevision() {
  const key = host.__sparkSettingsRevisionKey ??= randomBytes(32);
  const keys = Object.entries(process.env).filter(([name, value]) => isSecretName(name) && hasKey(value)).sort(([a], [b]) => a.localeCompare(b));
  return createHmac("sha256", key).update(JSON.stringify(keys)).digest("hex");
}

const settingsBase = (): SettingsBase => ({ revision: agentSettingsRevision(), credentialRevision: agentCredentialRevision() });
/**
 * A save beside the settings editor: an MCP server, a voice key, the model library's token. Each is a section of
 * Settings with its own Save button, and each rewrites the saved configuration, which both revisions cover. The
 * editor's draft was then based on an older state than the saved one, and its own Save was refused as a change of
 * the connection keys made elsewhere; the only way on discarded the draft (UI check ui-artifacts, 2026-11-12). The
 * step says what this save did to the two revisions, and the editor moves its base along it when the step starts
 * where its base is (lib/client/settingsDraft.ts advanceSettingsBase). A change by anyone else in between leaves the
 * base where it was, and the editor refuses as before.
 */
export async function settingsStep<T>(save: () => T | Promise<T>): Promise<{ value: T; settingsStep: SettingsStep }> {
  const before = settingsBase(), value = await save();
  return { value, settingsStep: { before, after: settingsBase() } };
}
