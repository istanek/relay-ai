import type { Attachment, Conversation, PlanStep, ReviewTarget, StreamEvent, TaskContract } from "../types";
import { EMPTY_TASK_PANEL, closeTaskPanel, observeTaskPanel, previewTaskPanel, startTaskPanel, type TaskPanelState, type TaskPanelTab } from "./taskPanelState";
import type { BotIdentity } from "../team/botTypes";
import { isBrowserScreenshot } from "../integrations/browserTypes";
import { findActiveRun, newTurn, reconcileTurns, type ConversationSnapshot, type Stage, type Turn } from "./chatTurns";
import { keepIfEqual } from "../platform/deepEqual";

/**
 * The per-conversation view state of the chat page, as one pure reducer.
 *
 * Every field here is presentation that must vanish together when the user
 * leaves a conversation: the run indicator, the plan, the contract, the
 * streamed turns, the preview panel. app/page.tsx used to keep them in fourteen
 * independent useState calls plus a ref, and every reset had to remember all of
 * them; docs/reports/ARCHITECTURE-DESKTOP.md warned that one forgotten setter brings
 * back a ghost panel or plan. `detach` now returns EMPTY_CHAT_VIEW, and the type
 * checker refuses a new field without a reset value.
 *
 * The reducer is not a race guard. Whether a late response may touch the view
 * is still decided at the call site by navigationRef/abortRef checks; this
 * module only knows how a permitted event changes the state. No action carries
 * a function, so every action is structuredClone-able and the purity test can
 * replay them. useReducer has no precedent in this app; this is the first.
 */
/**
 * "Reading the prompt · 126k tokens · about 12 min" - the sentence the activity line shows instead of "Thinking".
 *
 * Here rather than beside the query that produces the figures (lib/prompt/promptCost.ts): that module reads the database,
 * and the chat is client code. Importing it there pulled node:fs into the browser bundle and the production build
 * failed - which the tests could not catch, because in Node node:fs is simply available.
 */
export function promptCostLine(cost: { tokens: number; seconds: number | null }): string {
  const tokens = cost.tokens >= 1000 ? `${Math.round(cost.tokens / 1000)}k tokens` : `${cost.tokens} tokens`;
  if (cost.seconds === null) return `Reading the prompt · ${tokens}`;
  const wait = cost.seconds < 90 ? `${cost.seconds} s` : `${Math.round(cost.seconds / 60)} min`;
  return `Reading the prompt · ${tokens} · about ${wait} at this model's measured speed`;
}

/**
 * What the working round says beside its bot's name: "Working", or, while it has said and thought nothing yet and the
 * prompt is large enough to be worth it, how long reading the prompt takes.
 */
export function roundStatus(part: { content: string; thinking: string }, promptCost?: { tokens: number; seconds: number | null } | null): string {
  return promptCost && !part.content.trim() && !part.thinking.trim() ? promptCostLine(promptCost) : "Working";
}

export type ContextInfo = { estimatedTokens: number; limit: number; omittedMessages: number;
  /** Size and expected wait of a prompt large enough to say out loud; absent for an ordinary request. */
  promptCost?: { tokens: number; seconds: number | null } };
