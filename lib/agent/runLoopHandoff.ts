import { bots, getBot } from "../team/bots";
import { approveBotHandoff } from "../tools/toolApprovals";
import { nobodyAnswers } from "../tools/toolApprovalPolicy";
import { assertGoogleConversationAccess, setGoogleActiveBot } from "../integrations/googleWorkspacePolicy";
import { setJevAgent } from "../storage/harnessSettings";
import { localModelChanging } from "../models/localModels";
import { assertImageInputSupported, hasImageInput } from "../models/imageInput";
import { modelContext } from "../models/modelContext";
import { routedEndpoint } from "../models/modelAvailability";
import { outputReserveFor } from "../prompt/assembly";
import { contextLimit, resolveEndpoint, type Message, type TurnConfig } from "../models/provider";
import { recordTaskHandoff } from "../team/taskCoordinator";
import { isWorker } from "../team/workerPolicy";
import { botIdentity, type BotHandoff } from "../team/botTypes";
import { adoptHandoffCapacity } from "./runBudget";
import { modelReasoningSnapshot, runReasoning } from "../models/modelReasoning";
import { logCapacity } from "./runTelemetry";
import { hasSelectedSharedScreen } from "../integrations/sharedScreen";
import { hasSelectedBrowserTarget } from "../integrations/browserTarget";
import type { HandoffGuard, OutputBudget, RunContext, RunLedger, Speaker } from "./runLoopState";

/**
 * The `handoff` callback a tool call receives. It is the only code that
 * reassigns the speaker (bot, endpoint, model) and the only code that arms the
 * handoff guard (`approved`, `pendingReply`), so it lives on its own; the
 * recipient's output ceiling is adopted through adoptHandoffCapacity in
 * lib/agent/runBudget.ts, the ledger's served model is also refreshed per round in
 * lib/agent/llm.ts and the guard's repair counter advances in lib/agent/runLoopCompletion.ts.
 * The callback is created per tool call, at the
 * dispatch site, because it must see the messages as they were actually sent
 * (a context retry rebinds them) and the size of the current tool batch.
 */
/** What the model is told when a transfer was not confirmed: the user declined it, or nobody is there to confirm one (nobodyAnswers). */
export function transferRefused(): string {
  const why = nobodyAnswers() ? "Nobody is there to confirm a transfer in this run, so none was made." : "The user declined this transfer.";
  return `${why} Continue the task with the current bot. `
    + "Do not offer or request another handoff in this run; bounded read-only teammate consultation remains available.";
}

export type HandoffDeps = { ctx: RunContext; cfg: TurnConfig; speaker: Speaker; guard: HandoffGuard; budget: OutputBudget; ledger: RunLedger; identity: () => void };
export type HandoffRound = { messages: Message[]; toolCallCount: number; storedId: string };

