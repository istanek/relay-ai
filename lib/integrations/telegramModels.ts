import type { ChatModelSelection } from "../agent/queuedContinuations";
import { localServerConnection } from "../models/localModelConnection";
import { validModelChoice } from "../models/modelChoice";
import { menuThinking } from "../models/modelContext";
import { listModels } from "../models/modelDiscovery";
import { readConfig, type Endpoint } from "../models/provider";
import { isModelReasoningChoice, type ModelReasoningChoice } from "../models/reasoning";
import { reasoningMenu } from "../models/reasoningMenu";
import type { TelegramLink } from "../storage/telegramLink";
import { MODEL_REASONING_LIMIT, modelReasoningFor, sameModel, type ModelReference } from "../storage/uiPreferenceTypes";
import { uiPreferences } from "../storage/uiPreferences";
import { bots } from "../team/bots";
import { selectedAgentId } from "./telegramAgents";

type MenuPick =
  | { kind: "model"; choice?: ModelReference }
  | { kind: "thinking"; choice: ModelReference; level: ModelReasoningChoice | "" }
  | { kind: "page"; filter: string; page: number };
export type ModelMenu = { text: string; rows: { label: string; pick: MenuPick }[] };

const unavailable = "This selection is no longer available. Open /model to choose again.";
const pageSize = 8;
const saved = (link: TelegramLink) => link.preferences?.find(item => item.agentId === selectedAgentId(link));

function current(link: TelegramLink) {
  const agentId = selectedAgentId(link), agent = bots().find(bot => bot.id === agentId);
  const { endpoints, defaultModel } = readConfig();
  const preferences = saved(link), choice = preferences?.choice;
  const id = choice?.endpoint || agent?.endpoint || endpoints[0]?.id;
  const endpoint = endpoints.find(item => item.id === id);
  const model = choice?.model || agent?.model || defaultModel;
  const active = model && endpoint ? { model, endpoint: endpoint.id } : undefined;
  const thinking = active && modelReasoningFor(preferences?.thinking ?? [], active);
  return { agent, endpoint, active, thinking, choice };
}

// A missing explicit connection must never silently send the chat through another provider.
export function telegramSelection(link: TelegramLink): ChatModelSelection | null | undefined {
  const { agent, active, thinking, choice } = current(link);
  if (!agent || (choice && (!validModelChoice(choice) || !active))) return null;
  if (!active || (!choice && !thinking)) return;
  return { agentId: agent.id, ...active, ...(isModelReasoningChoice(thinking) && { reasoning: thinking }) };
}

export function modelSummary(link: TelegramLink) {
  const { active, endpoint, thinking } = current(link);
  if (!active || !endpoint) return "Choose a model with /model.";
  const level = thinking ?? modelReasoningFor(uiPreferences().modelReasoning, active) ?? endpoint.reasoning ?? "auto";
  return active.model + " · " + endpoint.label + "\nThinking: " + level;
}

async function offered(endpoint: Endpoint) {
  const { models } = await listModels(endpoint);
  // An exact model ID configured in Settings also works on services without a catalog.
  return [...new Set(endpoint.model ? [endpoint.model, ...models] : models)];
}

