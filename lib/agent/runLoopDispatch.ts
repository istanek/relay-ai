import { addAttachment, addMessage, db, getObservation, updateMessage, type MessageRow } from "../storage/db";
import { archiveIfLarge, splitHandle, withHandle } from "../prompt/observations";
import { availableTools, executeTool, type ToolContext } from "../tools/tools";
import { restrictedDiscovery } from "../harness/requestLimits";
import { isTaskBudgetError, savedTaskContract, taskMessages, usableRequests } from "../team/taskCoordinator";
import { withTaskUsagePhase } from "../team/taskUsageContext";
import { ActionReview } from "../review/actionReview";
import { reviewToolCalls } from "../review/reviewEvidence";
import { toolSpec } from "../tools/toolRegistry";
import { serviceAction, type ProposedDelivery } from "../harness/actionDelivery";
import { STAGE_ICONS, STAGE_LABELS } from "../tools/toolMetadata";
import { classifyFailure, notStarted } from "../tools/failures";
import { botIdentity, type BotHandoff, type BotIdentity } from "../team/botTypes";
import { deliveryReviewBudget, SUMMARY_TIME_REASON } from "./runBudget";
import { log } from "../platform/log";
import { BROWSER_COMMAND_HINT, isBrowserCommand } from "../integrations/browserGuidance";
import { FOLDER_OUTPUTS_HINT, UNDECLARED_OUTPUTS_HINT, UNDECLARED_OUTPUTS_REMINDER, unresolvedArtifactScope } from "../review/artifactRegistry";
import { CONTRACT_REQUEST, contractRequestDue } from "../review/taskContractTools";
import { comparisonPlanNeeded } from "../review/artifactVerification";
import { executionRole, requiresArtifactVerification } from "../team/workerPolicy";
import { completeText, type ToolCall } from "../models/provider";
import type { Attachment, RunTaskPhase } from "../types";
import { inspectExternalContent } from "../review/jevAssistance";
import { assertReviewRecoveryTool, currentReviewRecovery } from "../review/reviewRecovery";
import { withReviewRecoveryScope } from "../review/reviewRecoveryScope";
import { recordRunContext } from "./runContextEvents";
import { runActivity } from "./runActivity";
import { closeForLimit, closeRun, waitDeadline, type LoopVerdict, type RunContext, type RunLedger, type Speaker } from "./runLoopState";

/**
 * Execution and recording of one tool call inside the agent loop, the
 * progress observation that feeds the single measured stagnation guard.
 * dispatchToolCall never rethrows: every recorded call gets
 * exactly one result row, including calls refused or cancelled after Stop; the
 * loop's own throwIfAborted after the whole group is what ends the run.
 */

/**
 * A round is an assistant row, and the run announces every row it records. The model's rounds and the calls the run
 * makes for itself (an observation before the first round, verification, Jev's review, a recovery) are recorded and
 * announced here alike, under the speaker's bot. The chat then builds the same rounds, with the same steps in them,
 * while the run streams (lib/client/chatView.ts) as from the stored rows afterwards (lib/client/chatTurns.ts): a step
 * the run takes before the model first speaks has its row, and a reopened run is attributed to the bot that spoke.
 */
export function recordRoundRow(ctx: Pick<RunContext, "conversationId" | "runId" | "emit">, speaker: { bot: BotIdentity },
  extra: { state?: string; toolCalls?: string } = {}): MessageRow {
  const bot = botIdentity(speaker.bot);
  const row = addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, botSnapshot: JSON.stringify(bot), ...extra });
  ctx.emit({ type: "speaker", messageId: row.id, bot });
  return row;
}

/**
 * The calls the run makes for itself, named by the prefix of their ids; a model's calls carry the provider's ids. The
 * prefix is how the record tells the run's own rows from a model's response (isRunRecord): they carry the speaker's bot
 * like any round, so a row without a bot no longer marks them.
 */
const RUN_CALLS = ["screen_context", "resume_verify", "inspect_verify", "verify", "jev", "recover", "stream_recovery", "team"] as const;
export type RunCall = typeof RUN_CALLS[number];