export function createHandoffCallback(deps: HandoffDeps, round: HandoffRound): (id: string, reason: string) => Promise<BotHandoff> {
  const { ctx, cfg, speaker, guard, budget, ledger } = deps;
  return async (id, reason) => {
    const requireNoSharedScreen = () => {
      if (hasSelectedSharedScreen(ctx.conversationId, speaker.bot.id) || hasSelectedBrowserTarget(ctx.conversationId, speaker.bot.id)) throw new Error("Screen sharing is scoped to the current bot and chat. Continue with view_shared_screen while connected; if it disconnected explain that limitation. Do not transfer this task. The user can stop sharing and select another bot explicitly.");
    };
    requireNoSharedScreen();
    if (isWorker() || !speaker.bot.handoffs) throw new Error("Automatic handoffs are disabled for this bot.");
    if (round.toolCallCount !== 1) throw new Error("Handoff must be the only tool call in a round. Other calls are still handled by the current bot.");
    if (speaker.handoffs >= 4) throw new Error("Four handoffs have already been used. Complete the task with the current bot.");
    // The team list is read from the stored profile, not from the run's snapshot of it: a bot created or added to the
    // team during this run (create_bot, update_bot) is allowed as soon as the settings say so, and one removed is
    // refused at once. The handoffs switch is still the snapshot's (above), and so is the tool catalog: a bot that
    // started the run without teammates has no handoff_to_bot in this run.
    const stored = bots(), target = stored.find(item => item.id === id), current = stored.find(item => item.id === speaker.bot.id);
    if (!target || !current?.teammates.includes(id) || id === speaker.bot.id) throw new Error("This bot is not an allowed teammate. Check the team settings.");
    assertGoogleConversationAccess(ctx.conversationId, speaker.bot.id);
    assertGoogleConversationAccess(ctx.conversationId, target.id);
    // A connection with several addresses answers at the one that lists the teammate's model.
    const nextModel = target.model || speaker.model;
    const nextEndpoint = await routedEndpoint(resolveEndpoint(target.endpoint || speaker.endpoint.id), nextModel, ctx.signal);
    if (localModelChanging(nextEndpoint.baseUrl)) throw new Error("The teammate's model is still loading.");
    if (hasImageInput(round.messages)) {
      const capabilities = await modelContext(nextEndpoint, nextModel, contextLimit(nextEndpoint), ctx.signal);
      assertImageInputSupported(round.messages, { endpoint: nextEndpoint, model: nextModel, ...capabilities });
    }
    const handoff = { from: botIdentity(speaker.bot), to: botIdentity(target), reason };
    const approved = await approveBotHandoff(handoff, { conversationId: ctx.conversationId, runId: ctx.runId, signal: ctx.signal, bot: speaker.bot, endpoint: speaker.endpoint.id, model: speaker.model }, ctx.root);
    if (!approved) {
      speaker.bot = { ...speaker.bot, handoffs: false }; deps.identity();
      throw new Error(transferRefused());
    }
    const currentProfile = getBot(speaker.bot.id), latestTarget = getBot(id);
    if (!currentProfile.handoffs || !currentProfile.teammates.includes(id)) throw new Error("The team settings changed while awaiting confirmation; no transfer was made.");
    if (latestTarget.endpoint !== target.endpoint || latestTarget.model !== target.model || latestTarget.name !== target.name) throw new Error("The teammate changed while awaiting confirmation; confirm the updated teammate before transferring.");
    assertGoogleConversationAccess(ctx.conversationId, speaker.bot.id);
    assertGoogleConversationAccess(ctx.conversationId, target.id);
    if (localModelChanging(nextEndpoint.baseUrl)) throw new Error("The teammate's model is still loading.");
    const discoveryStarted = performance.now();
    const nextCapacity = await modelContext(nextEndpoint, nextModel, contextLimit(nextEndpoint), ctx.signal);
    const discoveryMs = performance.now() - discoveryStarted;
    ctx.signal?.throwIfAborted();
    assertImageInputSupported(round.messages, { endpoint: nextEndpoint, model: nextModel, ...nextCapacity });
    assertGoogleConversationAccess(ctx.conversationId, target.id);
    requireNoSharedScreen();
    recordTaskHandoff(ctx.runId, { fromBotId: speaker.bot.id, toBotId: target.id, endpoint: nextEndpoint.id, model: nextModel });
    setGoogleActiveBot(target.id);
    setJevAgent(target.id);
    speaker.bot = target; speaker.handoffs++; speaker.endpoint = nextEndpoint; speaker.model = nextModel; ledger.servedModel = nextModel;
    // The recipient's model uses its own Reasoning choice as it stood when the run started, else its connection's.
    adoptHandoffCapacity(cfg, budget, ctx.settings.maxTokens, { endpoint: speaker.endpoint, model: speaker.model, capacity: nextCapacity,
      reasoning: runReasoning(speaker.endpoint, speaker.model, ctx.modelReasoning ?? modelReasoningSnapshot()) });
    logCapacity(ledger.speed, ctx.runId, cfg, { discoveryMs, outputSetting: ctx.settings.maxTokens, outputCeiling: budget.outputCeiling, outputReserve: outputReserveFor(cfg, speaker.bot, ctx.conversationId), modelMaxOutput: nextCapacity.maxOutputTokens });
    guard.approved = handoff; guard.pendingReply = true; guard.repair = false;
    ledger.modelsUsed.add(`${speaker.endpoint.label}: ${speaker.model}`); deps.identity();
    ctx.emit({ type: "handoff", messageId: round.storedId, handoff });
    return handoff;
  };
}