export type RoutingOffer = { bot: BotIdentity; reason: string; question: string; attachments: Attachment[] };
export type ChatViewState = {
  openedConversation: Conversation | null; conversationLoading: boolean; turns: Turn[];
  running: boolean; stopping: boolean; runId: string | null; plan: PlanStep[]; contract: TaskContract | null; contextInfo: ContextInfo | null; elapsed: number;
  transport: "idle" | "streaming" | "reconnecting";
  panel: TaskPanelState;
  reviewTarget: ReviewTarget | null; reviewNotice: string; closedPreviewRunId: string | null;
  routingChecking: boolean; routingOffer: RoutingOffer | null;
  /** A message delivered during a run starts a new turn; stream events addressed to the send's turn follow it there. */
  turnRedirects: Record<string, string>;
};
export const EMPTY_CHAT_VIEW: ChatViewState = Object.freeze({
  openedConversation: null, conversationLoading: false, turns: Object.freeze([] as Turn[]) as Turn[],
  running: false, stopping: false, runId: null, plan: Object.freeze([] as PlanStep[]) as PlanStep[], contract: null, contextInfo: null, elapsed: 0,
  transport: "idle",
  panel: EMPTY_TASK_PANEL,
  reviewTarget: null, reviewNotice: "", closedPreviewRunId: null,
  routingChecking: false, routingOffer: null,
  turnRedirects: Object.freeze({}) as Record<string, string>,
});
export type ChatViewAction =
  | { type: "detach" }
  | { type: "loading"; loading: boolean }
  | { type: "opened"; snapshot: ConversationSnapshot; turns: Turn[] }
  | { type: "conversationCreated"; conversation: Conversation }
  | { type: "routingStarted" }
  | { type: "routingFinished"; offer: RoutingOffer | null }
  | { type: "routingCleared" }
  | { type: "runStarted"; resume: boolean }
  | { type: "botSwitched" }
  | { type: "turnAdded"; id: string; question: string; attachments: Attachment[] }
  | { type: "streamEvent"; turnId: string; conversationId: string; fallbackBotId: string; event: StreamEvent }
  | { type: "turnFailed"; turnId: string; message: string }
  | { type: "turnNotStarted"; turnId: string }
  | { type: "runFinished"; turnId?: string }
  | { type: "streamDetached" }
  | { type: "recovered"; snapshot: ConversationSnapshot; turns: Turn[] | null }
  | { type: "polled"; snapshot: ConversationSnapshot; turns: Turn[] }
  | { type: "tick"; seconds: number }
  | { type: "stopping"; stopping: boolean }
  | { type: "previewShown"; target: ReviewTarget }
  | { type: "reviewOpened"; target: ReviewTarget }
  | { type: "previewClosed"; showSession?: boolean }
  | { type: "editorLock"; locked: boolean }
  | { type: "panelTab"; tab: TaskPanelTab; runId?: string }
  | { type: "notice"; notice: string };

const samePreview = (current: ReviewTarget | null, target: ReviewTarget) => (current?.kind === "file" && target.kind === "file"
  && current.path === target.path && current.root === target.root && current.runId === target.runId && current.sha256 === target.sha256)
  || (current?.kind === "browser" && target.kind === "browser" && current.conversationId === target.conversationId && current.runId === target.runId);
/** A screenshot the run's browser saved while its live view is open: the view already shows that page and keeps showing it. */
const shownLive = (current: ReviewTarget | null, target: ReviewTarget) => current?.kind === "browser" && target.kind === "file"
  && target.runId === current.runId && isBrowserScreenshot(target.path);
const targetTurn = (state: ChatViewState, turnId: string) => state.turnRedirects[turnId] ?? turnId;
const cancelled = (run: { id: string; cancel_requested?: number | null } | undefined) => Boolean(run?.cancel_requested);
function observedRun(state: ChatViewState, snapshot: ConversationSnapshot) {
  const active = findActiveRun(snapshot.runs), same = Boolean(active && state.runId === active.id);
  const latest = active ?? snapshot.runs.at(-1);
  return { panel: latest ? observeTaskPanel(state.panel, latest.id, Boolean(active)) : state.panel, runId: active?.id ?? null, running: Boolean(active), stopping: Boolean(active && (cancelled(active) || (same && state.stopping))),
    elapsed: active && same ? state.elapsed : 0, transport: "idle" as const };
}
const mapTurn = (state: ChatViewState, turnId: string, change: (turn: Turn) => Turn): ChatViewState => {
  const target = targetTurn(state, turnId);
  return { ...state, turns: state.turns.map(turn => turn.id === target ? change(turn) : turn) };
};
const lastPart = (turn: Turn, change: (part: NonNullable<Turn["responses"]>[number]) => NonNullable<Turn["responses"]>[number]) =>
  turn.responses?.map((part, index) => index === turn.responses!.length - 1 ? change(part) : part);

