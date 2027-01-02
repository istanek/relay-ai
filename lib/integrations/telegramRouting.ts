import { needsRoutingConfirmation, ROUTING_WAIT_MS } from "../client/routingConfirmation";
import { readConfig, resolveEndpoint } from "../models/provider";
import { registerRoutingUsageTarget, withRoutingUsageBatch } from "../review/jevRoutingUsage";
import { createTelegramChat, telegramSource } from "../storage/integrationState";
import type { TelegramLink } from "../storage/telegramLink";
import { bindBotRoutingTransfer, routingRoster } from "../team/botRouting";
import { getBot } from "../team/bots";
import { codingRoute } from "../team/codingRouteContext";
import { assertCodingConversation, automaticCodingConfig, bindCodingRoute } from "../team/codingRouting";
import { codingFollowUpAction } from "../team/codingRequest";
import { automaticTaskRoute } from "../team/taskRouting";
import { telegramSelection } from "./telegramModels";

type Model = { model: string; endpoint: string };
type Agent = Model & { id: string; name: string; connection: string };
type Proposal = { target: Agent; coordinator?: Agent };
export type TelegramDraft = {
  text: string; updateId: number; sender: Agent; source?: ReturnType<typeof telegramSource>;
  proposal?: Proposal; bound?: boolean; jevUsageBatch?: string;
};

// The coordinator uses the paired override only in its own chat. An unconfigured worker
// inherits its coordinator's model, just as prepareCodingConfig does during chat admission.
function identity(id: string, selection?: Model, fallback?: Model): Agent {
  const agent = getBot(id);
  const endpoint = selection?.endpoint || agent.endpoint || fallback?.endpoint;
  const model = selection?.model || agent.model || fallback?.model || readConfig().defaultModel;
  let connection;
  try { connection = resolveEndpoint(endpoint); } catch { /* Leave the other choice available. */ }
  return { id, name: agent.name, model, endpoint: connection?.id ?? endpoint ?? "", connection: connection?.label ?? "" };
}

export async function planTelegramMessage(link: TelegramLink, text: string, updateId: number, signal: AbortSignal) {
  const selection = telegramSelection(link);
  if (selection === null) return "This model or connection is unavailable. Use /model to choose another.";
  const source = telegramSource(link);
  const draft: TelegramDraft = { text, updateId, sender: identity(link.agentId, selection), source };
  // The desktop asks once per coding chat. Questions about the work still go to the coordinator.
  if (source && codingRoute(source.id)) return { ...draft, bound: true };
  const input = { botId: link.agentId, conversationId: source?.id, message: text, hasImages: false,
    endpoint: selection?.endpoint, model: selection?.model };
  if (!routingRoster(input).permitted.length) return draft;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(ROUTING_WAIT_MS)]);
  const result = await withRoutingUsageBatch(input, () => automaticTaskRoute(input, deadline));
  signal.throwIfAborted();
  draft.jevUsageBatch = result.jevUsageBatch;
  const targetId = result.coding?.workerBotId ?? result.suggestion?.bot.id;
  const leadId = result.coding?.orchestratorBotId;
  if (targetId && needsRoutingConfirmation(link.agentId, targetId, leadId)) {
    const coordinator = leadId === link.agentId ? draft.sender : leadId ? identity(leadId) : undefined;
    draft.proposal = { target: identity(targetId, undefined, coordinator), coordinator };
  }
  return draft;
}

const line = (value: string) => value.replace(/\s+/g, " ").trim();
const profile = (agent: Agent) => line(agent.name) + "\n" + (agent.model && agent.connection
  ? line(agent.model) + " · " + line(agent.connection) : "Model nebo připojení není k dispozici");

export function proposalCard({ sender, proposal, source }: TelegramDraft) {
  const { target, coordinator } = proposal!;
  const roles = coordinator
    ? ["Navržený tým", "", "Koordinace a kontrola · " + profile(coordinator), "", "Programování · " + profile(target)]
    : ["Navržený specialista · " + profile(target), "", "Dostane jen toto zadání. Další zpráva se vrátí původnímu agentovi."];
  if (source && coordinator?.id === sender.id) roles.push("", "Koordinátor při zadávání práce využije kontext tohoto chatu.");
  if (coordinator?.id !== sender.id) roles.push("", "Současný agent · " + profile(sender));
  return {
    text: [...roles, "", "Úkol zatím nezačal. Vyber do 10 minut."].join("\n"),
    labels: [coordinator ? "✅ Použít tým" : "✅ Předat · " + line(target.name), "✦ Pouze " + line(sender.name), "❌ Zrušit"],
  };
}

function checkAgent(agent: Agent, selection?: Model, fallback?: Model) {
  const current = identity(agent.id, selection, fallback);
  if (current.name !== agent.name || current.endpoint !== agent.endpoint || current.model !== agent.model
    || current.connection !== agent.connection) throw new Error("Agent changed");
}

// Callback data contains no instructions, bot identifiers, credentials or model overrides.
// Revalidate source, target, grants and actual coordinator before binding any chat.
export function telegramDestination(link: TelegramLink, draft: TelegramDraft, accept: boolean) {
  const { source, sender, jevUsageBatch, bound } = draft;
  const input = { botId: sender.id, conversationId: source?.id };
  const proposal = accept ? draft.proposal : undefined;
  const team = proposal?.coordinator;
  const specialist = proposal && !team ? proposal.target : undefined;
  const current = telegramSource(link);
  if (link.commandId || link.agentId !== sender.id || source?.id !== current?.id || source?.updated !== current?.updated
    || Boolean(current && codingRoute(current.id)) !== Boolean(bound)) throw new Error("Chat changed");
  const selected = telegramSelection(link);
  if (selected === null) throw new Error("Model unavailable");
  checkAgent(sender, selected);
  if (proposal) {
    checkAgent(proposal.target, undefined, team);
    if (team) {
      if (team.id !== sender.id) checkAgent(team);
      const config = automaticCodingConfig(input, proposal.target.id);
      if (config.orchestratorBotId !== team.id) throw new Error("Coordinator changed");
    } else if (!routingRoster({ ...input, message: draft.text }).permitted.some(bot => bot.id === proposal.target.id)) {
      throw new Error("Specialist unavailable");
    }
  }
  const assigned = bound && source ? assertCodingConversation(source.id) : undefined;
  const agentId = assigned?.orchestratorBotId ?? team?.id ?? specialist?.id ?? sender.id;
  const selection = agentId === sender.id ? selected : undefined;
  const addTeam = team && source && team.id === sender.id;
  const fresh = !source || specialist || (team && !addTeam);
  const conversationId = fresh ? createTelegramChat(link.username, specialist ?? sender, id => {
    if (team) bindCodingRoute(id, input, true, proposal!.target.id);
    if (specialist && source) bindBotRoutingTransfer(source.id, id);
    registerRoutingUsageTarget(jevUsageBatch, id, source?.id);
  }) : source.id;
  if (!specialist) link.conversationId = conversationId;
  if (agentId !== sender.id) link.routed = { conversationId, agentId };
  else delete link.routed;
  const coding = Boolean(team || (assigned && codingFollowUpAction(draft.text)));
  const options = team ? { codingTask: true, codingMode: "automatic", ...(addTeam && { codingWorkerBotId: proposal!.target.id }) }
    : assigned ? {} : { keepCurrentBot: true };
  return { conversationId, selection, options: { ...options, jevUsageBatch }, coding, specialist: Boolean(specialist) };
}
