import type { BotIdentity, ComputerAccess } from "@/lib/team/botTypes";

export type PortableConfig = {
  bot: BotIdentity & { description: string; instructions: string; computerAccess: ComputerAccess };
  connection: { label?: string; baseUrl: string; model: string; type: "openai" | "ollama" | "anthropic"; hasKey: boolean };
  configured: boolean;
  requiresKey?: boolean;
  vault: { stored: boolean; locked: boolean };
};

export async function portableJson<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : `Request failed (${response.status}).`);
  if (!data) throw new Error("The app returned an empty response.");
  return data as T;
}