/** Stream events change the turn they belong to; four of them also have effects at the call site (preview, sidebar, bot tab), which stay there. */
function applyStreamEvent(state: ChatViewState, action: Extract<ChatViewAction, { type: "streamEvent" }>): ChatViewState {
  const { event, turnId, fallbackBotId } = action;
  switch (event.type) {
    case "code_preview": case "title": case "browser_view": return state;
    case "stage": return mapTurn(state, turnId, turn => {
      // Kept twice on purpose, as lib/client/chatTurns.ts keeps it when a conversation is rebuilt from stored messages:
      // the turn's flat list is the run record, and the same step rides with the round that was speaking when it
      // started, which is what lets the transcript show it where it happened rather than in a box at the end.
      const merge = (stage: Stage): Stage => ({ ...stage, state: event.state, detail: event.detail ?? stage.detail,
        label: event.label || stage.label, icon: event.icon ?? stage.icon, attachments: event.attachments ?? stage.attachments });
      const existing = turn.stages.findIndex(stage => stage.id === event.id);
      if (existing === -1) {
        if (event.state === "done") return turn;
        const step: Stage = { ...event, botId: turn.responses?.at(-1)?.bot.id ?? fallbackBotId };
        return { ...turn, stages: [...turn.stages, step], responses: lastPart(turn, part => ({ ...part, steps: [...(part.steps ?? []), step] })) };
      }
      const stages = [...turn.stages];
      stages[existing] = merge(stages[existing]);
      return { ...turn, stages, responses: turn.responses?.map(part => part.steps?.some(step => step.id === event.id)
        ? { ...part, steps: part.steps.map(step => step.id === event.id ? merge(step) : step) } : part) };
    });
    case "thinking": return mapTurn(state, turnId, turn => ({ ...turn, thinking: turn.thinking + event.delta, responses: lastPart(turn, part => ({ ...part, thinking: part.thinking + event.delta })) }));
    case "delta": return mapTurn(state, turnId, turn => ({ ...turn, reply: turn.reply + event.text, responses: lastPart(turn, part => ({ ...part, content: part.content + event.text })) }));
    // The withdrawn round is marked, never removed. Deleting it was the answer disappearing from under the reader
    // mid-sentence; now it folds up with the reason and the replacement is written below it.
    case "replace_reply": return mapTurn(state, turnId, turn => ({ ...turn, reply: event.text,
      responses: turn.responses?.map(part => part.id === event.rejectedMessageId && part.content.trim()
        ? { ...part, withdrawn: event.reason || "Withdrawn during the run" } : part)
        .filter(part => part.id !== event.rejectedMessageId || part.content.trim()) }));
    // Keep the original text; only an explicitly linked complete candidate can supersede it.
    case "correction": return mapTurn(state, turnId, turn => ({ ...turn,
      responses: turn.responses?.map(part => part.id === event.messageId ? { ...part, corrected: event.reason,
        ...(event.reviewCorrection ? { reviewCorrection: event.reviewCorrection } : {}) } : part) }));
    case "answer_revision": return mapTurn(state, turnId, turn => ({ ...turn,
      responses: turn.responses?.map(part => part.id === event.messageId ? { ...part, reviewRevision: event.reviewRevision } : part) }));
    case "speaker": return mapTurn(state, turnId, turn => ({ ...turn, responses: [...(turn.responses ?? []), { id: event.messageId, bot: event.bot, content: "", thinking: "" }] }));
    // A frame without its payload is dropped, not thrown: the reducer runs inside render, beyond the SSE loop's try/catch.
    case "handoff": {
      if (!event.handoff) return state;
      const decorated = mapTurn(state, turnId, turn => ({ ...turn, responses: turn.responses?.map(part => part.id === event.messageId ? { ...part, handoff: event.handoff } : part) }));
      const current = state.openedConversation;
      return current?.id === action.conversationId
        ? { ...decorated, openedConversation: { ...current, bot_id: event.handoff.to.id, handoffBotIds: [...new Set([...(current.handoffBotIds ?? []), event.handoff.from.id])] } }
        : decorated;
    }
    case "user_message": {
      const previous = targetTurn(state, turnId), id = `turn-${event.messageId}`;
      if (state.turns.some(turn => turn.id === id)) return state;
      return { ...state, turns: [...state.turns.map(turn => turn.id === previous ? { ...turn, done: true } : turn), newTurn(id, event.content, [])], turnRedirects: { ...state.turnRedirects, [turnId]: id } };
    }
    // Where the sent attachments were saved in the workspace; the chips of the turn are matched by the ids the composer sent.
    case "attachment_files": {
      if (!Array.isArray(event.files)) return state;
      const saved = new Map(event.files.map(file => [file.id, file])), target = targetTurn(state, turnId);
      if (!state.turns.some(turn => turn.id === target && turn.attachments.some(item => saved.has(item.id)))) return state;
      return mapTurn(state, turnId, turn => ({ ...turn, attachments: turn.attachments.map(item => {
        const file = saved.get(item.id);
        return file ? { ...item, ...(file.path ? { path: file.path } : {}), ...(file.error ? { saveError: file.error } : {}) } : item;
      }) }));
    }
    case "stats": return mapTurn(state, turnId, turn => ({ ...turn, stats: event.stats }));
    case "run": if (!event.run) return state; return { ...mapTurn(state, turnId, turn => ({ ...turn, run: event.run, done: event.run.status !== "running" })), runId: event.run.id, panel: observeTaskPanel(state.panel, event.run.id, event.run.status === "running"),
      running: event.run.status === "running", stopping: event.run.status === "running" && (cancelled(event.run) || (state.runId === event.run.id && state.stopping)) };
    case "plan": return { ...state, plan: event.steps };
    case "contract": return { ...state, contract: event.contract };
    case "context": return { ...state, contextInfo: event };
    case "error": return mapTurn(state, turnId, turn => ({ ...turn, error: event.message }));
    case "done": return mapTurn(state, turnId, turn => ({ ...turn, done: true }));
    // The roster is not part of a conversation's view; the page reloads it when this arrives.
    case "bots": return state;
    default: { const never: never = event; return never; }
  }
}

