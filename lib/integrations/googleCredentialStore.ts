import { getSetting, setSetting } from "../storage/db";

/** This bridge exists only in Electron's main process, never in the renderer. */
export type GoogleSecureStorage = {
  isAvailable(): boolean;
  encrypt(value: string): string;
  decrypt(value: string): string;
};

const host = globalThis as unknown as { __sparkChatGoogleSecureStorage?: GoogleSecureStorage };
const prefix = "google_workspace.v1.credential.";

export function googleSecureStorageAvailable(): boolean {
  try { return host.__sparkChatGoogleSecureStorage?.isAvailable() === true; } catch { return false; }
}

function storage(): GoogleSecureStorage {
  if (!googleSecureStorageAvailable()) throw new Error("Open the desktop app with OS secure storage available to connect Google Workspace.");
  return host.__sparkChatGoogleSecureStorage!;
}

export function hasGoogleCredential(key: string): boolean {
  return Boolean(getSetting(prefix + key));
}

export function readGoogleCredential<T>(key: string): T | null {
  const encrypted = getSetting(prefix + key);
  if (!encrypted) return null;
  const secure = storage();
  try { return JSON.parse(secure.decrypt(encrypted)) as T; }
  catch { throw new Error("Google credentials could not be unlocked. Reconnect the account in the desktop app."); }
}

export function writeGoogleCredential(key: string, value: unknown): void {
  const secure = storage();
  let encrypted: string;
  try { encrypted = secure.encrypt(JSON.stringify(value)); }
  catch { throw new Error("Google credentials could not be saved in OS secure storage."); }
  if (!encrypted) throw new Error("Google credentials could not be saved in OS secure storage.");
  setSetting(prefix + key, encrypted);
}

export function deleteGoogleCredential(key: string): void {
  // Local disconnect remains possible even when the keychain is unavailable.
  setSetting(prefix + key, "");
}
