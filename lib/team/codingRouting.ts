import { getBot } from "./bots";
import { getConversation, getConversationDelegation } from "../storage/db";
import { codingOrchestrationConfig, validateCodingConfig, type CodingOrchestrationConfig } from "./codingOrchestrationState";
import { assertGoogleConversationAccess, inheritGoogleSources } from "../integrations/googleWorkspacePolicy";
import { codingRoute, codingRouteStore } from "./codingRouteContext";

type RoutingInput = { botId: string; conversationId?: string };
export type CodingRoutingMode = "auto" | "manual" | "automatic";
/** Automatic role selection uses the existing coordinator and the judged worker; no saved coding team is required. */
export function automaticCodingConfig(input: RoutingInput, workerBotId: string): CodingOrchestrationConfig {
  const saved = codingOrchestrationConfig();
  const config = validateCodingConfig({ ...saved, workerBotId, autoRouting: true });
  if (config.orchestratorBotId === config.workerBotId) throw new Error("Coding needs a separate worker and main reviewer.");
  const main = getBot(config.orchestratorBotId);
  const worker = getBot(config.workerBotId);
  for (const tool of ["read_file", "verify_task"]) if (worker.tools && !worker.tools.includes(tool)) throw new Error(`${worker.name} needs ${tool} for coding implementation and checks.`);
  if (!main.teammates.includes(config.workerBotId)) throw new Error("The coding worker is not an allowed teammate of the main orchestrator.");
  assertCodingAccess(input, config);
  return config;
}
function assertCodingAccess(input: RoutingInput, config: CodingOrchestrationConfig) {
  const current = getBot(input.botId);
  if (current.computerAccess) throw new Error("Protected computer-assistance bots cannot route tasks into coding orchestration. Choose a coding bot in the interface.");
  for (const id of new Set([config.orchestratorBotId, config.workerBotId])) {
    if (id !== current.id && !current.teammates.includes(id)) throw new Error("The coding team is not in this bot's allowed teammates. Check Bot settings.");
  }
  if (input.conversationId) {
    const source = getConversation(input.conversationId);
    if (!source || source.bot_id !== current.id || getConversationDelegation(source.id)) throw new Error("Choose the current conversation's bot before routing a coding task.");
    for (const id of new Set([current.id, config.orchestratorBotId, config.workerBotId])) assertGoogleConversationAccess(source.id, id);
  }
}
/** Configuration and permissions authorize this route; a probabilistic judgment never does. */
export function assertCodingRoute(input: RoutingInput, requireAuto = false): CodingOrchestrationConfig {
  const config = validateCodingConfig(codingOrchestrationConfig());
  if (requireAuto && !config.autoRouting) throw new Error("Automatic coding routing is disabled.");
  assertCodingAccess(input, config);
  return config;
}
export function eligibleCodingRoute(input: RoutingInput): CodingOrchestrationConfig | null {
  try { return assertCodingRoute(input, true); } catch { return null; }
}

export function bindCodingRoute(targetId: string, input: RoutingInput, automatic = false, selectedWorker?: string) {
  const config = selectedWorker ? automaticCodingConfig(input, selectedWorker) : assertCodingRoute(input, automatic), target = getConversation(targetId);
  if (!target || target.bot_id !== input.botId) throw new Error("Keep this coding chat with its source bot; the worker is a task participant.");
  if (input.conversationId && input.conversationId !== targetId) {
    inheritGoogleSources(input.conversationId, targetId, config.workerBotId);
    assertGoogleConversationAccess(targetId, config.orchestratorBotId);
  }
  codingRouteStore().prepare("INSERT INTO coding_routes VALUES (?,?,?,?,?,?)").run(targetId, input.conversationId || null,
    input.botId, config.orchestratorBotId, config.workerBotId, selectedWorker ? 2 : automatic ? 1 : 0);
  return { orchestratorBotId: config.orchestratorBotId, workerBotId: config.workerBotId };
}

/** Recheck a freshly routed chat at send time: config or source grants may have changed after classification/creation. */
export function assertCodingConversation(conversationId: string, mode?: CodingRoutingMode) {
  const route = codingRoute(conversationId);
  if (!route) {
    if (mode === "automatic") throw new Error("Automatic coding needs a routed coding chat.");
    const config = validateCodingConfig(codingOrchestrationConfig());
    if (getConversation(conversationId)?.bot_id !== config.orchestratorBotId) throw new Error("Start a new coding chat with the configured team; another bot's existing history cannot be routed in place.");
    if (mode === "auto" && !config.autoRouting) throw new Error("Automatic coding routing is disabled.");
    return config;
  }
  const input = { botId: route.source_bot_id, ...(route.source_conversation_id ? { conversationId: route.source_conversation_id } : {}) };
  // New chats stay with the addressed bot. Older releases hosted coding chats
  // under the worker: retain their location and allow them to continue unchanged.
  const owner = getConversation(conversationId)?.bot_id;
  if (owner !== route.source_bot_id && owner !== route.worker_bot_id) throw new Error("This coding chat no longer belongs to its recorded source bot or legacy worker.");
  const config = route.automatic === 2
    ? automaticCodingConfig(input, route.worker_bot_id)
    : assertCodingRoute(input, mode ? mode === "auto" : route.automatic === 1);
  if (config.orchestratorBotId !== route.orchestrator_bot_id || config.workerBotId !== route.worker_bot_id) throw new Error("The coding team changed before this task started. Send the task again with the current team.");
  assertGoogleConversationAccess(conversationId, config.orchestratorBotId);
  assertGoogleConversationAccess(conversationId, config.workerBotId);
  return config;
}