export async function modelMenu(link: TelegramLink, filter = "", page = 0): Promise<ModelMenu> {
  const { agent, active, choice } = current(link);
  if (!agent) return { text: "Choose an agent with /agent first.", rows: [] };
  const { pinnedModels } = uiPreferences();
  const groups = await Promise.all(readConfig().endpoints.map(async endpoint => {
    const models = await offered(endpoint);
    return models.flatMap(model => {
      const ref = { endpoint: endpoint.id, model };
      if (!validModelChoice(ref) || !(model + " " + endpoint.label).toLowerCase().includes(filter.toLowerCase())) return [];
      const selected = active && sameModel(ref, active), pinned = pinnedModels.some(pin => sameModel(pin, ref));
      const label = (selected ? "✓ " : pinned ? "★ " : "") + endpoint.label + " · " + model;
      return [{ label, pick: { kind: "model" as const, choice: ref }, order: selected ? 0 : pinned ? 1 : 2 }];
    });
  }));
  const items = groups.flat().sort((a, b) => a.order - b.order);
  const pages = Math.max(1, Math.ceil(items.length / pageSize)), index = Math.min(page, pages - 1);
  const rows: ModelMenu["rows"] = items.slice(index * pageSize, (index + 1) * pageSize);
  if (index) rows.push({ label: "‹ Previous", pick: { kind: "page", filter, page: index - 1 } });
  if (index + 1 < pages) rows.push({ label: "Next ›", pick: { kind: "page", filter, page: index + 1 } });
  if (choice) rows.push({ label: "Use agent default", pick: { kind: "model" } });
  const title = "Model for " + agent.name + (pages > 1 ? " (" + (index + 1) + "/" + pages + ")" : "");
  const hint = items.length ? "The selected connection receives this chat’s context on your next message."
    : filter ? "No matches. Use /model to see all models." : "No models found. Check Connections in Relay.";
  return { text: [title, modelSummary(link), hint, pages > 1 ? "Filter with /model followed by a name." : ""].filter(Boolean).join("\n\n"), rows };
}

export async function thinkingMenu(link: TelegramLink): Promise<ModelMenu> {
  const { active, endpoint, agent, thinking } = current(link);
  if (!agent || !active || !endpoint) return { text: "Choose an agent and model first with /agent and /model.", rows: [] };
  const { endpoints, enableThinking } = readConfig();
  const facts = await menuThinking(endpoint, [active.model]);
  const inherited = modelReasoningFor(uiPreferences().modelReasoning, active);
  const connection = { ...endpoint, localServer: localServerConnection(endpoints)?.id === endpoint.id, thinkingOff: !enableThinking, thinking: facts };
  const menu = reasoningMenu(connection, thinking ?? inherited, active.model);
  const title = "Thinking for " + agent.name + "\n" + active.model + " · " + endpoint.label;
  const disabled = menu.disabled || facts?.[active.model]?.template?.thinks === false;
  const rows: ModelMenu["rows"] = disabled ? [] : menu.options.map(({ value, label }) => ({
    label: (value === (thinking ?? "") ? "✓ " : "") + (value ? label : "Use Relay setting (" + (inherited ?? endpoint.reasoning ?? "auto") + ")"),
    pick: { kind: "thinking", choice: active, level: value },
  }));
  return { text: [title, menu.note || (disabled ? "Thinking is unavailable on this model." : "")].filter(Boolean).join("\n\n"), rows };
}

export async function applyModelPick(link: TelegramLink, pick: MenuPick): Promise<string | ModelMenu> {
  if (link.commandId) return "Finish or stop the current task first.";
  const { agent, active } = current(link);
  if (!agent) return unavailable;
  if (pick.kind === "page") return modelMenu(link, pick.filter, pick.page);
  const next = { agentId: agent.id, ...saved(link) };
  if (pick.kind === "model") {
    if (pick.choice) {
      const endpoint = readConfig().endpoints.find(item => item.id === pick.choice?.endpoint);
      if (!endpoint || !(await offered(endpoint)).includes(pick.choice.model)) return unavailable;
    }
    next.choice = pick.choice;
  } else {
    if (!active || !sameModel(active, pick.choice)) return unavailable;
    const menu = await thinkingMenu(link);
    if (!menu.rows.some(row => row.pick.kind === "thinking" && row.pick.level === pick.level)) return unavailable;
    const rest = (next.thinking ?? []).filter(item => !sameModel(item, active));
    next.thinking = pick.level ? [...rest, { ...active, reasoning: pick.level }].slice(-MODEL_REASONING_LIMIT) : rest;
  }
  link.preferences = [...(link.preferences ?? []).filter(item => item.agentId !== agent.id), next];
  return "Telegram · " + agent.name + "\n" + modelSummary(link);
}
