import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configPath, type SecureStorage } from "../security/secretStore";
import { replaceFile } from "../platform/replaceFile";
import type { ModelReasoning, ModelReference } from "./uiPreferenceTypes";

/** Keep the binding and cursor together, outside chat backups. Restoring a chat must never restore remote access. */
export type TelegramLink = {
  token: string; username: string; id: string; chatId: number; offset: number; since: number;
  readonly agentId: string; conversationId?: string;
  // Only for the active, explicitly routed command. The private pairing and its history stay with agentId.
  routed?: { conversationId: string; agentId: string };
  schedules?: { id: string; owner: string }[];
  preferences?: { agentId: string; choice?: ModelReference; local?: { file: string; name: string }; thinking?: ModelReasoning[] }[];
  commandId?: string; delivered?: number; filesDelivered?: number; fileProblem?: boolean;
};

const host = globalThis as typeof globalThis & { __sparkChatSecureStorage?: SecureStorage; __sparkChatProfileConfigFile?: string };
const file = () => join(dirname(configPath()), "telegram.link");
const desktop = () => Boolean(host.__sparkChatProfileConfigFile && host.__sparkChatProfileConfigFile === configPath());

export function canSaveTelegramLink() {
  try { return desktop() && host.__sparkChatSecureStorage?.isAvailable() === true; } catch { return false; }
}

// A shared v1 bot belongs to Spark after upgrade. Other agents' chats stay in the desktop history.
function fromShared(link: TelegramLink & { format: string; otherChats?: { agentId: string; conversationId: string }[] }) {
  const { otherChats, format, ...saved } = link;
  if (format !== "relay.telegram.v1") throw new Error("Unknown Telegram link format.");
  if (link.agentId && link.agentId !== "spark") {
    saved.conversationId = otherChats?.find(chat => chat.agentId === "spark")?.conversationId;
    delete saved.commandId;
    delete saved.routed;
    delete saved.delivered;
    delete saved.filesDelivered;
    delete saved.fileProblem;
    saved.since = Math.floor(Date.now() / 1000);
  }
  return { ...saved, agentId: "spark", preferences: saved.preferences?.filter(item => item.agentId === "spark") };
}

export const telegramBotId = (token: string) => token.split(":", 1)[0].replace(/^0+/, "");

export function readTelegramLinks(): TelegramLink[] {
  if (!desktop()) return [];
  let sealed: string;
  try { sealed = readFileSync(/* turbopackIgnore: true */ file(), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const data = JSON.parse(host.__sparkChatSecureStorage!.decrypt(sealed));
  const links = data?.format === "relay.telegram.v2" ? data.links : [fromShared(data)];
  const agents = new Set<string>(), bots = new Set<string>();
  if (!Array.isArray(links)) throw new Error("Invalid Telegram links.");
  for (const link of links) {
    if (!Number.isSafeInteger(link?.chatId) || link.chatId <= 0 || !Number.isSafeInteger(link.since) ||
      !Number.isSafeInteger(link.offset) || typeof link.id !== "string" || typeof link.token !== "string" ||
      typeof link.agentId !== "string" || !link.agentId || agents.has(link.agentId) || bots.has(telegramBotId(link.token))) {
      throw new Error("Invalid Telegram link.");
    }
    agents.add(link.agentId);
    bots.add(telegramBotId(link.token));
  }
  return links;
}

export function readTelegramLink(agentId = "spark") {
  return readTelegramLinks().find(link => link.agentId === agentId);
}

// All pollers run in the same process. Keep each read, change and atomic replacement synchronous.
export function saveTelegramLink(link: TelegramLink) {
  const others = readTelegramLinks().filter(item => item.agentId !== link.agentId);
  if (others.some(item => telegramBotId(item.token) === telegramBotId(link.token))) throw new Error("Duplicate Telegram bot.");
  writeLinks([...others, link]);
}

function writeLinks(links: TelegramLink[]) {
  if (!canSaveTelegramLink()) throw new Error("The operating system's key store is unavailable.");
  const secure = host.__sparkChatSecureStorage!;
  const plain = JSON.stringify({ format: "relay.telegram.v2", links }), sealed = secure.encrypt(plain);
  if (!sealed || sealed === plain || secure.decrypt(sealed) !== plain) throw new Error("Could not protect this Telegram link.");
  const target = file(), temp = target + "." + randomUUID();
  try {
    writeFileSync(/* turbopackIgnore: true */ temp, sealed, { mode: 0o600, flag: "wx" });
    replaceFile(temp, target);
  } finally { try { unlinkSync(temp); } catch { /* Already renamed. */ } }
}

export function removeTelegramLink(agentId: string) {
  const links = readTelegramLinks();
  const remaining = links.filter(link => link.agentId !== agentId);
  if (remaining.length === links.length) return;
  if (remaining.length) return writeLinks(remaining);
  try { unlinkSync(file()); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}
