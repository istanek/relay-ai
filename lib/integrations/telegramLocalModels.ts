import { ensureLocalModelConnection, llamaBaseUrl } from "../models/localModelConnection";
import { changeLocalModel, listLocalModels, loadingWaitsForAgents, loadLocalModel } from "../models/localModels";
import { loadVllm, vllmOfflineModels } from "../models/vllmRuntime";
import { usesVllm, vllmBaseUrl } from "../models/vllmSettings";
import { readConfig, type Endpoint } from "../models/provider";
import type { TelegramLink } from "../storage/telegramLink";

export type LocalPick = { file: string; name: string };

export function managedEndpoint(endpoint: Endpoint) {
  const base = endpoint.baseUrl.replace("://localhost:", "://127.0.0.1:").replace(/\/+$/, "");
  return endpoint.type === "openai" && !endpoint.extraUrls?.length && base === (usesVllm() ? vllmBaseUrl() : llamaBaseUrl());
}

// Only the server sees file identifiers. The Telegram callback is an opaque key into a short-lived menu.
export function installedModels() {
  const models = usesVllm() ? vllmOfflineModels() : listLocalModels().filter(model => !model.decision);
  return models.map(model => ({
    file: "source" in model ? model.source : model.file, name: model.name, loaded: model.loaded,
  }));
}

export const installedModel = (pick: LocalPick) => installedModels().find(model => model.file === pick.file && model.name === pick.name);

export function localPreference(link: TelegramLink) {
  return link.preferences?.find(item => item.agentId === link.agentId && item.local);
}

export const loadingNotice = "Loading model, please wait…";
const unavailable = "This local model is unavailable. Check Local models in Relay or choose another with /model.";

// Follow the desktop loader's admission rules. Never treat a remote model name as a path or fall back to a cloud model.
export async function prepareLocalModel(link: TelegramLink, notify: () => void, signal: AbortSignal) {
  const preference = localPreference(link);
  if (!preference?.local) return;
  try {
    const item = installedModel(preference.local);
    if (!item) return unavailable;
    const { endpoints } = readConfig();
    const previous = preference.choice;
    const configured = endpoints.find(endpoint => previous ? endpoint.id === previous.endpoint : managedEndpoint(endpoint));
    if (previous && (!configured || !managedEndpoint(configured))) return unavailable;
    if (!item.loaded) {
      if (loadingWaitsForAgents()) return "Another task is using the local server. Send your message again when it finishes.";
      signal.throwIfAborted();
      notify();
      const server = usesVllm() ? await loadVllm(item.file)
        : await changeLocalModel(() => loadLocalModel(item.file), loadingWaitsForAgents());
      if (!server.running || server.error || !server.model) return unavailable;
      signal.throwIfAborted();
      preference.local = { file: item.file, name: server.model };
    }
    const endpoint = configured
      ? readConfig().endpoints.find(current => current.id === configured.id)
      : ensureLocalModelConnection(usesVllm() ? vllmBaseUrl() : llamaBaseUrl(), usesVllm() ? "vllm" : "llama");
    if (!endpoint || !managedEndpoint(endpoint) || !installedModel(preference.local)?.loaded) return unavailable;
    preference.choice = { endpoint: endpoint.id, model: preference.local.name };
  } catch { return unavailable; }
}