/** One call the run makes for itself, on a round of its own. Without a key the call is named after the row that holds it. */
export function recordRunCall(ctx: Pick<RunContext, "conversationId" | "runId" | "emit">, speaker: { bot: BotIdentity }, kind: RunCall,
  name: string, key?: string, args: Record<string, unknown> = {}): ToolCall {
  const call = (suffix: string): ToolCall => ({ id: `${kind}_${suffix}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
  if (key !== undefined) {
    const made = call(key);
    recordRoundRow(ctx, speaker, { toolCalls: JSON.stringify([made]) });
    return made;
  }
  const row = recordRoundRow(ctx, speaker), made = call(row.id);
  updateMessage(row.id, "", "", JSON.stringify([made]));
  return made;
}

/** A row the run recorded for its own calls (recordRunCall): an assistant row without text whose every call has the run's id. */
export function isRunRecord(row: Pick<MessageRow, "role" | "content" | "tool_calls">): boolean {
  if (row.role !== "assistant" || row.content.trim() || !row.tool_calls) return false;
  try {
    const calls: unknown = JSON.parse(row.tool_calls);
    return Array.isArray(calls) && calls.length > 0
      && calls.every(call => typeof call?.id === "string" && RUN_CALLS.some(kind => call.id.startsWith(`${kind}_`)));
  } catch { return false; }
}

/** Never guess missing bytes in an action which can overwrite a file. */
export function parseArguments(raw: string): Record<string, unknown> {
  let args;
  try { args = JSON.parse(raw || "{}"); } catch { throw new Error("Tool arguments are incomplete or invalid JSON. Resend a complete JSON object; no action was taken."); }
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Tool arguments must be a JSON object.");
  return args;
}

/** Feed the measured-progress tracker; a recalled archive of this conversation is registered so paging it is not mistaken for new evidence. */
export function observeProgress(ctx: RunContext, name: string, args: Record<string, unknown>, result: unknown, state: string, id: string): void {
  // A call cut short by the user ("Send now", Stop) measured nothing: it is neither new evidence nor a repeat without any.
  if (state === "stopped") return;
  if (name === "obs_recall" && typeof args.handle === "string") {
    // A tool receipt alias resolves to the same archive; it must not create a
    // second progress identity or a fresh recovery allowance.
    const canonical = result && typeof result === "object" ? (result as { handle?: unknown }).handle : undefined;
    const archived = getObservation(typeof canonical === "string" ? canonical : args.handle);
    if (archived?.conversation_id === ctx.conversationId) ctx.progress.registerArchive(archived.handle, archived.tool, archived.content);
  }
  let historySource: { tool: string; value: unknown } | undefined;
  if (name === "history_recall" && state === "done" && typeof args.query === "string") {
    // Exact recorded receipts only, scoped exactly like history_recall itself.
    // A newer receipt ID must not disguise the same already-paged check outcome.
    const row = db().prepare("SELECT name,content FROM messages WHERE conversation_id=? AND lower(id)=? AND role='tool' AND name='verify_task' AND state IN ('done','error')")
      .get(ctx.conversationId, args.query.toLowerCase()) as { name: string; content: string } | undefined;
    if (row) try { historySource = { tool: row.name, value: JSON.parse(splitHandle(row.content).content) }; } catch { /* Historical malformed rows retain ordinary query identity. */ }
  }
  const measured = ctx.progress.observe(name, args, result, state, historySource);
  runActivity(ctx.runId)?.evidence(measured.fresh, measured.stalled);
  if (measured.warning) ctx.emit({ type: "stage", id: `progress_${id}`, label: "Changing approach after repeated inspection", icon: "list", state: "warning",
    detail: "Repeated calls returned no new evidence. The agent can summarize supported findings, retrieve genuinely missing evidence, make a concrete repair or identify a blocker." });
}

export type DispatchDeps = { ctx: RunContext; speaker: Speaker; verdict: LoopVerdict; ledger: RunLedger; requestIndex: number;
  verificationIntent?: "resume"; handoff: (id: string, reason: string) => Promise<BotHandoff> };
export type RecordedToolOutcome = { result: Record<string, unknown>; detail: string; state: "done" | "error" | "stopped"; messageId: string };

/** The tools that give work to a child run and return its result to this one. */
const WORKER_DISPATCH_TOOLS = ["delegate_tasks", "dispatch_coding_worker"];

/** Classify execution, never infer task progress from display wording or a model's claim. */
function toolTaskPhase(name: string): RunTaskPhase {
  if (name === "handoff_to_bot" || WORKER_DISPATCH_TOOLS.includes(name)) return "assign";
  if (["verify_task", "review_answer"].includes(name)) return "review";
  return "work";
}

function assertTurnAllowed(ctx: RunContext, name: string) {
  if (ctx.questionMode === "mixed") throw new Error("Ask the user alone before acting. No calls in this batch were started.");
  if (name === "ask_user" && ctx.questionMode !== "interactive") throw new Error("Questions require an interactive chat.");
  if (name !== "list_files" && name !== "search_files") return;
  const requests = taskMessages(ctx.conversationId, ctx.runId).filter(row => row.role === "user").map(row => row.content);
  if (restrictedDiscovery(requests).has(name)) {
    throw new Error("The user excluded this discovery tool. Read known paths directly within the permitted scope.");
  }
}

/** Continue shares service receipts with earlier attempts of this task. A call alone is not
 * evidence of success. Match the result in the same attempt, even if a provider reused IDs. */
function* priorServiceActions(earlier: MessageRow[]) {
  const calls = new Map<string, { name: string; arguments: string }>();
  for (const row of earlier) {
    if (row.role === "assistant") {
      for (const [id, call] of reviewToolCalls([row])) calls.set(`${row.run_id}:${id}`, call);
      continue;
    }
    if (row.role !== "tool" || row.state !== "done" || toolSpec(row.name).delivery !== "service") continue;
    const call = calls.get(`${row.run_id}:${row.tool_call_id}`);
    if (call?.name !== row.name) continue;
    try {
      yield serviceAction(JSON.parse(call.arguments));
    } catch { /* An incomplete historical call cannot establish a receipt. */ }
  }
}

/** Use only the active speaker's connection and task-local user messages, including later corrections.
 * Reviews spend the same request budget as other work and leave room for a repair and a closing answer. */
async function reviewDelivery(deps: DispatchDeps, proposal: ProposedDelivery) {
  const { ctx, speaker, verdict } = deps;
  if (!ctx.runId) return;
  const rows = proposal.candidates.length || !verdict.actionReview ? taskMessages(ctx.conversationId, ctx.runId) : [];
  const requests = proposal.candidates.length ? rows.filter(row => row.role === "user").map(row => row.content) : [];
  const remaining = (waitDeadline(ctx) ?? Infinity) - Date.now();
  const budget = deliveryReviewBudget(deps.ledger.rounds ?? 0, requests.length ? usableRequests(ctx.runId) : 0, remaining);
  const review = verdict.actionReview ??= new ActionReview(priorServiceActions(rows.filter(row => row.run_id !== ctx.runId)));
  const choice = await review.check({ requests, contract: requests.length ? savedTaskContract(ctx.runId) : null, proposal,
    opinions: budget.opinions, priorityOpinions: budget.priorityOpinions, ask: async (system, input) => {
      const timeout = AbortSignal.timeout(budget.timeoutMs);
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
      try {
        return await withTaskUsagePhase("action_review", () => completeText(speaker.endpoint, speaker.model, system, input, signal, 192));
      } catch (error) {
        ctx.signal?.throwIfAborted();
        if (isTaskBudgetError(error)) throw error;
        return ""; // An unavailable or malformed opinion cannot establish a conflict.
      }
    } });
  ctx.signal?.throwIfAborted();
  if (proposal.candidates.length || choice !== "clear") log("info", "delivery.review", { runId: ctx.runId, choice });
  if (ctx.summaryTimeReached()) {
    closeForLimit(verdict, SUMMARY_TIME_REASON);
    throw notStarted(new Error("Time reserved for closing. No action was started."));
  }
  if (choice === "replay") {
    throw notStarted(new Error("This exact action already succeeded. No duplicate was sent. Use the confirmed result and proceed with any remaining work."));
  }
  if (choice === "stop") {
    const reason = "The proposed delivery still needs review. The disputed action was not sent.";
    closeRun(verdict, "stagnation", reason);
    throw notStarted(new Error(reason));
  }
  if (choice === "invalid" || choice === "revise") {
    verdict.deferredBatch = deps.requestIndex;
    if (choice === "invalid") throw notStarted(new Error(proposal.problem + " Nothing was sent. Check the discovered schema for any remaining work. "
      + "Do not repeat a successful action to inspect its result. If the task is already complete, report the confirmed result."));
    throw notStarted(new Error("This call was not executed. It appears to send an unrequested progress or completion report. "
      + "Propose the requested action again without that extra message. Preserve required data. Report progress here in chat. Do not repeat earlier actions."));
  }
}

function reviewedToolContext(deps: DispatchDeps, name: string, progress: ToolContext["progress"]) {
  const { ctx, speaker } = deps;
  const toolRemainingMs = name === "x_search" ? ctx.remainingMs?.() : undefined;
  const signal = toolRemainingMs !== undefined && Number.isFinite(toolRemainingMs)
    ? AbortSignal.any([...(ctx.signal ? [ctx.signal] : []), AbortSignal.timeout(Math.max(1, Math.floor(toolRemainingMs - ctx.summaryReserveMs)))])
    : ctx.signal;
  const context: ToolContext & { delivery?: ProposedDelivery } = {
    conversationId: ctx.conversationId, workspace: ctx.root, signal, emit: ctx.emit, runId: ctx.runId, bot: speaker.bot,
    endpoint: speaker.endpoint.id, model: speaker.model, handoff: deps.handoff, modelReasoning: ctx.modelReasoning,
    progress, waitUntil: waitDeadline(ctx), verificationIntent: deps.verificationIntent, sourcePageBytes: ctx.sourcePageBytes,
    reviewDelivery: async proposal => {
      await reviewDelivery(deps, proposal);
      context.delivery = proposal;
    },
  };
  return context;
}

export async function dispatchToolCall(call: ToolCall, deps: DispatchDeps): Promise<RecordedToolOutcome> {
  const { ctx, speaker, verdict, ledger } = deps;
  // Captured before executeTool so a handoff row keeps the sender's identity.
  const actingBot = botIdentity(speaker.bot);
  const name = call.function.name;
  // The tool's own label, as the record names the step (lib/client/chatTurns.ts): the same while the run streams and after it.
  const label = STAGE_LABELS[name] ?? `Running ${name}`;
  const icon = STAGE_ICONS[name] ?? "search";
  ctx.emit({ type: "stage", id: call.id, label, icon, state: "active", taskPhase: toolTaskPhase(name) });
  let payload: string, detail: string;
  let images: Attachment[] = [];
  let args: Record<string, unknown> = {};
  let state: "done" | "error" | "stopped" = "done";
  try {
    ctx.signal?.throwIfAborted();
    if (verdict.stagnating) throw new Error(`${ctx.progress.reason()} No further action was started.`);
    if (verdict.deferredBatch === deps.requestIndex) throw notStarted(new Error("An earlier call was deferred. This batch stopped before this action."));
    if (ctx.summaryTimeReached()) {
      // The same limit as at the start of a round (lib/agent/llm.ts): it takes over a worker's handback, and its answer is budget_exhausted.
      closeForLimit(verdict, SUMMARY_TIME_REASON);
      throw new Error(`${SUMMARY_TIME_REASON} No action was started. Summarize the evidence already available and unfinished work.`);
    }
    args = parseArguments(call.function.arguments);
    ledger.toolCount += 1;
    assertReviewRecoveryTool(ctx, name, args);
    assertTurnAllowed(ctx, name);
    const toolContext = reviewedToolContext(deps, name, detail => ctx.emit({ type: "stage", id: call.id, label, icon, state: "active", detail }));
    const result = await withReviewRecoveryScope(Boolean(currentReviewRecovery(ctx)), () => executeTool(name, args, toolContext));
    // What the model reads of the result: the tool's own fields, and what a call without outputs has left open.
    const open = undeclaredOutputsNote(ctx, speaker, name, args, result.result, result.withdrawnOutputs);
    const noted = open ? { ...result.result as object, undeclaredOutputs: open } : result.result;
    const told = withContractReminder(ctx, speaker, name, noted);
    payload = JSON.stringify(told);
    detail = result.detail;
    if (name === "run_command" && browserHintDue(ctx, speaker, args, result.result)) payload = JSON.stringify({ ...told as object, hint: BROWSER_COMMAND_HINT });
    // A background command that still runs has no exit code yet; it started as asked.
    const outcome = result.result as { error?: unknown; cancelled?: boolean; timedOut?: boolean; exitCode?: number | null; running?: boolean } | null;
    if (outcome?.error || outcome?.timedOut || (name === "run_command" && outcome?.exitCode !== 0 && !outcome?.running)) state = "error";
    if (outcome?.cancelled) state = "stopped";
    if (state === "done") {
      if (toolContext.delivery) verdict.actionReview?.completed(toolContext.delivery);
      try {
        const advice = await inspectExternalContent(name, args, result.result, ctx.progress,
          { conversationId: ctx.conversationId, runId: ctx.runId, signal: ctx.signal, waitUntil: waitDeadline(ctx) });
        if (advice) {
          payload = JSON.stringify({ ...told as object, relay_content_review: advice });
          detail += `; Jev content check: ${advice.status.replaceAll("_", " ")}`;
        }
      } catch { ctx.signal?.throwIfAborted(); /* A failed optional check must not discard a successful tool result. */ }
    }
    // Structured fields only: a command line can carry credentials, and the tool row already holds the text.
    if (state !== "done") log("warn", "tool.result", { runId: ctx.runId, tool: name, state, exitCode: outcome?.exitCode ?? null, timedOut: Boolean(outcome?.timedOut), cancelled: Boolean(outcome?.cancelled) });
    // A returned cancellation already carries the adapter's settled evidence.
    // Keep it as stopped; the run's abort still prevents the next action.
    if (outcome?.cancelled && ctx.signal?.aborted) {
      const reason = ctx.signal.reason;
      const cancellationReason = reason instanceof Error ? reason.message : String(reason);
      payload = JSON.stringify({ ...JSON.parse(payload), cancellationReason });
      detail += `; ${cancellationReason}`;
    }
    if (!outcome?.cancelled) ctx.signal?.throwIfAborted();
    if (state === "done") images = result.images ?? [];
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
    state = ctx.signal?.aborted ? "stopped" : "error";
    const failure = classifyFailure(detail);
    // No detail for commands (credentials) or the browser (the URL or file it refused); the tool row keeps the text.
    log("warn", "tool.failed", { runId: ctx.runId, tool: name, state, class: failure.class, ...(name === "run_command" || name === "browser" ? {} : { detail: detail.slice(0, 300) }) });
    payload = JSON.stringify({ error: detail, cancelled: state === "stopped", ...failure });
  }
  const packed = name === "handoff_to_bot" ? { handle: null } : archiveIfLarge(ctx.conversationId, name, payload, deps.requestIndex);
  if (packed.handle) ctx.progress.registerArchive(packed.handle, name, payload);
  if (packed.handle) detail += `; saved as ${packed.handle}`;
  const toolMessage = addMessage(ctx.conversationId, "tool", withHandle(payload, packed.handle), { toolCallId: call.id, name, detail, runId: ctx.runId, state, botSnapshot: JSON.stringify(actingBot) });
  let returnedResults = false;
  if (state === "done" && ctx.runId) {
    try {
      recordRunContext(ctx.runId, toolMessage.id, name, JSON.parse(payload));
      // Returning a child is not the same as delivering its evidence to this parent.
      // Begin the review stage only after the actual tool result and delivery are stored.
      if (WORKER_DISPATCH_TOOLS.includes(name) && db().prepare(
        "SELECT 1 FROM run_context_events WHERE run_id=? AND delivery_id=? AND kind='result' LIMIT 1"
      ).get(ctx.runId, toolMessage.id)) {
        returnedResults = true;
      }
    }
    catch { log("warn", "run.context_record_failed", { runId: ctx.runId, tool: name }); }
  }
  if (toolTaskPhase(name) === "assign" && state !== "stopped") {
    // A failed/empty assignment leaves the owner working, not waiting forever for
    // a worker that never started. Update the existing stage, never add a new card.
    ctx.emit({ type: "stage", id: call.id, label: returnedResults ? "Reviewing returned results" : label, icon, state: "active", taskPhase: returnedResults ? "review" : "work" });
  }
  for (const image of images) addAttachment(toolMessage.id, image);
  ctx.emit({ type: "stage", id: call.id, label, detail, icon, state, ...(images.length ? { attachments: images } : {}) });
  observeProgress(ctx, name, args, JSON.parse(payload), state, call.id);
  return { result: JSON.parse(payload), detail, state, messageId: toolMessage.id };
}

/**
 * The teammates of a batch that went on after "Send now" (lib/team/detachedBatch.ts) are collected by the run itself,
 * once the owner has answered the user: a delegate_tasks call of the run's own, on a round of its own, which waits for
 * the teammates that still work and stores their results the way a batch's results are always stored. The owner reads
 * it as the result of delegating, which it is. Interrupted by another "Send now", it leaves the teammates working.
 */
export function collectTeamResults(deps: Omit<DispatchDeps, "handoff">): Promise<RecordedToolOutcome> {
  const call = recordRunCall(deps.ctx, deps.speaker, "team", "delegate_tasks");
  return dispatchToolCall(call, { ...deps, handoff: async () => { throw new Error("Collecting teammates' results hands nothing off."); } });
}

/**
 * A command or MCP call that gave no outputs has left its run's output scope unknown (noteArtifactScope in
 * lib/review/artifactRegistry.ts), and its result says so with what to do before answering (UNDECLARED_OUTPUTS_HINT).
 * Only where a final answer would be held for it: the speaker's role verifies its files, the scope is open as the
 * verification reads it, and verify_task is among the speaker's tools. Every such call is told, since each one opens
 * the scope again. While the scope stays open, the result of any other tool reminds of it (UNDECLARED_OUTPUTS_REMINDER):
 * a model follows the note in the latest result, and less once another result stands after it. A command that gave
 * its outputs is not told, and neither is verify_task, which is how the scope is declared. A command that made a
 * folder under a name it gave is told that instead (FOLDER_OUTPUTS_HINT): the name was not kept, so the scope is open
 * all the same (withdrawFolderOutputs). The call has already run: this never blocks it. A call that failed after it
 * made such a folder has no result to carry the note: the reminder with a later result and the check itself tell it.
 */
function undeclaredOutputsNote(ctx: RunContext, speaker: Speaker, name: string, args: Record<string, unknown>, result: unknown,
  withdrawn?: string[]): string | undefined {
  if (!result || typeof result !== "object" || Array.isArray(result)) return undefined;
  const command = name === "run_command" || name === "mcp_call";
  // What the app withdrew, not a field of the result: an MCP server's answer can carry any field.
  const folders = command && Boolean(withdrawn?.length);
  if (command ? args.outputs !== undefined && !folders : name === "verify_task") return undefined;
  if (!requiresArtifactVerification(speaker.bot) || !unresolvedArtifactScope(ctx.runId)) return undefined;
  if (!availableTools(speaker.bot, ctx.conversationId).some(tool => tool.function.name === "verify_task")) return undefined;
  // How often a model leaves the outputs out; never the command, which can carry credentials.
  if (command) log("info", folders ? "output_scope.folder" : "output_scope.hint", { runId: ctx.runId, tool: name });
  return folders ? FOLDER_OUTPUTS_HINT : command ? UNDECLARED_OUTPUTS_HINT : UNDECLARED_OUTPUTS_REMINDER;
}

/** One reminder per run. A comparison is planned as the owner reads the inputs.
 * Other tasks keep their third-action reminder. Both messages follow the fixed prompt head. */
const contractPrompt = new WeakMap<object, "read" | "asked">();
function withContractReminder(ctx: RunContext, speaker: Speaker, name: string, result: unknown) {
  const prior = contractPrompt.get(ctx.progress);
  if (prior === "asked" || !result || typeof result !== "object" || Array.isArray(result) || "error" in result) return result;
  let recordRequirements: string | undefined;
  if (name === "read_file" && ctx.runId && executionRole() === "owner" && !prior) {
    contractPrompt.set(ctx.progress, "read");
    recordRequirements = comparisonPlanNeeded(ctx.conversationId, ctx.runId, ctx.root);
  } else if (contractRequestDue(name, { conversationId: ctx.conversationId, runId: ctx.runId, bot: speaker.bot, root: ctx.root })) {
    recordRequirements = CONTRACT_REQUEST;
  }
  if (!recordRequirements || !availableTools(speaker.bot, ctx.conversationId).some(tool => tool.function.name === "set_task_contract")) return result;
  contractPrompt.set(ctx.progress, "asked");
  log("info", "contract.requested", { runId: ctx.runId, tool: name });
  return { ...result, recordRequirements };
}

/** Runs already pointed from a browser command line to the browser tool, by their progress tracker (one per run). */
const browserHinted = new WeakSet<object>();
/**
 * A run_command that drives or opens a browser (lib/integrations/browserGuidance.ts), while the speaker has the browser tool, gets
 * one hint per run in its result. The command has already run: the hint never blocks it.
 */
function browserHintDue(ctx: RunContext, speaker: Speaker, args: Record<string, unknown>, result: unknown): boolean {
  if (!isBrowserCommand(args.command) || browserHinted.has(ctx.progress) || !result || typeof result !== "object" || Array.isArray(result)) return false;
  if (!availableTools(speaker.bot, ctx.conversationId).some(tool => tool.function.name === "browser")) return false;
  browserHinted.add(ctx.progress);
  // How often a model still reaches for a browser command line; never the command, which can carry credentials.
  log("info", "browser.hint", { runId: ctx.runId });
  return true;
}
