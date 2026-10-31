import { isLocalHost } from "./localHost";
import type { EndpointModels } from "./types";
import type { ModelReference } from "./uiPreferenceTypes";

export type TaskModelAdvice = { reason: string; alternatives: ModelReference[]; smallModel: boolean };
export type TaskModelAdviceInput = {
  message: string;
  choice: ModelReference | null;
  endpoints: EndpointModels[] | null;
  pinnedModels?: ModelReference[];
};

// Hosting is not a quality score. Only known hosted services are labelled cloud;
// custom public URLs can still be someone's own model server.
const CLOUD_HOSTS = new Set(["ollama.com", "api.openai.com", "api.anthropic.com", "api.x.ai", "openrouter.ai"]);
const NON_CHAT_MODEL = /(?:^|[\/_.:-])(?:embed(?:ding)?s?|rerank(?:er)?|whisper|tts|dall-e|gpt-image|imagen|stable-diffusion|flux)(?:$|[\/_.:-])/i;
const key = (choice: ModelReference) => JSON.stringify([choice.endpoint, choice.model]);
function address(baseUrl: string): URL | null {
  try { const url = new URL(baseUrl); return ["http:", "https:"].includes(url.protocol) ? url : null; }
  catch { return null; }
}

/** A lightweight draft hint, not a decision about the task, model capability or permission to send it. */
function looksMultiStep(message: string): boolean {
  const text = message.trim();
  if (text.length >= 1000) return true;
  const steps = text.split(/\r?\n/).filter(line => /^\s*(?:[-*+•]|\d+[.)])\s+\S.{15,}$/.test(line));
  if (steps.length >= 3) return true;
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /\b(?:multi[- ]?agent|sub[- ]?agents?|subagent[uiy]|vice agentu)\b/.test(normalized)
    || /\b(?:coordinat\w*|delegat\w*|koordin\w*|deleg\w*)\b.{0,100}\b(?:agents?|bots?|workers?|specialists?|agenty|agentu|boty|botu|specialisty|specialistu)\b/.test(normalized);
}

/** Model names are only a hint. Count total MoE size, not its A3B active-parameter suffix. */
function smallNamedModel(model: string): boolean {
  const sizes = [...model.matchAll(/(?:^|[-_:\s/.])(?:(\d+)x)?(\d+(?:\.\d+)?)b(?=$|[-_:\s/.])/gi)]
    .map(match => Number(match[1] || 1) * Number(match[2]));
  return sizes.length > 0 && Math.max(...sizes) > 0 && Math.max(...sizes) <= 8;
}

/** Suggest only already listed choices. This neither probes providers nor changes a bot or its selected model. */
export function assessTaskModel({ message, choice, endpoints, pinnedModels = [] }: TaskModelAdviceInput): TaskModelAdvice | null {
  if (!choice || !endpoints || !looksMultiStep(message)) return null;
  const selected = endpoints.find(endpoint => endpoint.id === choice.endpoint);
  const selectedUrl = selected && address(selected.baseUrl);
  if (!selectedUrl || !isLocalHost(selectedUrl.hostname)) return null;

  const available = new Map<string, ModelReference>();
  for (const endpoint of endpoints) {
    const url = address(endpoint.baseUrl);
    if (endpoint.error || !url || url.protocol !== "https:" || url.port || url.username || url.password || !CLOUD_HOSTS.has(url.hostname)) continue;
    for (const model of endpoint.models) {
      const alternative = { endpoint: endpoint.id, model };
      if (!model.trim() || NON_CHAT_MODEL.test(model) || key(alternative) === key(choice)) continue;
      available.set(key(alternative), alternative);
    }
  }
  if (!available.size) return null;
  const alternatives: ModelReference[] = [];
  for (const pinned of pinnedModels) {
    const found = available.get(key(pinned));
    if (found) { alternatives.push(found); available.delete(key(pinned)); }
  }
  alternatives.push(...available.values());
  const smallModel = smallNamedModel(choice.model);
  return {
    reason: smallModel
      ? "This looks like a longer or multi-step task, and the selected local model appears to be small. You can keep it or choose an available cloud model."
      : "This looks like a longer or multi-step task. You can keep the selected local model or choose an available cloud model.",
    alternatives,
    smallModel,
  };
}