export function chatViewReducer(state: ChatViewState, action: ChatViewAction): ChatViewState {
  switch (action.type) {
    case "detach": return EMPTY_CHAT_VIEW;
    case "loading": return { ...state, conversationLoading: action.loading };
    case "opened": {
      return { ...state, openedConversation: action.snapshot.conversation, turns: action.turns, turnRedirects: {}, plan: action.snapshot.plan ?? [], contract: action.snapshot.contract ?? null, contextInfo: null,
        ...observedRun(state, action.snapshot) };
    }
    case "conversationCreated": return { ...state, openedConversation: action.conversation };
    case "routingStarted": return { ...state, routingChecking: true };
    case "routingFinished": return { ...state, routingChecking: false, routingOffer: action.offer };
    case "routingCleared": return { ...state, routingOffer: null };
    // A fresh request clears the previous task's plan and contract; Continue keeps them.
    case "runStarted": return { ...state, panel: startTaskPanel(state.panel), reviewTarget: null, closedPreviewRunId: null, running: true, stopping: false, runId: null, transport: "streaming", ...(action.resume ? {} : { contract: null, plan: [] }) };
    // Switching to the recipient bot mid-send: only the turns and the preview leave; the run and its abort controller stay alive.
    case "botSwitched": return { ...state, turns: [], reviewTarget: null };
    case "turnAdded": return { ...state, turns: [...state.turns, newTurn(action.id, action.question, action.attachments)], running: true };
    case "streamEvent": return applyStreamEvent(state, action);
    case "turnFailed": return mapTurn(state, action.turnId, turn => ({ ...turn, error: action.message, done: true }));
    // A refused concurrent send never created a run. Keep its draft in the composer, not a fake failed task.
    case "turnNotStarted": return { ...state, turns: state.turns.filter(turn => turn.id !== action.turnId || turn.run) };
    case "runFinished": {
      const finished = { ...state, running: false, stopping: false, elapsed: 0, transport: "idle" as const };
      return action.turnId ? mapTurn(finished, action.turnId, turn => ({ ...turn, done: true })) : finished;
    }
    case "streamDetached": return { ...state, transport: "reconnecting" };
    // A dropped observer connection also refreshes durable ownership/team metadata.
    case "recovered": {
      return { ...state, openedConversation: keepIfEqual(state.openedConversation, action.snapshot.conversation), ...(action.turns ? { turns: reconcileTurns(state.turns, action.turns) } : {}), ...observedRun(state, action.snapshot) };
    }
    // The snapshot owns the active run identity; Stop must never target an older observed attempt.
    // An unchanged snapshot returns the same state, so a poll that finds nothing new renders nothing.
    case "polled": {
      const turns = reconcileTurns(state.turns, action.turns), openedConversation = keepIfEqual(state.openedConversation, action.snapshot.conversation);
      const plan = keepIfEqual(state.plan, action.snapshot.plan ?? []), contract = keepIfEqual(state.contract, action.snapshot.contract ?? null);
      const unchanged = turns === state.turns && openedConversation === state.openedConversation && plan === state.plan && contract === state.contract;
      const polled = unchanged ? state : { ...state, openedConversation, turns, plan, contract };
      const observed = observedRun(state, action.snapshot);
      return Object.entries(observed).every(([key, value]) => state[key as keyof ChatViewState] === value) ? polled : { ...polled, ...observed };
    }
    case "tick": { const elapsed = state.running ? action.seconds : 0; return elapsed === state.elapsed ? state : { ...state, elapsed }; }
    case "stopping": return { ...state, stopping: action.stopping };
    // An automatic preview never reopens the run the user closed, and an identical file target or live view keeps its
    // reference so the panel does not refetch; the run's own browser screenshots leave its live view in place.
    case "previewShown":
      if (action.target.kind !== "snippet" && action.target.runId === state.closedPreviewRunId) {
        const cached = action.target.kind === "browser" ? state.panel.browser : state.panel.code;
        return samePreview(cached, action.target) ? state : { ...state, panel: previewTaskPanel(state.panel, action.target, false) };
      }
      return samePreview(state.reviewTarget, action.target) || shownLive(state.reviewTarget, action.target) ? state : { ...state, reviewTarget: action.target, panel: previewTaskPanel(state.panel, action.target, false) };
    case "reviewOpened": return { ...state, panel: previewTaskPanel(state.panel, action.target, true), reviewTarget: action.target, closedPreviewRunId: null, reviewNotice: "" };
    case "previewClosed": return {
      ...state, panel: closeTaskPanel(state.panel, action.showSession),
      closedPreviewRunId: state.reviewTarget && state.reviewTarget.kind !== "snippet" ? state.reviewTarget.runId || null : state.closedPreviewRunId,
      reviewTarget: null,
    };
    // An edit is the user's own work in the panel, also in one that opened by itself for a saved chat's document. From
    // then on the panel counts as asked for: a window that gets too small for both shows it in the chat's place
    // (panelShown), where a panel nobody asked for leaves the screen, and its editor would drop the unsaved text.
    case "editorLock": return { ...state, panel: { ...state.panel, locked: action.locked, ...(action.locked ? { manual: "panel" as const } : {}) } };
    case "panelTab": return {
      ...state, closedPreviewRunId: null, reviewNotice: "",
      panel: { ...state.panel, open: true, dismissed: false, manual: "panel", tab: action.tab, runId: action.runId ?? state.panel.runId },
    };
    case "notice": return { ...state, reviewNotice: action.notice };
    default: { const never: never = action; return never; }
  }
}
