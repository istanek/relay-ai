import { loopbackName } from "../models/serverRole";

/** The user selects one connection and model. Tool arguments cannot name a provider or override this choice. */
export type HybridAgents = { enabled: boolean; endpoint: string; model: string; review: boolean };
type Connection = { id: string; baseUrl: string; extraUrls?: string[] };

export function hybridSettings(value: unknown): HybridAgents {
  const saved = value as Partial<HybridAgents> | null;
  const endpoint = typeof saved?.endpoint === "string" ? saved.endpoint.trim() : "";
  const model = typeof saved?.model === "string" ? saved.model.trim() : "";
  const valid = endpoint && model && model.length <= 512 && !/[\r\n]/.test(endpoint + model);
  return { enabled: !!valid && saved?.enabled === true, endpoint, model, review: saved?.review === true };
}

export function validateHybridSettings(value: unknown, connections: readonly Connection[]): HybridAgents {
  const choice = value as Partial<HybridAgents> | null;
  if (typeof choice?.enabled !== "boolean" || typeof choice.review !== "boolean"
    || typeof choice.endpoint !== "string" || typeof choice.model !== "string") throw new Error("Invalid hybrid agent settings.");
  const settings = hybridSettings(choice);
  if (choice.enabled && !settings.enabled) throw new Error("Choose a connection and model for hybrid agents.");
  if (settings.enabled && !connections.some(item => item.id === settings.endpoint)) {
    throw new Error("The hybrid agent connection was removed. Select another model or disable hybrid agents.");
  }
  return settings;
}

/** All addresses of the owner must be local. A missing destination never selects a default provider. */
export function hybridTarget<T extends Connection>(settings: HybridAgents, owner: Connection, connections: readonly T[]) {
  if (!settings.enabled || settings.endpoint === owner.id) return;
  try {
    if (![owner.baseUrl, ...(owner.extraUrls ?? [])].every(url => loopbackName(new URL(url).hostname))) return;
  } catch { return; }
  const endpoint = connections.find(item => item.id === settings.endpoint);
  if (!endpoint) throw new Error("The configured hybrid connection is unavailable. Check the hybrid agent settings.");
  return { endpoint, model: settings.model };
}

/** A local owner can ask for advice by delegating to its own ID. Work with additional privileges stays on its usual route. */
export function hybridConsultation(task: {
  bot_id?: string; commands?: boolean; delegate?: boolean; outputs?: string[]; image_paths?: string[]; image_attachment_ids?: string[];
}, owner: string) {
  return task.bot_id === owner && !task.commands && !task.delegate && !task.outputs?.length && !task.image_paths?.length
    && !task.image_attachment_ids?.length;
}
