import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configPath, type SecureStorage } from "../security/secretStore";
import { replaceFile } from "../platform/replaceFile";
import type { ModelReasoning, ModelReference } from "./uiPreferenceTypes";

/** Keep the binding and cursor together, outside chat backups. Restoring a chat must never restore remote access. */
export type TelegramLink = {
  token: string; username: string; id: string; chatId: number; offset: number; since: number;
  agentId?: string; conversationId?: string; otherChats?: { agentId: string; conversationId: string }[];
  preferences?: { agentId: string; choice?: ModelReference; thinking?: ModelReasoning[] }[];
  commandId?: string; delivered?: number;
};

const host = globalThis as typeof globalThis & { __sparkChatSecureStorage?: SecureStorage; __sparkChatProfileConfigFile?: string };
const file = () => join(dirname(configPath()), "telegram.link");
const desktop = () => Boolean(host.__sparkChatProfileConfigFile && host.__sparkChatProfileConfigFile === configPath());

export function canSaveTelegramLink() {
  try { return desktop() && host.__sparkChatSecureStorage?.isAvailable() === true; } catch { return false; }
}

export function readTelegramLink(): TelegramLink | null {
  if (!desktop()) return null;
  let sealed: string;
  try { sealed = readFileSync(/* turbopackIgnore: true */ file(), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  const link = JSON.parse(host.__sparkChatSecureStorage!.decrypt(sealed));
  if (link?.format !== "relay.telegram.v1" || !Number.isSafeInteger(link.chatId) || link.chatId <= 0 ||
    !Number.isSafeInteger(link.offset) || typeof link.id !== "string" || typeof link.token !== "string") throw new Error("Invalid Telegram link.");
  return link as TelegramLink;
}

export function saveTelegramLink(link: TelegramLink) {
  if (!canSaveTelegramLink()) throw new Error("The operating system's key store is unavailable.");
  const secure = host.__sparkChatSecureStorage!;
  const plain = JSON.stringify({ ...link, format: "relay.telegram.v1" }), sealed = secure.encrypt(plain);
  if (!sealed || sealed === plain || secure.decrypt(sealed) !== plain) throw new Error("Could not protect this Telegram link.");
  const target = file(), temp = target + "." + randomUUID();
  try {
    writeFileSync(/* turbopackIgnore: true */ temp, sealed, { mode: 0o600, flag: "wx" });
    replaceFile(temp, target);
  } finally { try { unlinkSync(temp); } catch { /* Already renamed. */ } }
}

export function removeTelegramLink() {
  if (!desktop()) return;
  try { unlinkSync(file()); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}
