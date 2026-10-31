"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { ICONS, type IconName } from "@/lib/icons";
import { cancelChatCommand, chatCommand, ChatCommandRejected, createPendingChatCommands, observeConversation, recoverChatCommand, recoverQueuedCommand, submitChatCommand } from "@/lib/conversationClient";
import { artifactFromRun, findActiveRun, previewTarget, snapshotPreview, toTurns, type ConversationSnapshot, type Turn } from "@/lib/chatTurns";
import { keepIfEqual } from "@/lib/deepEqual";
import { chatViewReducer, EMPTY_CHAT_VIEW } from "@/lib/chatView";
import { needsRoutingConfirmation, routingDecisionGate, type RoutingDecision } from "@/lib/routingConfirmation";
import RoutingConfirmation, { type RoutingProposal } from "./RoutingConfirmation";
import RoutingProgress from "./RoutingProgress";
import TaskModelAdvice from "./TaskModelAdvice";
import { createRunStopIntents, mayAutoSendFollowUp, requestRunStop, type RunStopIntent } from "@/lib/runStop";
import { consumeSentDraft, restoreUnsentDraft, retainQueuedMessages } from "@/lib/composerDraft";
import { useComposerDrafts } from "./useComposerDrafts";
import { CONTINUE_PROMPT, isContinuePrompt } from "@/lib/continuePrompt";
import { stopSpeaking } from "./speakPlayer";
import { useStreamingReadAloud } from "./useStreamingReadAloud";
import TasksPanel from "./TasksPanel";
import BotAvatar from "./BotAvatar";
import BotSettings from "./BotSettings";
import BotMenu from "./BotMenu";
import { DEFAULT_BOT, type BotProfile, type BotIdentity } from "@/lib/botTypes";
import AgentSettings from "./AgentSettings";
import ApprovalMode from "./ApprovalMode";
import CodingWorkerActivity from "./CodingWorkerActivity";
import Dictation from "./Dictation";
import { useDialogFocus } from "./useDialogFocus";
import { chatDeleteQuery, deferredDeletes, serverHolds, UNDO_HOLD_RENEW_MS, type ChatDeleteChoice } from "@/lib/undoableDelete";
import { createDeletionCleanupWatcher } from "@/lib/deletionCleanupClient";
import { ATTACHMENT_ACCEPT } from "@/lib/attachmentTypes";
import AgentProfile from "./AgentProfile";
import ChatExportButton from "./ChatExportButton";
import TeamActivity from "./TeamActivity";
import { botActivity } from "@/lib/botActivity";
import ModelPicker from "./ModelPicker";
import ScreenShare, { type ScreenShareHandle } from "./ScreenShare";
import ResizableChatLayout from "./ResizableChatLayout";
import ResizableReviewLayout from "./ResizableReviewLayout";
import TaskPanel from "./TaskPanel";
import type { TaskPanelTab } from "@/lib/taskPanelState";
import WorkspaceBrowser from "./WorkspaceBrowser";
import RunReceiptView from "./RunReceiptView";
import DeleteConversationRecovery, { type DeleteRecovery } from "./DeleteConversationRecovery";
import LocalModelsPage, { type LocalView } from "./LocalModelsPage";
import ToolApproval from "./ToolApproval";
import type { OfflineModel as LocalModel } from "@/lib/offlineModels";
import TurnResponses, { replyLanguage, StepRows } from "./TurnResponses";
import { botConversationTurns, handoffTakeoverIndex } from "@/lib/botConversationView";
import { CodeReviewContext, CopyCodeButton, type ReviewTarget } from "./CodeReview";
import { BrowserViewButton } from "./BrowserView";
import { browserTargetForRun } from "@/lib/browserViewTarget";
import { loadConversationList } from "@/lib/conversationList";
import { useStickToBottom } from "./useStickToBottom";
import ChatSearch, { type ChatSearchResult } from "./ChatSearch";
import type {
  Attachment,
  BrowserViewTarget,
  Conversation,
  EndpointModels,
  ConnectionSettings,
  StreamEvent,
} from "@/lib/types";

/** endpoint id and model id, as one value so a <select> can carry it. */
type Choice = { endpoint: string; model: string };
type CodingPair = { orchestratorBotId: string; workerBotId: string };

// One array for every composer with nothing attached. `?? []` would be a new array each render, and `send`
// depends on it, so the whole send path - and the memoised turns hanging off it - rebuilt on every keystroke.
const NO_ATTACHMENTS: Attachment[] = [];
const CHOICE_KEY = "spark-chat.choice";

/** JSON rather than a delimiter: model ids are free to contain anything. */
const encodeChoice = (choice: Choice) => JSON.stringify(choice);

function decodeChoice(raw: string | null): Choice | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Choice>;
    return parsed.endpoint && parsed.model
      ? { endpoint: parsed.endpoint, model: parsed.model }
      : null;
  } catch {
    // An older, differently encoded value. Fall back to the first model.
    return null;
  }
}

function Glyph({ name }: { name?: string }) {
  const path = ICONS[(name ?? "search") as IconName] ?? ICONS.search;
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
}

function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

/** One thing the assistant can actually reach, with its current state. */

type LocalServer = {
  supportsImages?: boolean;
  running: boolean;
  occupied?: boolean;
  ours: boolean;
  pid: number | null;
  port: number;
  model: string | null;
  baseUrl: string;
  loading: string | null;
  error: string | null;
  restoring?: boolean;
  /** The running server's window per slot, as its /props reports it. */
  contextTokens?: number;
};

type ModelCatalog = { endpoints: EndpointModels[]; savedChoice?: Choice | null };
type LocalSnapshot = { models?: LocalModel[]; server: LocalServer; connection?: ConnectionSettings["endpoints"][number] };

const gb = (bytes: number) => `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GiB`;

/** Where the agent writes and runs things. */
type Workspace = { root: string; files: number; canBrowse: boolean };

/** Just the last part of a path, for a button that has no room for the rest. */
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Two spellings of one folder: separators and, on Windows, letter case are not a difference. */
const samePath = (left: string, right: string) => {
  const shape = (value: string) => value.replace(/[\\/]+$/, "").split(/[\\/]+/).join("/");
  return shape(left).localeCompare(shape(right), undefined, { sensitivity: "accent" }) === 0;
};

function AttachmentChips({ items, onRemove }: { items: Attachment[]; onRemove?: (id: string) => void; root?: string }) {
  if (!items.length) return null;
  return (
    <ul className="sp-chips">
      {items.map((item) => (
        <li key={item.id} className="sp-chip">
          <Glyph name={item.kind === "image" ? "photo" : "docs"} />
          <span>{item.name}</span>
          {item.note && <em>{item.note}</em>}
          {item.path && <small className="sp-chip-path">{item.path}</small>}
          {!item.path && item.saveError && <small className="sp-chip-path" data-tone="warning">not saved to workspace · {item.saveError}</small>}
          {onRemove && (
            <button type="button" onClick={() => onRemove(item.id)} aria-label={`Remove ${item.name}`}>
              &times;
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Continue's message is the app's English sentence, not something the user said: a small marker stands in for it, and a
 * reviewer's brief stays one click away. The model still receives the full text.
 */
function ContinuedMarker({ text }: { text: string }) {
  if (text === CONTINUE_PROMPT) return <p className="sp-said sp-continued">Continued</p>;
  return <details className="sp-said sp-continued"><summary>Continued · addressing the review</summary><p>{text}</p></details>;
}

/** A chat on its way out (lib/undoableDelete.ts): wasActive reopens it on Undo; backups takes it out of the daily copies too. */
type PendingChatDelete = { id: string; title: string; forget: boolean; backups: boolean; wasActive: boolean };

type ChatTurnProps = {
  turn: Turn; bot: BotProfile; historical: boolean; canContinue: boolean;
  coding?: CodingPair;
  plan?: { step: string; status: string }[]; objective?: string;
  onOpenBot: (botId: string) => void; onReviewFile: (target: ReviewTarget) => void; onOpenConversation: (id: string) => void; onContinue: (brief?: string) => void;
  /** The latest finished exchange only: take it back and send it again, edited or as it was (lib/turnRewind.ts). */
  onEdit?: (turn: Turn) => void; onRegenerate?: (turn: Turn) => void;
};

/**
 * One exchange of the chat, memoised with stable props. The page renders on every poll, keystroke and run-clock
 * tick; a long chat must not render with it, because each reply is markdown with highlighted code (0.35-0.42 s for
 * 40 long turns, scripts/ui-scroll-perf.mjs). A turn renders again only when the reducer gives it a new object.
 */
const ChatTurn = memo(function ChatTurn({ turn, bot, historical, canContinue, coding: liveCoding, plan, objective, onOpenBot, onReviewFile, onOpenConversation, onContinue, onEdit, onRegenerate, searchMessageId }: ChatTurnProps & { searchMessageId?: string }) {
  const parts = useMemo(() => turn.responses?.length ? turn.responses : [{ id: turn.id, bot, content: turn.reply, thinking: turn.thinking }],
    [turn.responses, turn.id, turn.reply, turn.thinking, bot]);
  const coding = turn.run?.coding ?? liveCoding;
  return <article className="sp-turn">
    {turn.question && <div className="sp-prompt" data-message-id={turn.questionMessageId} data-search-match={Boolean(searchMessageId && turn.questionMessageId === searchMessageId) || undefined}
      tabIndex={searchMessageId && turn.questionMessageId === searchMessageId ? -1 : undefined}>{isContinuePrompt(turn.question) ? <ContinuedMarker text={turn.question} />
        : <><p className="sp-said" lang={replyLanguage(turn.question)}>{turn.question}</p><div className="sp-message-actions"><CopyCodeButton content={turn.question} label="Copy prompt" iconOnly />{onEdit && <button type="button" className="sp-copy-icon" aria-label="Edit and resend" onClick={() => onEdit(turn)}><Glyph name="pencil" /></button>}</div></>}</div>}
    <AttachmentChips items={turn.attachments} root={turn.run?.workspace} />
    <TurnResponses parts={parts} done={turn.done || historical} compact onOpenBot={onOpenBot} run={turn.run} searchMessageId={searchMessageId} />
    {historical && <details className="sp-receipt"><summary>Details</summary><TurnResponses parts={parts} done preserveUpdates onOpenBot={onOpenBot} run={turn.run} /><StepRows steps={turn.stages} /></details>}
    {!turn.done && !historical && <p className="sp-compact-activity" role="status">{turn.stages.slice().reverse().find(stage => stage.state === "active")?.label || "Working…"}</p>}
    {onRegenerate && <div className="sp-message-actions sp-regenerate"><button type="button" onClick={() => onRegenerate(turn)}><span aria-hidden="true">↻ </span>Regenerate</button></div>}

    {!historical && <RunReceiptView onReviewFile={onReviewFile} onOpenConversation={onOpenConversation} run={turn.run} stats={turn.stats} error={turn.error} steps={turn.stages.length} stages={turn.stages}
      activity={<section className="sp-detailed-activity" aria-label="Detailed task activity">
        {!!plan?.length && <><h4>Plan</h4><ol>{plan.map((step, index) => <li key={index} data-status={step.status}>{step.step}</li>)}</ol></>}
        {objective && <p>{objective}</p>}
        <h4>Conversation activity</h4>
        {coding && turn.run ? <CodingWorkerActivity run={turn.run} parts={parts} running={!turn.done} workerId={coding.workerBotId} onOpenConversation={onOpenConversation} onOpenBot={onOpenBot} />
          : <TurnResponses parts={parts} done={turn.done} preserveUpdates onOpenBot={onOpenBot} run={turn.run} />}
      </section>}
      onContinue={canContinue ? onContinue : undefined} />}
  </article>;
});

export default function Home() {
  const [bots, setBots] = useState<BotProfile[]>([DEFAULT_BOT]);
  // Bumped when a run creates a bot, so the roster is read again instead of waiting for the next start.
  const [botRevision, setBotRevision] = useState(0);
  const [activeBotId, setActiveBotId] = useState("spark");
  const activeBot = bots.find(bot => bot.id === activeBotId) ?? DEFAULT_BOT;
  const [botEditor, setBotEditor] = useState<BotProfile | "new" | null>(null);
  const [botSaving, setBotSaving] = useState(false);
  const [taskToEdit, setTaskToEdit] = useState<string | undefined>();
  /** Confirm learned memories and the narrower scope of deleting a worker chat. */
  const [chatToDelete, setChatToDelete] = useState<{ id: string; title: string; memories: number; keys: string[]; worker?: boolean } | null>(null);
  const [forgetToo, setForgetToo] = useState(false);
  const [backupsToo, setBackupsToo] = useState(false);
  const [deleteRecovery, setDeleteRecovery] = useState<DeleteRecovery | null>(null);
  const lastBotChats = useRef<Record<string, string>>({});
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const conversationListRevision = useRef(0);
  const [activeId, setActiveIdState] = useState<string | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const screenShare = useRef<ScreenShareHandle>(null);
  const setActiveId = useCallback((id: string | null) => {
    activeIdRef.current = id; setActiveIdState(id);
  }, []);
  // Everything that must vanish together when the user leaves a conversation
  // lives in one reducer (lib/chatView.ts); detachView dispatches a single reset.
  // The race guards below stay refs checked at the call sites.
  const [view, dispatch] = useReducer(chatViewReducer, EMPTY_CHAT_VIEW);
  const { openedConversation, conversationLoading, turns, running, stopping, runId, plan, contract, contextInfo, panel, reviewNotice, routingChecking } = view;
  const currentConversation = openedConversation?.id === activeId ? openedConversation : conversations.find(item => item.id === activeId);
  const conversationOwner = currentConversation?.bot_id || activeBotId;
  const historicalBotView = Boolean(activeId && conversationOwner !== activeBotId);
  const delegation = (openedConversation?.id === activeId ? openedConversation : conversations.find(item => item.id === activeId))?.delegation;
  const [composers, setComposers, restoreCommandDraft, draftWarning] = useComposerDrafts("main");
  const composerKey = activeId ?? `new-chat:${activeBotId}`;
  const hostedCoding = currentConversation?.coding;
  // An ordinary explanation can be the latest turn without ending this chat's earlier coding work.
  // Reuse only a persisted team from this exact conversation when the router chooses to continue it.
  const conversationCoding = useMemo(() => hostedCoding ?? turns.slice().reverse().find(turn => turn.run?.conversation_id === activeId && turn.run.coding)?.run?.coding,
    [activeId, hostedCoding, turns]);
  // A new ordinary request can start before the conversation snapshot loses its previous coding team.
  // Track the submitted mode until that snapshot catches up; Continue still uses the saved task's team.
  const [submittedCoding, setSubmittedCoding] = useState<{ conversationId: string; pair: CodingPair | null } | null>(null);
  const displayedCoding = submittedCoding?.conversationId === activeId ? submittedCoding.pair : hostedCoding;
  const [codingRoutingNotice, setCodingRoutingNotice] = useState("");
  const [routingProposal, setRoutingProposal] = useState<RoutingProposal | null>(null);
  const routingDecision = useRef<ReturnType<typeof routingDecisionGate> | null>(null);
  const decideRouting = useCallback((decision: RoutingDecision) => { routingDecision.current?.choose(decision); }, []);
  const routingBusy = routingChecking || routingProposal !== null;
  const shownCodingTeam = displayedCoding;
  const shownCodingWorker = bots.find(bot => bot.id === shownCodingTeam?.workerBotId)?.name || "Worker";
  const shownCodingReviewer = bots.find(bot => bot.id === shownCodingTeam?.orchestratorBotId)?.name || "Orchestrator";
  const draft = composers[composerKey]?.text ?? "";
  const pending = composers[composerKey]?.attachments ?? NO_ATTACHMENTS;
  const setDraft = useCallback((text: string) => setComposers(current => ({ ...current,
    [composerKey]: { ...current[composerKey], text, attachments: current[composerKey]?.attachments ?? [] } })), [composerKey]);
  const setPending = useCallback((value: React.SetStateAction<Attachment[]>) => setComposers(current => ({ ...current,
    [composerKey]: { ...current[composerKey], text: current[composerKey]?.text ?? "", attachments: typeof value === "function" ? value(current[composerKey]?.attachments ?? []) : value } })), [composerKey]);
  const [uploading, setUploading] = useState(false);
  const uploadsInFlight = useRef(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  /** How far taking a deleted chat out of the backups is, which the server does after the deletion (lib/dbBackup.ts). */
  const [backupNote, setBackupNote] = useState<string | null>(null);
  const cleanupWatcher = useRef(createDeletionCleanupWatcher()).current;
  useEffect(() => () => cleanupWatcher.cancel(), [cleanupWatcher]);
  /** Messages typed while the agent works (lib/steering.ts): shown above the composer until the agent takes them. */
  const [queues, setQueues] = useState<Record<string, { id: string; content: string }[]>>({});
  const queued = (activeId && queues[activeId]) || [];
  const setQueued = useCallback((value: React.SetStateAction<{ id: string; content: string }[]>) => {
    if (!activeId) return;
    setQueues(current => ({ ...current, [activeId]: typeof value === "function" ? value(current[activeId] ?? []) : value }));
  }, [activeId]);
  const [followUp, setFollowUp] = useState<{ conversationId: string; text: string; items: { id: string; content: string }[]; stopIntent: RunStopIntent } | null>(null);
  const stopIntents = useRef(createRunStopIntents()).current;
  const [agentSettingsOpen, setAgentSettingsOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [searchTarget, setSearchTarget] = useState<{ conversationId: string; messageId: string; navigation: number } | null>(null);
  const searchFocused = useRef<typeof searchTarget>(null);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const catalogRequest = useRef<AbortController | null>(null);
  const localReadRevision = useRef(0);
  const localStatusKey = useRef<string | null>(null);
  const streamingRef = useRef(false);
  const [endpoints, setEndpoints] = useState<EndpointModels[] | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const modelSaveRef = useRef<Promise<void>>(Promise.resolve());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameSaving, setRenameSaving] = useState(false);
  const [localModels, setLocalModels] = useState<LocalModel[]>([]);
  const [localServer, setLocalServer] = useState<LocalServer | null>(null);
  const localServerRef = useRef<LocalServer | null>(null);
  const [localConnection, setLocalConnection] = useState<ConnectionSettings["endpoints"][number] | null>(null);
  const [localBusy, setLocalBusy] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localRefreshing, setLocalRefreshing] = useState(false);
  const [localScanError, setLocalScanError] = useState<string | null>(null);
  /** The installed list was read at least once, so an empty one means nothing is installed. */
  const [localScanned, setLocalScanned] = useState(false);
  /** Settings > Local models view the user picked; it survives switching Settings sections. */
  const [localView, setLocalView] = useState<LocalView | null>(null);
  const [settingsSection, setSettingsSection] = useState<{ id: string } | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<LocalModel | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [workspaceBrowserOpen, setWorkspaceBrowserOpen] = useState(false);
  // The run whose browser opened a page (its stream's browser_view, or found while observing it): the top bar's
  // "Agent browser" brings its live view back. The observer shows a run's view once per opening of the chat.
  const [browserRun, setBrowserRun] = useState<BrowserViewTarget | null>(null);
  const browserSeen = useRef<{ runId: string; navigation: number } | null>(null);
  const reviewLocked = useRef(false);
  const onEditLockChange = useCallback((locked: boolean) => { reviewLocked.current = locked; dispatch({ type: "editorLock", locked }); if (!locked) dispatch({ type: "notice", notice: "" }); }, []);
  const canLeaveEditor = useCallback(() => {
    if (!reviewLocked.current) return true;
    dispatch({ type: "notice", notice: "Save or cancel editing before closing this file or changing views. Your edits are still here." }); return false;
  }, []);
  // Settings with unsaved edits is not closed under them by a chat, a new chat, Tasks or a file: it asks to save or
  // discard them first (leaveAsked), and the click is repeated after. A key typed there used to vanish this way.
  const settingsDirty = useRef(false);
  const [settingsLeaveAsked, setSettingsLeaveAsked] = useState(0);
  const onSettingsDirty = useCallback((dirty: boolean) => { settingsDirty.current = dirty; }, []);
  const canLeaveSettings = useCallback(() => {
    if (!settingsDirty.current) return true;
    setSettingsLeaveAsked(value => value + 1); return false;
  }, []);
  const openChatSearch = useCallback(() => {
    if (routingBusy || botSaving || (running && !runId) || !canLeaveEditor()) return;
    setChatSearchOpen(true);
  }, [routingBusy, botSaving, running, runId, canLeaveEditor]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k" || event.isComposing) return;
      if (document.querySelector("dialog[open], [role='dialog']")) return;
      event.preventDefault(); openChatSearch();
    };
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [openChatSearch]);
  // The reducer refuses the run the user closed and keeps an identical file target's reference.
  const showAutomaticReview = useCallback((target: ReviewTarget) => { if (reviewLocked.current) return; dispatch({ type: "previewShown", target }); }, []);
  const reviewOpener = useRef<HTMLElement | null>(null);
  const routingRequest = useRef<AbortController | null>(null);
  const cancelRouting = useCallback(() => {
    const pending = routingRequest.current;
    routingRequest.current = null;
    pending?.abort();
    dispatch({ type: "routingFinished", offer: null });
    setCodingRoutingNotice("Routing cancelled. Your message is still in the composer.");
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);
  const navigationRef = useRef(0);
  const [workspaceDraft, setWorkspaceDraft] = useState("");
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const commandInbox = useMemo(() => createPendingChatCommands(), []);
  const submittedCommand = useRef<ReturnType<typeof chatCommand> | null>(null);
  const pendingStopCommand = activeId ? commandInbox.get(activeId) ?? (submittedCommand.current?.conversationId === activeId ? submittedCommand.current : null) : null;
  const pendingRunStop = activeId ? stopIntents.pending(activeId)[0] : undefined;
  const showStop = running || Boolean(activeId && commandInbox.get(activeId)) || Boolean(pendingRunStop);
  const queueInbox = useMemo(() => createPendingChatCommands(undefined, "spark.pending-queue-commands.v1"), []);
  const [queueRevision, setQueueRevision] = useState(0);
  const stick = useStickToBottom(running);
  const jumpToLatest = stick.jump;
  const chatContentRef = stick.contentRef, pauseFollowing = stick.pause;
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const openReview = useCallback((target: ReviewTarget) => {
    if (!canLeaveEditor() || !canLeaveSettings()) return;
    reviewOpener.current = document.activeElement as HTMLElement | null;
    dispatch({ type: "reviewOpened", target }); setAgentSettingsOpen(false);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.sp-task-panel [role="tab"][aria-selected="true"]')?.focus());
  }, [canLeaveEditor, canLeaveSettings]);
  const selectPanelTab = useCallback((tab: TaskPanelTab) => {
    if (!canLeaveEditor()) return false;
    dispatch({ type: "panelTab", tab }); return true;
  }, [canLeaveEditor]);
  const closeReview = useCallback(() => {
    if (!canLeaveEditor()) return;
    dispatch({ type: "previewClosed" });
    requestAnimationFrame(() => {
      const opener = reviewOpener.current;
      if (opener?.isConnected && opener !== document.body && !opener.closest("[hidden]")) opener.focus();
      else inputRef.current?.focus();
    });
  }, [canLeaveEditor]);
  useEffect(() => {
    const node = inputRef.current;
    if (node) { node.style.height = "auto"; node.style.height = `${Math.min(node.scrollHeight, 200)}px`; }
  }, [draft, activeId, agentSettingsOpen]);

  // Following the newest line while the agent writes lives in useStickToBottom.

  useEffect(() => () => { abortRef.current?.abort(); routingRequest.current?.abort(); }, []);

  const loadConversations = useCallback(
    () => loadConversationList(async () => {
      const response = await fetch("/api/conversations", { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load chats.");
      const data: { conversations: Conversation[] } = await response.json();
      if (!Array.isArray(data.conversations)) throw new Error("Invalid chat list.");
      return data.conversations;
    }, rows => setConversations(current => keepIfEqual(current, rows)), conversationListRevision),
    [],
  );
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/bots", { signal: controller.signal }).then(response => { if (!response.ok) throw new Error(); return response.json(); }).then(data => {
      if (controller.signal.aborted) return;
      setBots(data.bots);
      // Only the first read restores the remembered bot: a reload mid-conversation must not switch the speaker.
      if (botRevision === 0) try { const saved = localStorage.getItem("spark-chat.bot"); if (data.bots.some((bot: BotProfile) => bot.id === saved)) setActiveBotId(saved!); } catch { /* Optional UI preference. */ }
    }).catch(() => { if (!controller.signal.aborted) setUploadError("Could not load bots. Reload the app to retry."); });
    return () => controller.abort();
  }, [botRevision]);

  const rememberChoice = useCallback((picked: Choice) => {
    const raw = encodeChoice(picked);
    setChoice(picked);
    try { localStorage.setItem(CHOICE_KEY, raw); } catch { /* Server-side storage is authoritative. */ }
    // Serialize rapid selections so a slow earlier save cannot replace the last one.
    modelSaveRef.current = modelSaveRef.current.then(async () => {
      const response = await fetch("/api/model-choice", { method: "POST", headers: { "content-type": "application/json" }, body: raw, keepalive: true });
      if (!response.ok) throw new Error("The selected model could not be saved for the next session.");
    }).catch(() => { setUploadError("The model is selected, but saving it for the next session failed. Select it again to retry."); });
  }, []);
  const saveBotModel = useCallback(async (picked: Choice) => {
    setBotSaving(true);
    try {
      const response = await fetch("/api/bots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "model", id: activeBotId, ...picked }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not save this bot's model."); setBots(data.bots);
    } catch (error) { setUploadError(String(error)); } finally { setBotSaving(false); }
  }, [activeBotId]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  // A run can take a dozen rounds, and a still screen reads as a hung one.
  // Zeroing the counter moved into every reducer transition that clears `running`.
  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const timer = setInterval(() => dispatch({ type: "tick", seconds: Math.round((Date.now() - started) / 1000) }), 500);
    return () => clearInterval(timer);
  }, [running]);

  /**
   * Refresh available models without silently choosing a different provider.
   * A disappeared selection remains explicitly marked unavailable.
   */
  const refreshModels = useCallback(async (): Promise<ModelCatalog | null> => {
    catalogRequest.current?.abort();
    const controller = new AbortController();
    catalogRequest.current = controller;
    try {
        const response = await fetch("/api/models", { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Could not refresh models.");
        const data: ModelCatalog = await response.json();
        if (controller.signal.aborted) return null;
        setEndpoints(current => keepIfEqual(current, data.endpoints));

        const available = data.endpoints.flatMap((endpoint) =>
          endpoint.models.map((model) => ({ endpoint: endpoint.id, model })),
        );
        let remembered: Choice | null = null;
        try { remembered = decodeChoice(localStorage.getItem(CHOICE_KEY)); } catch { /* Storage may be disabled. */ }
        const restored = data.savedChoice || remembered || available[0] || null;
        setChoice(current => current || restored);
        if (!data.savedChoice && remembered) rememberChoice(remembered);
        return data;
    } catch { return null; } // Keep the last catalog during temporary transport failures.
  }, [rememberChoice]);

  useEffect(() => {
    // After sleep the first catalog often fails before the network is back: when a remote connection reports an error, look
    // again after 5 and 15 seconds, and whenever the window becomes visible or the machine comes back online.
    let retries: ReturnType<typeof setTimeout>[] = [];
    const remote = (baseUrl: string) => { try { return !/^(?:127\.|localhost$|\[?::1\]?$)/.test(new URL(baseUrl).hostname); } catch { return false; } };
    const refresh = async (quick = true) => {
      const data = await refreshModels();
      if (!quick || !data?.endpoints.some(endpoint => endpoint.error && remote(endpoint.baseUrl))) return;
      retries.forEach(clearTimeout);
      retries = [5000, 15000].map(delay => setTimeout(() => void refresh(false), delay));
    };
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 60000);
    const visible = () => { if (!document.hidden) void refresh(); };
    const online = () => void refresh();
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", online);
    return () => {
      clearInterval(timer); retries.forEach(clearTimeout);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", online);
      catalogRequest.current?.abort();
    };
  }, [settingsRevision, refreshModels]);

  const applyLocalSnapshot = useCallback((data: LocalSnapshot) => {
    localServerRef.current = data.server;
    setLocalServer(current => keepIfEqual(current, data.server));
    setLocalModels(current => keepIfEqual(current, (data.models ?? current).map(model => ({ ...model,
      loaded: model.loaded && model.format !== "safetensors" && data.server.ours && data.server.running && !data.server.loading && data.server.model === model.name,
    }))));
  }, []);

  const refreshLocal = useCallback(async () => {
    const revision = ++localReadRevision.current;
    setLocalRefreshing(true); setLocalScanError(null);
    try {
      const response = await fetch("/api/local-models", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not refresh local models. Try again.");
      applyLocalSnapshot(revision === localReadRevision.current ? data : { ...data, server: localServerRef.current ?? data.server });
      return data;
    } catch (error) { if (revision === localReadRevision.current) setLocalScanError((error as Error).message); return null; }
    finally { setLocalRefreshing(false); setLocalScanned(true); }
  }, [applyLocalSnapshot]);


  /**
   * Loading is minutes for a 17 GB file, so the dialog stays open and says so
   * rather than pretending the click did nothing.
   */
  const loadLocal = useCallback(
    async (model: LocalModel) => {
      setLocalBusy(model.file);
      setLocalError(null);
      ++localReadRevision.current;
      let loadedChoice: Choice | null = null;
      try {
        const response = await fetch("/api/local-models", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ file: model.file }),
        });
        const data = await response.json();
        ++localReadRevision.current;
        if (!response.ok) {
          setLocalError(data.error ?? `Loading failed with status ${response.status}.`);
        } else {
          applyLocalSnapshot(data);
          if (data.connection) setLocalConnection(data.connection);
          if (data.server?.error) setLocalError(data.server.error);
          else if (data.server?.running && !data.server.loading && data.connection && data.server.model) {
            loadedChoice = { endpoint: data.connection.id, model: data.server.model };
          }
        }
      } catch (caught) {
        setLocalError((caught as Error).message);
      } finally {
        setLocalBusy(current => current === model.file ? null : current);
        // The picker lists what each endpoint serves, which has just changed.
        void refreshLocal();
        // Only an explicit Load changes the selected model. Startup restoration
        // and status polling preserve the user's current cloud/local choice.
        if (loadedChoice) { rememberChoice(loadedChoice); void saveBotModel(loadedChoice); }
        void refreshModels();
      }
    },
    [applyLocalSnapshot, refreshLocal, refreshModels, rememberChoice, saveBotModel],
  );

  const deleteModel = async () => {
    if (!deleteCandidate) return;
    setLocalBusy("delete"); setDeleteError("");
    try {
      const response = await fetch("/api/model-library", { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({action:deleteCandidate.external ? "hide-model" : "delete-model",file:deleteCandidate.file}) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not delete model files.");
      setDeleteCandidate(null); await refreshLocal();
    } catch (error) { setDeleteError((error as Error).message); }
    finally { setLocalBusy(null); }
  };

  const stopLocal = useCallback(async () => {
    setLocalBusy("stop");
    setLocalError(null);
    ++localReadRevision.current;
    try {
      const response = await fetch("/api/local-models", { method: "DELETE" });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      ++localReadRevision.current;
      applyLocalSnapshot(data);
      setSettingsRevision(value => value + 1);
    } catch (error) {
      setLocalError((error as Error).message);
    } finally {
      setLocalBusy(null);
    }
  }, [applyLocalSnapshot]);

  const selectedEndpoint = endpoints?.find(endpoint => endpoint.id === (activeBot.endpoint || choice?.endpoint));
  const selectedLocal = Boolean(selectedEndpoint?.type === "openai" && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/)/.test(selectedEndpoint.baseUrl));
  const localLoading = Boolean(localServer?.loading);
  const watchLocal = agentSettingsOpen || selectedLocal || localLoading || Boolean(localBusy);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let pollSequence = 0;
    const poll = async () => {
      if (document.hidden) { if (watchLocal) timer = setTimeout(poll, 10000); return; }
      const revision = ++localReadRevision.current;
      const sequence = ++pollSequence;
      controller = new AbortController();
      try {
        const response = await fetch("/api/local-models?status=1", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Could not check local model status.");
        const data: LocalSnapshot = await response.json();
        if (cancelled || revision !== localReadRevision.current) return;
        applyLocalSnapshot(data);
        const key = JSON.stringify([data.server.running, data.server.ours, data.server.model, data.server.loading, data.server.error]);
        const previous = localStatusKey.current;
        localStatusKey.current = key;
        // Refresh providers only on a readiness change, never on every status poll.
        if (!data.server.loading && key !== previous && (previous !== null || data.server.ours)) {
          void refreshModels();
          if (data.server.running && data.server.ours) void refreshLocal();
        }
      } catch { /* Keep the last status while the app's local API reconnects. */ }
      finally { if (!cancelled && sequence === pollSequence && watchLocal) timer = setTimeout(poll, localLoading ? 2500 : 10000); }
    };
    void poll();
    const visible = () => { if (!document.hidden) { clearTimeout(timer); controller?.abort(); void poll(); } };
    document.addEventListener("visibilitychange", visible);
    return () => { cancelled = true; clearTimeout(timer); controller?.abort(); document.removeEventListener("visibilitychange", visible); };
  }, [watchLocal, localLoading, applyLocalSnapshot, refreshModels, refreshLocal]);
  // Reopened Settings start at the view that fits the library again (Installed, or Get models when empty).
  useEffect(() => { if (!agentSettingsOpen) { setLocalView(null); setSettingsSection(null); } }, [agentSettingsOpen]);
  // The model menu's way to Local models: opens Settings there, or switches Settings already open.
  const openLocalModels = () => { if (!canLeaveEditor()) return; setTasksOpen(false); setSettingsSection({ id: "local" }); setAgentSettingsOpen(true); void refreshLocal(); };

  const refreshWorkspace = useCallback(
    () =>
      fetch("/api/workspace")
        .then((response) => response.json())
        .then((data: Workspace) => {
          setWorkspace(data);
          setWorkspaceDraft(data.root);
          return data;
        })
        .catch(() => null),
    [],
  );

  useEffect(() => {
    void refreshWorkspace();
  }, [refreshWorkspace]);

  const saveWorkspace = useCallback(
    async (options: { browse?: boolean; folder?: string }) => {
      setWorkspaceError(null);
      try {
        const response = await fetch("/api/workspace", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(options),
        });
        const data = await response.json();
        if (!response.ok) {
          setWorkspaceError(data.error ?? `Failed with status ${response.status}.`);
          return;
        }
        setWorkspace(data);
        setWorkspaceDraft(data.root);
        if (!data.cancelled) setWorkspaceOpen(false);
      } catch (caught) {
        setWorkspaceError((caught as Error).message);
      }
    },
    [],
  );

  const chooseModel = useCallback((raw: string) => {
    const picked = decodeChoice(raw);
    if (!picked) return;
    void saveBotModel(picked);
  }, [saveBotModel]);

  const detachView = useCallback(() => {
    void screenShare.current?.stop({ reason: "chat_changed" });
    // Invalidate in-flight snapshots and stream callbacks before clearing the
    // presentation. Detaching the view does not stop a durable background run.
    navigationRef.current += 1;
    stopSpeaking();
    routingRequest.current?.abort(); routingRequest.current = null;
    setRoutingProposal(null);
    abortRef.current?.abort(); abortRef.current = null; streamingRef.current = false;
    reviewOpener.current = null;
    dispatch({ type: "detach" });
    setUploadError(null);
    setCodingRoutingNotice("");
    setSubmittedCoding(null);
    setBrowserRun(null); browserSeen.current = null;
    setSearchTarget(null); searchFocused.current = null;
    return navigationRef.current;
  }, []);

  const openConversation = useCallback(
    async (id: string, viewBotId?: string, targetMessageId?: string | null) => {
      if (!canLeaveEditor() || !canLeaveSettings()) return false;
      setAgentSettingsOpen(false);
      const navigation = detachView(); setActiveId(id); dispatch({ type: "loading", loading: true });
      try {
      const response = await fetch(`/api/conversations/${id}`, targetMessageId !== undefined ? { signal: AbortSignal.timeout(15000) } : undefined);
      if (!response.ok) throw new Error("Could not open this conversation.");
      const data: ConversationSnapshot = await response.json();
      if (navigation !== navigationRef.current) return false;
      setActiveId(id);
      // toTurns runs here, inside the try, so a malformed snapshot is still swallowed below and never throws inside the reducer.
      const loadedTurns = toTurns(data.messages, data.runs);
      const owner = data.conversation.bot_id || "spark";
      let selectedBot = viewBotId && data.conversation.handoffBotIds?.includes(viewBotId) ? viewBotId : owner;
      if (targetMessageId) {
        const candidates = [...new Set([selectedBot, owner, ...(data.conversation.handoffBotIds ?? [])])];
        const matchingBot = candidates.find(botId => botConversationTurns(loadedTurns, botId, owner).some(turn =>
          turn.questionMessageId === targetMessageId || turn.responses?.some(part => part.id === targetMessageId && part.content.trim() && !part.withdrawn)));
        if (!matchingBot) throw new Error("This message is no longer available in the chat.");
        selectedBot = matchingBot;
      }
      dispatch({ type: "opened", snapshot: data, turns: loadedTurns });
      setActiveBotId(selectedBot);
      try { localStorage.setItem("spark-chat.bot", selectedBot); } catch { /* Optional UI preference. */ }
      lastBotChats.current[selectedBot] = id;
      const browser = browserTargetForRun(data.browserView, id, findActiveRun(data.runs)?.id ?? null);
      if (browser) { setBrowserRun(browser); browserSeen.current = { runId: browser.runId, navigation }; }
      const target = browser ?? snapshotPreview(data.runs, data.codePreview);
      if (target) showAutomaticReview(target);
      setUploadError(null);
      if (targetMessageId) setSearchTarget({ conversationId: id, messageId: targetMessageId, navigation });
      else jumpToLatest();
      return true;
      } catch (error) { if (navigation === navigationRef.current) setUploadError((error as Error).message); return false; }
      finally { if (navigation === navigationRef.current) dispatch({ type: "loading", loading: false }); }
    },
    [detachView, canLeaveEditor, canLeaveSettings, showAutomaticReview, jumpToLatest, setActiveId],
  );

  const openSearchResult = async (result: ChatSearchResult): Promise<string | null> => {
    if (routingBusy || botSaving || (running && !runId)) return "Wait for the current task to start before changing chats.";
    if (!canLeaveEditor()) return "Save or cancel the file edit before opening another chat.";
    if (!canLeaveSettings()) return "Save or discard the changes in Settings before opening another chat.";
    setTasksOpen(false);
    const opened = await openConversation(result.conversationId, result.botId, result.messageId);
    if (!opened) return "Could not open this result. The chat or message may have been deleted. Search again.";
    setChatSearchOpen(false);
    return null;
  };

  const newConversation = useCallback(() => {
    if (!canLeaveEditor() || !canLeaveSettings()) return;
    setAgentSettingsOpen(false);
    detachView();
    setActiveId(null);
    inputRef.current?.focus();
  }, [detachView, canLeaveEditor, canLeaveSettings, setActiveId]);
  const selectBot = (id: string) => {
    if (!canLeaveEditor() || !canLeaveSettings()) return;
    if (activeId) lastBotChats.current[activeBotId] = activeId;
    setActiveBotId(id); setTasksOpen(false); setTaskToEdit(undefined);
    try { localStorage.setItem("spark-chat.bot", id); } catch { /* Optional UI preference. */ }
    const last = lastBotChats.current[id] || conversations.find(item => item.bot_id === id || item.handoffBotIds?.includes(id))?.id;
    if (last && conversations.some(item => item.id === last)) void openConversation(last, id);
    else newConversation();
  };
  const openBotTasks = (id?: string) => {
    if (!canLeaveEditor() || !canLeaveSettings()) return;
    setTaskToEdit(id); setTasksOpen(true); setAgentSettingsOpen(false);
  };

  // "Also remove it from backups": the server rewrites them in the background once the chat is deleted, and says how
  // far it is in GET /api/backups. A note above the message box follows it; a backup it could not rewrite is said.
  const followCleanup = useCallback(async (title: string, cleanupId?: string, backupJob?: number) => {
    const prefix = `“${title}” history deleted. `;
    setBackupNote(prefix + "Related cleanup is pending…");
    const outcome = await cleanupWatcher.watch({ cleanupId, backupJob, progress: state => {
      setBackupNote(prefix + (state.error || (state.phase === "cleanup" ? "Cleaning saved history copies…"
        : state.total !== undefined ? `Removing backup copies: ${state.checked} of ${state.total} checked…` : "Removing backup copies…")));
    } });
    if (!outcome.isCurrent()) return;
    if (outcome.state === "pending") { setBackupNote(prefix + outcome.error); return; }
    if (backupJob === undefined) { setBackupNote(null); return; }
    setBackupNote(`“${title}” is out of the backups too.`);
    setTimeout(() => { if (outcome.isCurrent()) setBackupNote(null); }, 6000);
  }, [cleanupWatcher]);

  const removeConversation = useCallback(
    async (id: string, choice: ChatDeleteChoice = {}, held?: { title: string }): Promise<string | null> => {
      // A deletion held back for Undo (`held`, lib/undoableDelete.ts) is sent when its time is up, whatever is on screen
      // by then. The run and the file edit these checks are about belong to the open chat, no longer the one being
      // deleted; refused for them, the deletion was dropped without a word and the chat came back (review 2026-10-21).
      // The server still refuses a chat whose own task is running, and a held deletion says why wherever the user is.
      const guarded = !held || activeIdRef.current === id;
      const refusal = !guarded ? "" : running ? "Stop the running agent before deleting this chat."
        : !canLeaveEditor() ? "Finish or discard the file edit before deleting this chat." : "";
      if (refusal) { if (held) setUploadError(`“${held.title}” was not deleted. ${refusal}`); return refusal; }
      const navigation = navigationRef.current, report = () => Boolean(held) || navigation === navigationRef.current;
      try {
        const response = await fetch(`/api/conversations/${encodeURIComponent(id)}${chatDeleteQuery(choice)}`, { method: "DELETE" });
        const result = await response.json().catch(() => ({})) as { error?: string; code?: string; operations?: DeleteRecovery["operations"]; deletedConversationIds?: string[]; cleanup?: { pending: boolean; id: string; error?: string }; backups?: { job?: number } };
        if (!response.ok) {
          const message = typeof result.error === "string" ? result.error : "Could not delete this chat. Try again.";
          if (response.status === 409 && result.code === "unresolved_operations" && Array.isArray(result.operations) && result.operations.length) {
            if (report()) { setDeleteRecovery({ id, forget: Boolean(choice.forget), backups: Boolean(choice.backups), error: message, operations: result.operations }); setUploadError(null); }
            return null;
          }
          throw new Error(message);
        }
        setDeleteRecovery(current => current?.id === id ? null : current);
        // Deleted; its copies in the backups go in the background, followed wherever the user has gone.
        if (result.cleanup?.id || choice.backups && typeof result.backups?.job === "number") {
          void followCleanup(held?.title ?? "The chat", result.cleanup?.id, choice.backups ? result.backups?.job : undefined);
        }
        const removed = new Set([id, ...(Array.isArray(result.deletedConversationIds) ? result.deletedConversationIds.filter(value => typeof value === "string") : [])]);
        conversationListRevision.current += 1;
        setConversations(current => current.filter(item => !removed.has(item.id)));
        setComposers(current => { const next = { ...current }; for (const member of removed) delete next[member]; return next; }, false, [...removed]);
        setQueues(current => Object.fromEntries(Object.entries(current).filter(([key]) => !removed.has(key))));
        for (const botId of Object.keys(lastBotChats.current)) {
          if (removed.has(lastBotChats.current[botId])) delete lastBotChats.current[botId];
        }
        // The user can navigate while DELETE is pending. Clear only the view
        // that is actually showing the deleted chat when the response arrives.
        if (activeIdRef.current && removed.has(activeIdRef.current)) {
          detachView(); setActiveId(null);
          inputRef.current?.focus();
        }
        void loadConversations();
        return null;
      } catch (error) {
        const message = (error as Error).message;
        if (report()) setUploadError(held ? `“${held.title}” was not deleted. ${message}` : message);
        return message;
      }
    },
    [canLeaveEditor, detachView, followCleanup, loadConversations, running, setActiveId],
  );

  const commitRename = useCallback(
    async (id: string) => {
      const title = renameDraft.trim();
      if (!title || renameSaving) return;
      setRenameSaving(true);
      try {
      const response = await fetch(`/api/conversations/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title }),
      });
      if (!response.ok) throw new Error("Could not rename this chat. Try again.");
      setRenaming(null); await loadConversations();
      } catch (error) { setUploadError((error as Error).message); }
      finally { setRenameSaving(false); }
    },
    [loadConversations, renameDraft, renameSaving],
  );

  const attachFiles = useCallback(async (files: FileList | File[] | null, source?: "clipboard") => {
    if (!files?.length || delegation || conversationLoading || routingBusy) return;
    uploadsInFlight.current++;
    setUploading(true);
    setUploadError(null);

    const form = new FormData();
    for (const file of Array.from(files)) form.append("files", file);
    // A pasted picture has no real name ("image.png"); the server gives it a readable one.
    if (source) form.append("source", source);

    try {
      const response = await fetch("/api/upload", { method: "POST", body: form });
      const data: { attachments?: Attachment[]; failures?: string[]; error?: string } =
        await response.json();

      if (!response.ok) {
        setUploadError(data.error ?? `Upload failed with status ${response.status}.`);
        return;
      }
      if (data.attachments?.length) setPending((current) => [...current, ...data.attachments!]);
      if (data.failures?.length) setUploadError(data.failures.join(" "));
    } catch (caught) {
      setUploadError((caught as Error).message);
    } finally {
      setUploading(--uploadsInFlight.current > 0);
      if (fileRef.current) fileRef.current.value = "";
    }
  }, [setPending, delegation, conversationLoading, routingBusy]);

  const send = useCallback(async (override?: string, followUpText?: string, automaticFollowUp?: RunStopIntent, queuedItems?: { id: string; content: string }[]) => {
    const question = (override ?? followUpText ?? draft).trim();
    const attachments = override || followUpText !== undefined ? [] : pending;
    const queuedMessageIds = override ? [] : queuedItems?.map(item => item.id) ?? composers[composerKey]?.queuedMessageIds ?? [];
    let codingPair: CodingPair | null = null;
    let targetBot = activeBot;
    let automaticallySelected = false;
    // Local to this exact send, never reused by Continue, a draft edit, or another chat.
    let jevUsageBatch: string | undefined;
    // Retained messages remain durable until an explicit send commits them in this same chat.
    const retainFollowUp = () => {
      if (followUpText === undefined) return;
      setComposers(current => {
        return { ...current, [composerKey]: queuedItems?.length ? retainQueuedMessages(queuedItems, current[composerKey]) : restoreUnsentDraft({ text: followUpText, attachments: [] }, current[composerKey]) };
      });
    };
    if ((!question && !attachments.length) || delegation || historicalBotView || running || view.transport === "reconnecting" || (activeId && (commandInbox.get(activeId) || queueInbox.get(activeId) || stopIntents.pending(activeId).length)) || botSaving || uploading || conversationLoading || routingRequest.current) { retainFollowUp(); return; }
    if (automaticFollowUp?.stopped || !canLeaveEditor()) { retainFollowUp(); return; }
    if (!automaticFollowUp && activeId) stopIntents.userSend(activeId);
    setCodingRoutingNotice("");

    if (!override && !queuedMessageIds.length) {
      const controller = new AbortController(), navigation = navigationRef.current;
      const routingModel = activeBot.endpoint && activeBot.model ? { endpoint: activeBot.endpoint, model: activeBot.model } : choice;
      routingRequest.current = controller; dispatch({ type: "routingStarted" });
      const timeout = setTimeout(() => controller.abort(), 30000);
      try {
        const response = await fetch("/api/bots/suggest", { method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
          body: JSON.stringify({ botId: activeBotId, message: question, ...(routingModel ?? {}), hasImages: attachments.some(item => item.kind === "image"), ...(activeId ? { conversationId: activeId } : {}) }) });
        if (response.ok) {
          const data: { automatic?: boolean; suggestion?: { bot: BotIdentity; reason: string } | null; coding?: CodingPair | null; notice?: string; jevUsageBatch?: string } = await response.json();
          // A stale decision must not move a different chat, clear its draft or show a notice there.
          if (navigation !== navigationRef.current || routingRequest.current !== controller) { retainFollowUp(); return; }
          if (typeof data.jevUsageBatch === "string") jevUsageBatch = data.jevUsageBatch;
          if (data.automatic === true) {
            if (data.coding) {
              const worker = bots.find(bot => bot.id === data.coding!.workerBotId), main = bots.find(bot => bot.id === data.coding!.orchestratorBotId);
              if (worker && main) { codingPair = data.coding; targetBot = worker; automaticallySelected = true; }
              else setCodingRoutingNotice(`The selected team is no longer available; continuing with ${activeBot.name}.`);
            } else if (data.suggestion) {
              const specialist = bots.find(bot => bot.id === data.suggestion!.bot.id);
              if (specialist) { targetBot = specialist; automaticallySelected = true; }
              else setCodingRoutingNotice(`The selected specialist is no longer available; continuing with ${activeBot.name}.`);
            }
            if (data.notice) setCodingRoutingNotice(data.notice);
          } else setCodingRoutingNotice(`Automatic routing is unavailable; continuing with ${activeBot.name}.`);
        } else if (navigation === navigationRef.current && routingRequest.current === controller) {
          setCodingRoutingNotice(`Automatic routing is unavailable; continuing with ${activeBot.name}.`);
        }
      } catch { if (navigation === navigationRef.current && routingRequest.current === controller) setCodingRoutingNotice(`Automatic routing is unavailable; continuing with ${activeBot.name}.`); }
      finally { clearTimeout(timeout); }
      if (navigation !== navigationRef.current || routingRequest.current !== controller) { retainFollowUp(); return; }
      dispatch({ type: "routingFinished", offer: null });
      const continuingTeam = codingPair && conversationCoding?.workerBotId === codingPair.workerBotId && conversationCoding?.orchestratorBotId === codingPair.orchestratorBotId;
      if (!continuingTeam && needsRoutingConfirmation(activeBotId, targetBot.id, codingPair?.orchestratorBotId)) {
        const participant = (bot: BotProfile) => {
          const model = bot.endpoint && bot.model ? { endpoint: bot.endpoint, model: bot.model } : choice;
          return { bot, model: model?.model ?? "", connection: endpoints?.find(endpoint => endpoint.id === model?.endpoint)?.label ?? model?.endpoint ?? "" };
        };
        const reviewer = codingPair ? bots.find(bot => bot.id === codingPair!.orchestratorBotId) : undefined;
        const decision = routingDecisionGate(controller.signal);
        routingDecision.current = decision;
        setRoutingProposal({ current: participant(activeBot), target: participant(targetBot), ...(reviewer ? { reviewer: participant(reviewer) } : {}) });
        const answer = await decision.result;
        if (routingDecision.current === decision) { routingDecision.current = null; setRoutingProposal(null); }
        if (navigation !== navigationRef.current || routingRequest.current !== controller) { retainFollowUp(); return; }
        if (answer === "cancel") { routingRequest.current = null; retainFollowUp(); inputRef.current?.focus(); return; }
        if (answer === "stay") {
          targetBot = activeBot; codingPair = null;
          // Enforced server-side for this run, including when the declined suggestion was coding orchestration.
          automaticallySelected = true;
          setCodingRoutingNotice("");
        }
      }
      routingRequest.current = null;
    }

    if (automaticFollowUp?.stopped || !canLeaveEditor()) { retainFollowUp(); return; }

    const codingOrchestrator = codingPair ? bots.find(bot => bot.id === codingPair!.orchestratorBotId) : undefined;
    const orchestrated = Boolean(codingPair);
    const resumeMain = override && hostedCoding ? bots.find(bot => bot.id === hostedCoding.orchestratorBotId) : undefined;
    const executionBot = orchestrated ? codingOrchestrator : resumeMain ?? targetBot;
    const selectedModel = executionBot?.endpoint && executionBot.model ? { endpoint: executionBot.endpoint, model: executionBot.model } : choice;
    if (!selectedModel) { setUploadError("Choose a model for the bot before sending this task."); retainFollowUp(); return; }
    dispatch({ type: "routingCleared" });
    const switchingBot = targetBot.id !== activeBotId;
    const sameCodingTeam = conversationCoding?.workerBotId === codingPair?.workerBotId && conversationCoding?.orchestratorBotId === codingPair?.orchestratorBotId;
    const newCodingChat = orchestrated && !sameCodingTeam;
    if (switchingBot || newCodingChat) await screenShare.current?.stop({ reason: "chat_changed" });
    if (!canLeaveEditor()) { retainFollowUp(); return; }
    navigationRef.current += 1;
    stopSpeaking();
    submittedCommand.current = null;
    dispatch({ type: "runStarted", resume: Boolean(override) });
    streamingRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;

    // A conversation has to exist before the first message can be stored
    // against it.
    // A coding task gets its own worker-hosted chat even when entered in the worker's ordinary chat.
    let conversationId = switchingBot || newCodingChat ? null : activeId;
    if (!conversationId) {
      let created: Conversation | null = null;
      try {
        const response = await fetch("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal, body: JSON.stringify({ bot_id: targetBot.id, ...(jevUsageBatch ? { jevUsageBatch } : {}),
          ...(codingPair ? { codingTask: true, codingMode: "automatic", codingWorkerBotId: codingPair.workerBotId, codingSourceBotId: activeBotId, ...(activeId ? { codingSourceConversationId: activeId } : {}) } : switchingBot && activeId ? { routingSourceConversationId: activeId } : {}) }) });
        const data: { conversation?: Conversation; error?: string } = await response.json();
        if (!response.ok || !data.conversation) throw new Error(data.error || "Could not create this chat.");
        created = data.conversation;
      } catch (error) { if (abortRef.current === controller) setUploadError((error as Error).message); }
      if (!created) { if (abortRef.current === controller) { dispatch({ type: "runFinished" }); streamingRef.current = false; abortRef.current = null; } retainFollowUp(); return; }
      if (abortRef.current !== controller) { retainFollowUp(); return; }
      conversationId = created.id;
      setActiveId(created.id);
      dispatch({ type: "conversationCreated", conversation: created });
      conversationListRevision.current += 1;
      setConversations((current) => [created, ...current]);
    }

    if (switchingBot) {
      if (activeId) lastBotChats.current[activeBotId] = activeId;
      lastBotChats.current[targetBot.id] = conversationId;
      setActiveBotId(targetBot.id); dispatch({ type: "botSwitched" });
      try { localStorage.setItem("spark-chat.bot", targetBot.id); } catch { /* Optional UI preference. */ }
    }

    const turnId = `turn-${Date.now()}`;

    setSubmittedCoding({ conversationId, pair: codingPair
      ? codingPair
      : override ? hostedCoding ?? null : null });
    if (!override && followUpText === undefined) {
      setComposers(current => ({ ...current, [composerKey]: consumeSentDraft({ text: draft, attachments, queuedMessageIds }, current[composerKey]) }));
    }
    dispatch({ type: "turnAdded", id: turnId, question, attachments });
    jumpToLatest();

    // The reducer applies each event to its turn; the effects on the sidebar,
    // the bot tab and the preview panel stay here. The stage fallback bot and
    // the conversation id are deliberately the values captured when this send
    // started, not the current render.
    let streamedRunId: string | null = null;
    const apply = (event: StreamEvent) => {
      if (abortRef.current !== controller) return;
      // The reducer ignores these three (their effects are below); skipping the dispatch skips a page render per event.
      if (event.type !== "code_preview" && event.type !== "title" && event.type !== "browser_view") dispatch({ type: "streamEvent", turnId, conversationId: conversationId!, fallbackBotId: executionBot?.id ?? targetBot.id, event });
      switch (event.type) {
        case "code_preview":
          showAutomaticReview(previewTarget(event.preview));
          break;
        // The run's browser opened a page: its live view, unless the user closed the panel for this run (the reducer decides).
        case "browser_view":
          { const target = browserTargetForRun(event, conversationId, streamedRunId);
          if (target) {
            setBrowserRun(current => current?.conversationId === target.conversationId && current.runId === target.runId ? current : target);
            browserSeen.current = { runId: target.runId, navigation: navigationRef.current };
            showAutomaticReview(target);
          } }
          break;
        case "handoff":
          setConversations(current => current.map(chat => chat.id === conversationId ? { ...chat, bot_id: event.handoff.to.id, handoffBotIds: [...new Set([...(chat.handoffBotIds ?? []), event.handoff.from.id])] } : chat));
          lastBotChats.current[event.handoff.from.id] = conversationId!;
          lastBotChats.current[event.handoff.to.id] = conversationId!;
          setActiveBotId(event.handoff.to.id);
          try { localStorage.setItem("spark-chat.bot", event.handoff.to.id); } catch { /* Optional UI preference. */ }
          void loadConversations();
          break;
        case "run":
          if (event.run.conversation_id === conversationId) streamedRunId = event.run.id;
          { const target = artifactFromRun(event.run); if (target) showAutomaticReview(target); }
          break;
        case "user_message":
          setQueued(current => current.filter(item => item.id !== event.queueId));
          break;
        case "bots":
          setBotRevision((value) => value + 1);
          break;
        case "title":
          setConversations((current) =>
            current.map((item) =>
              item.id === conversationId ? { ...item, title: event.title } : item,
            ),
          );
          break;
      }
    };

    let rejectedBeforeRun = false;
    const command = chatCommand({ conversationId, resume: Boolean(override),
      ...(jevUsageBatch ? { jevUsageBatch } : {}),
      ...(orchestrated ? { codingTask: true, codingMode: "automatic" } : {}),
      ...(automaticallySelected && !orchestrated ? { keepCurrentBot: true } : {}),
      message: { content: question, attachments }, endpoint: selectedModel.endpoint, model: selectedModel.model, ...(queuedMessageIds.length ? { queuedMessageIds } : {}) });
    commandInbox.remember(command);
    submittedCommand.current = command;
    try {
      await submitChatCommand(command, { signal: controller.signal, event: apply,
        accepted: () => { commandInbox.finish(command); if (!command.cancelRequested && abortRef.current === controller) setUploadError(null); } });
    } catch (caught) {
      if (abortRef.current !== controller || controller.signal.aborted) return;
      if (caught instanceof ChatCommandRejected) {
        commandInbox.finish(command, caught.code === "command_cancelled", () => restoreCommandDraft(command));
        rejectedBeforeRun = true;
        setUploadError(caught.message);
        dispatch({ type: "turnNotStarted", turnId });
      } else {
        setUploadError("The connection was interrupted. Checking the saved task; no new task will be started.");
      }

    } finally {
      void loadConversations();
      if (abortRef.current !== controller) return;
      dispatch(rejectedBeforeRun ? { type: "runFinished", turnId } : { type: "streamDetached" });
      abortRef.current = null;
      streamingRef.current = false;
      void loadConversations();
      inputRef.current?.focus();
      // A dropped observer connection can be recovered from the durable run.
      const navigation = navigationRef.current;
      try {
        if (commandInbox.get(conversationId)) return;
        const snapshot: ConversationSnapshot = await fetch(`/api/conversations/${conversationId}`).then(response => { if (!response.ok) throw new Error("Could not refresh this chat."); return response.json(); });
        if (navigation === navigationRef.current && !abortRef.current) {
          dispatch({ type: "recovered", snapshot, turns: toTurns(snapshot.messages, snapshot.runs) });
          setSubmittedCoding(null);
          if (!rejectedBeforeRun) {
            const target = snapshotPreview(snapshot.runs, snapshot.codePreview);
            if (target) showAutomaticReview(target);
          }
        }
      } catch { /* Last rendered data is still available. */ }
    }
  }, [activeId, activeBot, activeBotId, bots, botSaving, choice, endpoints, uploading, conversationLoading, delegation, historicalBotView, draft, loadConversations, pending, running, setDraft, setPending, setQueued, jumpToLatest, setActiveId, showAutomaticReview, hostedCoding, conversationCoding, canLeaveEditor, composerKey, composers, stopIntents, view.transport, commandInbox, queueInbox]);

  // Stable handlers for the memoised turns. Continue always sends with the latest `send`, which changes per keystroke.
  const sendRef = useRef(send);
  useLayoutEffect(() => { sendRef.current = send; });
  // The receipt supplies a brief when its review is what held the run back; otherwise the usual sentence.
  const continueTask = useCallback((brief?: string) => void sendRef.current(brief || CONTINUE_PROMPT), []);

  /**
   * Edit and resend, Regenerate. The latest exchange is taken back on the server first (lib/turnRewind.ts), so neither
   * the typo nor the poor answer stays in the context of every later request, and the text then goes out as an
   * ordinary new message - routing, budget and approvals as for any other. An exchange that acted outside the chat
   * is refused there with its reason, before anybody spends time editing it.
   */
  // text: what the edit put in the box, so Cancel edit empties it only while it still says just that.
  const [editing, setEditing] = useState<{ conversationId: string; messageId: string; text: string } | null>(null);
  const rewind = useCallback(async (conversationId: string, messageId: string, check = false): Promise<{ failure: string; content: string; refused?: boolean }> => {
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, { method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ rewind: messageId, ...(check ? { check: true } : {}) }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return { failure: typeof data.error === "string" ? data.error : "The last message could not be taken back.", content: "", refused: response.status === 409 };
      if (check) return { failure: typeof data.refusal === "string" ? data.refusal : "", content: "" };
      // The taken-back turn leaves the screen before the new one arrives.
      const snapshot = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, { cache: "no-store" })
        .then(reply => reply.ok ? reply.json() as Promise<ConversationSnapshot> : null).catch(() => null);
      if (snapshot && activeIdRef.current === conversationId) dispatch({ type: "recovered", snapshot, turns: toTurns(snapshot.messages, snapshot.runs) });
      return { failure: "", content: typeof data.rewound?.content === "string" ? data.rewound.content : "" };
    } catch { return { failure: "The app did not answer. Try again.", content: "" }; }
  }, []);
  const editLast = useCallback(async (turn: Turn) => {
    const conversationId = activeIdRef.current;
    if (!conversationId || !turn.questionMessageId) return;
    const { failure } = await rewind(conversationId, turn.questionMessageId, true);
    if (failure) { setUploadError(failure); return; }
    setEditing({ conversationId, messageId: turn.questionMessageId, text: turn.question });
    setDraft(turn.question); inputRef.current?.focus();
  }, [rewind, setDraft]);
  const regenerateLast = useCallback(async (turn: Turn) => {
    const conversationId = activeIdRef.current;
    if (!conversationId || !turn.questionMessageId) return;
    setEditing(null);
    const { failure, content } = await rewind(conversationId, turn.questionMessageId);
    if (failure) { setUploadError(failure); return; }
    // The same words as a new message; sendRef, because the taken-back turn has just changed the page's state.
    if (activeIdRef.current === conversationId) void sendRef.current(undefined, content || turn.question);
  }, [rewind]);
  // Sending while editing takes the old exchange back first; a failure keeps the edited text in the box. One the server
  // refuses can never replace that exchange, so the edit ends there and the next send is an ordinary new message.
  const sendEdited = async () => {
    const target = editing;
    if (!target || target.conversationId !== activeId) { setEditing(null); return send(); }
    const { failure, refused } = await rewind(target.conversationId, target.messageId);
    if (failure) { setUploadError(failure); if (refused) setEditing(null); return; }
    setEditing(null);
    return sendRef.current();
  };
  const openBotView = useCallback((botId: string) => { const id = activeIdRef.current; if (id) void openConversation(id, botId); }, [openConversation]);
  const openConversationById = useCallback((id: string) => void openConversation(id), [openConversation]);

  /**
   * Deleting a chat does not unlearn what it taught: `agent_memories` keeps its rows and only forgets where they
   * came from, which is the point of a memory that outlives a chat - and a surprise to anybody who deleted the chat
   * to be rid of what was in it. So a chat that taught something asks first and offers to forget it too. One that
   * taught nothing goes straight away, except a worker chat: its confirmation
   * explains which history is removed and which parent records remain.
   *
   * Either way it leaves the list at once and is deleted UNDO_DELETE_MS later, with Undo until then: one click on ×
   * used to delete the chat, its runs and its undo snapshots for good (lib/undoableDelete.ts, audit 2026-10-21).
   */
  const removeRef = useRef(removeConversation);
  useLayoutEffect(() => { removeRef.current = removeConversation; });
  const [pendingDelete, setPendingDelete] = useState<PendingChatDelete | null>(null);
  /** The Undo clock is stopped: the pointer or the keyboard is on the toast (holdToast). */
  const [toastHeld, setToastHeld] = useState(false);
  const deletes = useMemo(() => deferredDeletes<PendingChatDelete>(item => removeRef.current(item.id, { forget: item.forget, backups: item.backups }, { title: item.title }), setPendingDelete), []);
  // The server knows what is held, and deletes it if the app quits within the Undo time (lib/heldDeletions.ts).
  const holdOnServer = useMemo(() => serverHolds(), []);
  useEffect(() => {
    // A window closing within the Undo time still deletes what was asked; keepalive lets the request outlive the page.
    // The desktop app refuses it from a window being torn down, and the server's hold deletes the chat instead.
    const leave = () => { const item = deletes.take(); if (item) void fetch(`/api/conversations/${encodeURIComponent(item.id)}${chatDeleteQuery(item)}`, { method: "DELETE", keepalive: true }).catch(() => {}); };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [deletes]);
  const scheduleRemove = useCallback((item: Omit<PendingChatDelete, "wasActive">) => {
    const wasActive = activeIdRef.current === item.id;
    // The chat being read leaves the screen with it, as after a deletion; Undo opens it again.
    if (wasActive) { detachView(); setActiveId(null); }
    // A new deletion's clock runs (deferredDeletes): the toast it replaces may never have heard the pointer leave.
    setToastHeld(false);
    deletes.schedule({ ...item, wasActive });
    holdOnServer(item.id, { forget: item.forget, backups: item.backups });
  }, [deletes, holdOnServer, detachView, setActiveId]);
  const undoRemove = () => { const item = deletes.undo(); if (item) holdOnServer(item.id, null); if (item?.wasActive) void openConversation(item.id); };
  // "Also remove it from backups" in the Undo toast, for every deletion: most go without a dialog (audit item 41).
  const chooseBackups = (backups: boolean) => { const item = deletes.amend(current => ({ ...current, backups })); if (item) holdOnServer(item.id, { forget: item.forget, backups: item.backups }); };
  // The Undo time stops while the pointer or the keyboard is on the toast, so its choice can be read and made: for
  // most chats it is the only place to make it (review 2026-10-21).
  const holdToast = (reason: "pointer" | "focus", on: boolean) => setToastHeld(on ? deletes.pause(reason) : deletes.resume(reason));
  useEffect(() => {
    if (!pendingDelete || !toastHeld) return;
    // The server keeps a hold for the Undo time and a little more (lib/heldDeletions.ts): told again while the clock is
    // stopped, so that quitting then still deletes the chat.
    const renew = () => holdOnServer(pendingDelete.id, { forget: pendingDelete.forget, backups: pendingDelete.backups });
    renew();
    const timer = setInterval(renew, UNDO_HOLD_RENEW_MS);
    return () => clearInterval(timer);
  }, [pendingDelete, toastHeld, holdOnServer]);
  const askToRemove = useCallback(async (id: string, title: string, worker = false) => {
    if (running || !canLeaveEditor()) return;
    let learned = { memories: 0, keys: [] as string[] };
    try {
      const response = await fetch(`/api/conversations/${id}?memories=1`, { cache: "no-store" });
      if (response.ok) learned = await response.json();
    } catch { /* Unreadable: delete as before rather than block on a count. */ }
    if (!learned.memories && !worker) { scheduleRemove({ id, title, forget: false, backups: false }); return; }
    setForgetToo(false); setBackupsToo(false);
    setChatToDelete({ id, title, memories: learned.memories, keys: learned.keys || [], worker });
  }, [running, canLeaveEditor, scheduleRemove]);

  useEffect(() => {
    const timer = setInterval(() => void loadConversations(), 2000);
    return () => clearInterval(timer);
  }, [loadConversations]);

  /** "Send now": the agent stops its current step (generation or a running tool) and continues the task with the queued messages. */
  const sendNow = useCallback(async () => {
    if (!activeId || !runId) return;
    try {
      const response = await fetch("/api/chat/queue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "interrupt", conversationId: activeId, runId }) });
      if (!response.ok) { const data = await response.json(); throw new Error(data.error || "Could not interrupt the current step."); }
    } catch (error) { setUploadError((error as Error).message); }
  }, [activeId, runId]);
  /** Enter while the agent works: the message waits on the server and the agent reads it at the start of its next step; Ctrl+Enter also interrupts that step. */
  const queueDraft = useCallback(async (now = false) => {
    const text = draft.trim();
    if (!text && now && queued.length) { void sendNow(); return; }
    if (!text || !activeId || !runId) return;
    if (queueInbox.get(activeId)) { setUploadError("Confirming your previous queued message. Its text is safe; please wait before adding another."); return; }
    const navigation = navigationRef.current, key = composerKey, sent = { text: draft, attachments: [] };
    const command = chatCommand({ action: "queue", conversationId: activeId, runId, content: text });
    queueInbox.remember(command);
    setComposers(current => ({ ...current, [key]: consumeSentDraft(sent, current[key]) }));
    try {
      const item = await recoverQueuedCommand(command);
      queueInbox.finish(command);
      if (item.state === "queued" && runningRef.current.id === activeId && runningRef.current.runId === item.runId) setQueued(current => current.some(entry => entry.id === item.id) ? current : [...current, { id: item.id, content: item.content }]);
      if (item.state === "retained") setComposers(current => ({ ...current, [key]: retainQueuedMessages([item], current[key]) }));
      if (now && item.state === "queued") void sendNow();
    } catch (error) {
      if (error instanceof ChatCommandRejected) {
        queueInbox.finish(command, false, () => restoreCommandDraft(command));
      }
      if (navigation === navigationRef.current) setUploadError(error instanceof ChatCommandRejected ? error.message : "Checking whether your queued message was saved…");
    } finally { setQueueRevision(current => current + 1); }
  }, [draft, activeId, runId, composerKey, queued.length, sendNow, setQueued, queueInbox]);
  const removeQueued = useCallback(async (id: string) => {
    if (!activeId) return;
    const item = queued.find(entry => entry.id === id);
    setQueued(current => current.filter(entry => entry.id !== id));
    try {
      const response = await fetch("/api/chat/queue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "remove", conversationId: activeId, id }) });
      const data = await response.json();
      // Already delivered: the agent has it, and the chat shows it as a new turn.
      if (response.ok && !data.removed && item) setUploadError("The agent had already taken that message.");
    } catch { /* The next sync shows what is still waiting. */ }
  }, [activeId, queued, setQueued]);

  const stop = useCallback(async () => {
    const targetRunId = runId || pendingRunStop?.runId;
    if (!activeId || stopping || delegation || (!targetRunId && !pendingStopCommand)) return;
    if (targetRunId) stopIntents.stop(activeId, targetRunId);
    stopSpeaking();
    const navigation = navigationRef.current;
    dispatch({ type: "stopping", stopping: true });
    try {
      if (targetRunId) {
        const cancellation = requestRunStop(targetRunId, () => screenShare.current?.stop());
        const observer = abortRef.current; abortRef.current = null; streamingRef.current = false; observer?.abort();
        dispatch({ type: "streamDetached" });
        await cancellation;
        stopIntents.acknowledge(activeId, targetRunId);
      }
      else if (pendingStopCommand) {
        commandInbox.cancel(pendingStopCommand);
        // Persist Stop by command ID before detaching the observer; aborting fetch alone cannot cancel acceptance.
        const cancellation = cancelChatCommand(pendingStopCommand);
        const observer = abortRef.current; abortRef.current = null; streamingRef.current = false; observer?.abort();
        try { void screenShare.current?.stop().catch(() => {}); } catch { /* Sharing cleanup cannot delay command cancellation. */ }
        dispatch({ type: "streamDetached" });
        const result = await cancellation;
        commandInbox.finish(pendingStopCommand, true, () => { if (!result.accepted) restoreCommandDraft(pendingStopCommand); });
        if (result.runId) { stopIntents.stop(activeId, result.runId); stopIntents.acknowledge(activeId, result.runId); }
        if (navigation === navigationRef.current) { setUploadError(null); dispatch({ type: "streamDetached" }); }
      }
    } catch (error) {
      if (navigation === navigationRef.current) {
        setUploadError((error as Error).message);
        dispatch({ type: "stopping", stopping: false });
      }
    }
  }, [activeId, runId, stopping, delegation, stopIntents, pendingStopCommand, pendingRunStop, commandInbox]);

  // While the agent works, the waiting list follows the server: delivered messages leave it even when this window only observes the run.
  useEffect(() => {
    if (!activeId || (!running && !queueInbox.get(activeId))) return;
    const conversationId = activeId, controller = new AbortController();
    const sync = async () => {
      try {
        const pendingCommand = queueInbox.get(conversationId);
        if (pendingCommand) {
          try {
            const item = await recoverQueuedCommand(pendingCommand, controller.signal);
            queueInbox.finish(pendingCommand);
            if (item.state === "retained") setComposers(current => ({ ...current, [conversationId]: retainQueuedMessages([item], current[conversationId]) }));
          } catch (error) {
            if (!(error instanceof ChatCommandRejected)) throw error;
            queueInbox.finish(pendingCommand, false, () => restoreCommandDraft(pendingCommand));
            if (!controller.signal.aborted) setUploadError(error.message);
          }
          setQueueRevision(current => current + 1);
        }
        const data = await fetch(`/api/chat/queue?conversationId=${encodeURIComponent(conversationId)}`, { cache: "no-store", signal: controller.signal }).then(response => response.json());
        if (!controller.signal.aborted) setQueued(current => keepIfEqual(current, (data.queued ?? []).filter((item: { runId?: string; state?: string }) => item.runId === runId && item.state === "queued").map((item: { id: string; content: string }) => ({ id: item.id, content: item.content }))));
      } catch { /* The next tick retries. */ }
    };
    void sync();
    const timer = setInterval(() => void sync(), 1500);
    return () => { controller.abort(); clearInterval(timer); };
  }, [running, activeId, runId, setQueued, queueInbox, queueRevision]);
  // When a run ends, what it did not take is claimed: sent as the next request after a delivered answer, otherwise put back into the composer.
  const runningRef = useRef<{ id: string | null; running: boolean; runId: string | null }>({ id: null, running: false, runId: null });
  useEffect(() => {
    const before = runningRef.current;
    runningRef.current = { id: activeId, running, runId };
    if (running || !activeId || conversationLoading || view.transport === "reconnecting" || commandInbox.get(activeId) || queueInbox.get(activeId) || stopIntents.pending(activeId).length) return;
    const conversationId = activeId, justFinished = before.running && before.id === activeId;
    const stopIntent = stopIntents.capture(conversationId, justFinished ? before.runId : runId), navigation = navigationRef.current;
    void (async () => {
      try {
        const response = await fetch("/api/chat/queue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "claim", conversationId }) });
        const data: { items?: { id: string; content: string; state?: string }[]; runStatus?: string | null; cancelRequested?: number | boolean | null } = await response.json();
        if (navigation !== navigationRef.current || activeIdRef.current !== conversationId) return;
        if (response.ok) setQueued(current => current.length ? [] : current);
        if (!response.ok || !data.items?.length) return;
        const text = data.items.map(item => item.content).join("\n\n");
        if (navigation === navigationRef.current && activeIdRef.current === conversationId && mayAutoSendFollowUp(stopIntent, justFinished, data.runStatus, data.cancelRequested) && !data.items.some(item => item.state === "retained")) setFollowUp({ conversationId, text, items: data.items, stopIntent });
        else setComposers(current => ({ ...current, [conversationId]: retainQueuedMessages(data.items!, current[conversationId]) }));
      } catch { /* Nothing claimed; a later open retries. */ }
    })();
  }, [running, activeId, conversationLoading, runId, stopIntents, setQueued, view.transport, commandInbox, queueInbox, queueRevision]);
  useEffect(() => {
    if (!followUp || running || conversationLoading || followUp.conversationId !== activeId) return;
    const text = followUp.text;
    setFollowUp(null);
    void send(undefined, text, followUp.stopIntent, followUp.items);
  }, [followUp, running, conversationLoading, activeId, send]);

  // Reopening a conversation can observe an existing run without a second agent.
  useEffect(() => {
    if (!activeId || (!running && view.transport !== "reconnecting" && !commandInbox.get(activeId) && !stopIntents.pending(activeId).length) || streamingRef.current) return;
    const controller = new AbortController(), navigation = navigationRef.current;
    let busy = false, lastSnapshot = "";
    const refresh = async () => {
      if (busy || document.hidden || controller.signal.aborted) return;
      busy = true;
      try {
        for (const intent of stopIntents.pending(activeId)) {
          await requestRunStop(intent.runId!, () => undefined);
          stopIntents.acknowledge(activeId, intent.runId!);
        }
        const pendingCommand = commandInbox.get(activeId);
        if (pendingCommand) {
          try {
            const cancellation = await recoverChatCommand(pendingCommand, controller.signal);
            commandInbox.finish(pendingCommand, Boolean(cancellation), () => { if (cancellation && !cancellation.accepted) restoreCommandDraft(pendingCommand); });
            if (cancellation?.runId) { stopIntents.stop(activeId, cancellation.runId); stopIntents.acknowledge(activeId, cancellation.runId); }
          }
          catch (error) {
            if (!(error instanceof ChatCommandRejected)) throw error;
            commandInbox.finish(pendingCommand, error.code === "command_cancelled", () => restoreCommandDraft(pendingCommand));
            if (!controller.signal.aborted && navigation === navigationRef.current) setUploadError(error.message);
          }
        }
        const response = await fetch(`/api/conversations/${encodeURIComponent(activeId)}`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Could not refresh the saved task.");
        const text = await response.text();
        if (controller.signal.aborted || navigation !== navigationRef.current || text === lastSnapshot) return;
        lastSnapshot = text;
        const data: ConversationSnapshot = JSON.parse(text);
        if (data.conversation.bot_id !== conversationOwner && activeBotId === conversationOwner) {
          setActiveBotId(data.conversation.bot_id); lastBotChats.current[data.conversation.bot_id] = activeId;
          try { localStorage.setItem("spark-chat.bot", data.conversation.bot_id); } catch { /* Optional UI preference. */ }
          void loadConversations();
        }
        dispatch({ type: "polled", snapshot: data, turns: toTurns(data.messages, data.runs) });
        const active = findActiveRun(data.runs);
        const childBrowser = browserTargetForRun(data.browserView, activeId, active?.id ?? null);
        if (childBrowser) {
          setBrowserRun(current => current?.conversationId === childBrowser.conversationId && current.runId === childBrowser.runId ? current : childBrowser);
          if (browserSeen.current?.runId !== childBrowser.runId || browserSeen.current.navigation !== navigation) {
            browserSeen.current = { runId: childBrowser.runId, navigation }; showAutomaticReview(childBrowser);
          }
        } else if (data.codePreview && data.codePreview.runId === (active ?? data.runs.at(-1))?.id) showAutomaticReview(previewTarget(data.codePreview));
        // A run that browses while this chat is observed, not streamed: its live view shows once, as browser_view would.
        if (!childBrowser && active && (browserSeen.current?.runId !== active.id || browserSeen.current.navigation !== navigation)) {
          const view = await fetch(`/api/browser?conversationId=${encodeURIComponent(activeId)}&runId=${encodeURIComponent(active.id)}`, { signal: controller.signal, cache: "no-store" })
            .then(response => response.ok ? response.json() as Promise<{ active?: boolean }> : null);
          if (view?.active && !controller.signal.aborted && navigation === navigationRef.current) {
            const target: BrowserViewTarget = { kind: "browser", conversationId: activeId, runId: active.id };
            browserSeen.current = { runId: active.id, navigation };
            setBrowserRun(target); showAutomaticReview(target);
          }
        }
        if (!active) {
          const completed = data.runs.find(run => run.id === runId);
          const target = completed && artifactFromRun(completed);
          if (target) showAutomaticReview(target);
        }
      } finally { busy = false; }
    };
    const failed = () => dispatch({ type: "streamDetached" });
    const visible = () => { if (!document.hidden) void refresh().catch(failed); };
    const disposeObserver = observeConversation({ refresh, failed, signal: controller.signal });
    document.addEventListener("visibilitychange", visible);
    return () => { controller.abort(); disposeObserver(); document.removeEventListener("visibilitychange", visible); };
  }, [activeId, activeBotId, conversationOwner, running, runId, view.transport, showAutomaticReview, loadConversations, commandInbox, stopIntents]);

  const shownRun = [...turns].reverse().find(turn => turn.run)?.run;
  // A chat keeps the folder its first run used, so changing the working folder leaves open chats where they were.
  // The button above already shows the right path; what it cannot show is that the two have parted company.
  const pinnedElsewhere = shownRun?.workspace && workspace?.root && !samePath(shownRun.workspace, workspace.root) ? workspace.root : "";
  const visibleTurns = useMemo(() => botConversationTurns(turns, activeBotId, conversationOwner), [turns, activeBotId, conversationOwner]);
  const lastVisibleTurnId = visibleTurns.at(-1)?.id;
  // Opening a chat clears the old one before its messages arrive. That gap showed the empty greeting and its
  // suggestions, which reads as "this chat is empty"; it shows placeholder lines instead (audit 2026-10-21).
  const loadingChat = conversationLoading && Boolean(activeId) && visibleTurns.length === 0;
  // Edit and Regenerate are offered on the latest finished exchange of an ordinary chat; a message with attachments
  // is sent anew instead, because its files would have to be attached again. The server decides the rest.
  const canRewind = (turn: Turn) => turn.id === lastVisibleTurnId && turn.done && !running && !delegation && !historicalBotView
    && Boolean(turn.questionMessageId && turn.run && !turn.run.coding && !turn.attachments.length);
  const editingHere = Boolean(editing && editing.conversationId === activeId);
  // An edit replaces the chat's latest exchange. Once another exchange follows it - Continue pressed after Edit, a queued
  // message - the edit is stale: sending was refused, and only Cancel edit, which emptied the box, got out of it
  // (review 2026-10-21). It ends when the edited message is no longer the latest one shown.
  const latestQuestionId = visibleTurns.at(-1)?.questionMessageId, editedMessageId = editingHere ? editing?.messageId : undefined;
  useEffect(() => {
    if (editedMessageId && !conversationLoading && visibleTurns.length && latestQuestionId !== editedMessageId) setEditing(null);
  }, [editedMessageId, conversationLoading, visibleTurns.length, latestQuestionId]);
  useEffect(() => {
    if (!searchTarget || searchFocused.current === searchTarget || chatSearchOpen || conversationLoading
      || searchTarget.conversationId !== activeId || searchTarget.navigation !== navigationRef.current) return;
    const content = chatContentRef.current;
    if (!content) return;
    let frame = 0;
    const focus = () => {
      const target = [...content.querySelectorAll<HTMLElement>("[data-message-id]")].find(node => node.dataset.messageId === searchTarget.messageId && node.getClientRects().length);
      if (!target) return;
      observer.disconnect();
      frame = requestAnimationFrame(() => {
        if (searchTarget.navigation !== navigationRef.current || searchTarget.conversationId !== activeIdRef.current) return;
        pauseFollowing(); target.focus({ preventScroll: true }); target.scrollIntoView({ block: "center", behavior: "instant" });
        searchFocused.current = searchTarget;
      });
    };
    // An ordinary intermediate answer may first need to expand its Run activity fold.
    const observer = new MutationObserver(focus);
    observer.observe(content, { childList: true, subtree: true });
    focus();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [searchTarget, chatSearchOpen, conversationLoading, activeId, visibleTurns, chatContentRef, pauseFollowing]);

  useStreamingReadAloud({
    scope: `${activeId ?? "new"}:${activeBotId}:${navigationRef.current}`,
    turn: visibleTurns.at(-1), runId, running, stopping,
    hidden: agentSettingsOpen || tasksOpen || historicalBotView,
  });
  const incomingHandoff = turns.flatMap(turn => turn.responses ?? []).reverse().find(part => part.handoff?.to.id === activeBotId)?.handoff;
  const turnsBeforeTakeover = Math.max(0, handoffTakeoverIndex(turns, activeBotId));
  const botStatus = (botId: string) => botActivity(botId, conversations, { conversationId: activeId, botId: conversationOwner, runId, running });
  // The card says when the loaded model is the one the active bot uses (the model menu's choice).
  const [teamOpen, setTeamOpen] = useState(false);
  const pickedModel = activeBot.endpoint && activeBot.model ? { endpoint: activeBot.endpoint, model: activeBot.model } : choice;
  const serverUrl = (url: string) => url.replace("localhost", "127.0.0.1").replace(/\/+$/, "");
  const localSelected = Boolean(localServer?.model && pickedModel?.model === localServer.model && endpoints?.some(endpoint => endpoint.id === pickedModel.endpoint && serverUrl(endpoint.baseUrl) === serverUrl(localServer.baseUrl)));
  // Focus into the page's own dialogs, kept there, Escape to close and back where it was (app/useDialogFocus.ts).
  const deleteModelDialog = useDialogFocus(Boolean(deleteCandidate), localBusy === "delete" ? undefined : () => setDeleteCandidate(null));
  const deleteChatDialog = useDialogFocus(Boolean(chatToDelete), () => setChatToDelete(null));
  const workspaceDialog = useDialogFocus(workspaceOpen, () => setWorkspaceOpen(false));
  const localModelsPanel = <LocalModelsPage view={localView} onView={setLocalView} models={localModels} scanned={localScanned} server={localServer}
    busy={localBusy} failure={localServer?.error || localError} scanError={localScanError} refreshing={localRefreshing}
    running={running || conversations.some(chat => chat.running)} botName={activeBot.name} selected={localSelected}
    onLoad={model => void loadLocal(model)} onStop={() => void stopLocal()} onRefresh={() => void refreshLocal()}
    onDelete={model => { setDeleteError(""); setDeleteCandidate(model); }} onWindowSaved={saved => setLocalConnection(saved.connection)} />;

  return (
    <CodeReviewContext.Provider value={openReview}>
    <ResizableChatLayout>
      <header className="sp-topbar">
        <BotMenu bots={bots} active={activeBot} open={teamOpen} onOpen={setTeamOpen} disabled={botSaving || routingBusy || (running && !runId)} onSelect={selectBot} onConfigure={setBotEditor} onCreate={() => setBotEditor("new")} status={botStatus} />
        <div className="sp-header-context">
        <h1 className="sp-page-title">{tasksOpen ? "Tasks" : agentSettingsOpen ? "Settings" : conversations.find(item => item.id === activeId)?.title || "New chat"}</h1>
        <TeamActivity conversations={conversations} bots={bots} currentConversation={!agentSettingsOpen && !tasksOpen && !botEditor && !conversationLoading && openedConversation?.id === activeId ? activeId : null} visibleConversation={!agentSettingsOpen && !tasksOpen && !botEditor && !conversationLoading && !running && openedConversation?.id === activeId ? activeId : null} disabled={botSaving || routingBusy || (running && !runId)} onOpen={async id => { const opened = await openConversation(id); if (opened) setTasksOpen(false); return opened; }} />
        </div>
        <div className="sp-header-actions">
        {!agentSettingsOpen && !tasksOpen && (running || shownRun) && <button className="sp-team-open" type="button" aria-pressed={panel.open && panel.tab === "team"} onClick={() => {
          if (panel.open && panel.tab === "team") { closeReview(); return; }
          if (!canLeaveEditor()) return;
          reviewOpener.current = document.activeElement as HTMLElement | null;
          dispatch({ type: "panelTab", tab: "team", runId: runId || shownRun?.id });
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.sp-task-panel [role="tab"][aria-selected="true"]')?.focus());
        }}><span aria-hidden="true">◇</span>Team details{running && <i aria-hidden="true" />}</button>}
        {!agentSettingsOpen && !tasksOpen && running && browserRun && browserTargetForRun(browserRun, activeId, runId) && !(panel.open && panel.tab === "browser")
          && <BrowserViewButton onOpen={() => openReview(browserRun)} />}
        {!agentSettingsOpen && !tasksOpen && activeId && <ChatExportButton key={activeId} conversationId={activeId} label="Export chat" disabled={running} />}

        <ModelPicker endpoints={endpoints} localServer={localServer} choice={activeBot.endpoint && activeBot.model ? { endpoint: activeBot.endpoint, model: activeBot.model } : choice} disabled={botSaving || routingBusy} running={running} runActive={running || conversations.some(chat => chat.running)} onChange={picked => chooseModel(encodeChoice(picked))} onRefresh={() => setSettingsRevision(value => value + 1)} onManage={() => { if (canLeaveEditor()) { setTasksOpen(false); setAgentSettingsOpen(true); } }} onManageLocal={openLocalModels} />
        </div>
      </header>

      <div className="sp-body">
        <nav id="conversation-sidebar" className="sp-sidebar" aria-label="Chats">
          <div className="sp-brand"><span><Glyph name="spark" /></span><strong>Relay AI</strong></div>
          <div className="sp-rail">
            <div className="sp-chat-actions">
            <button type="button" className="sp-rail-item sp-new-chat" onClick={() => { setTasksOpen(false); newConversation(); }} disabled={running && !runId}>
              <span className="sp-plus" aria-hidden="true">+</span><span>New chat</span>
            </button>
            <button type="button" className="sp-search-chats" aria-label="Search chats" disabled={routingBusy || botSaving || (running && !runId)} onClick={openChatSearch}><Glyph name="search" /><span>Search chats</span><kbd>Ctrl+K</kbd></button>
            </div>

            <button type="button" className="sp-rail-item" aria-current={tasksOpen ? "page" : undefined} onClick={() => openBotTasks()}><Glyph name="list" /><span>Tasks</span></button>
            <button type="button" className="sp-rail-item" aria-expanded={teamOpen} onClick={() => setTeamOpen(true)} disabled={botSaving || routingBusy || (running && !runId)}><Glyph name="spark" /><span>Your team</span></button>
            <div className="sp-rail-label sp-bot-chat-label"><BotAvatar bot={activeBot} />{activeBot.name} chats</div>
            {conversations.filter(conversation => conversation.id !== pendingDelete?.id && ((conversation.bot_id || "spark") === activeBotId || conversation.handoffBotIds?.includes(activeBotId))).map((conversation) =>
              renaming === conversation.id ? (
                <form key={conversation.id} className="sp-rename-form" onSubmit={event => { event.preventDefault(); void commitRename(conversation.id); }}>
                <input
                  className="sp-rail-rename"
                  aria-label="Chat name"
                  value={renameDraft}
                  maxLength={120}
                  disabled={renameSaving}
                  autoFocus
                  onChange={(event) => setRenameDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") { event.preventDefault(); setRenaming(null); }
                  }}
                />
                <span><button type="submit" disabled={renameSaving || !renameDraft.trim()} aria-label="Save chat name">Save</button><button type="button" disabled={renameSaving} onClick={() => setRenaming(null)}>Cancel</button></span>
                </form>
              ) : (
                <div
                  key={conversation.id}
                  data-conversation-id={conversation.id}
                  className={cx("sp-rail-row", !agentSettingsOpen && activeId === conversation.id && "active")}
                >
                  <button
                    type="button"
                    className="sp-rail-item"
                    onClick={() => { setTasksOpen(false); void openConversation(conversation.id, activeBotId); }}
                    disabled={running && !runId}
                  >
                    <BotAvatar bot={activeBot} />
                    <span>{conversation.title}</span>{conversation.delegation && <small className="sp-worker-badge" aria-label="Delegated session">↳</small>}{conversation.running && <small className="sp-background-dot" aria-label="Agent is running">●</small>}
                  </button>
                  <span className="sp-rail-tools">
                    {!conversation.delegation && <button
                      type="button"
                      onClick={() => {
                        setRenameDraft(conversation.title);
                        setRenaming(conversation.id);
                      }}
                      aria-label={`Rename ${conversation.title}`}
                    >
                      <Glyph name="pencil" />
                    </button>}
                    <button
                      type="button"
                      onClick={() => void askToRemove(conversation.id, conversation.title, Boolean(conversation.delegation))}
                      disabled={running || conversation.running || Boolean(conversation.delegation && conversations.find(item => item.id === conversation.delegation?.parentConversationId)?.running)}
                      aria-label={`Delete ${conversation.title}`}
                    >
                      &times;
                    </button>
                  </span>
                </div>
              ),
            )}
          </div>
          <div className="sp-rail-bottom">

            <button type="button" className="sp-sidebar-workspace" aria-label="Browse workspace" onClick={() => setWorkspaceBrowserOpen(true)}>
              <Glyph name="folder" /><span><strong>{(shownRun?.workspace || workspace?.root || "Workspace").split(/[\\/]/).filter(Boolean).at(-1)}</strong><small>{shownRun?.workspace || workspace?.root || "Choose a working folder"}</small></span>
            </button>
            {pinnedElsewhere && <p className="sp-workspace-pinned">This chat stays where it started. New chats use <strong>{folderName(pinnedElsewhere)}</strong>.</p>}
            <button className="sp-agent-settings-button" aria-current={agentSettingsOpen ? "page" : undefined} type="button" onClick={() => { if (canLeaveEditor()) { setTasksOpen(false); setAgentSettingsOpen(true); } }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 17h16M9 4v6M15 14v6" /></svg>Settings</button>
          </div>
        </nav>

        <main className="sp-main">
      {tasksOpen && <TasksPanel key={`${activeBotId}:${taskToEdit || "list"}`} bot={activeBot} initialTaskId={taskToEdit} endpoints={endpoints ?? []} choice={choice} workspace={workspace?.root} onClose={() => setTasksOpen(false)} onOpenConversation={id => { if (canLeaveEditor()) { setTasksOpen(false); void openConversation(id); } }} />}
      {agentSettingsOpen && <AgentSettings selectedConnectionId={pickedModel?.endpoint} onBotsImported={setBots} workspace={shownRun?.workspace || workspace?.root} onOpenConversation={id => { void openConversation(id); }} leaveAsked={settingsLeaveAsked} onDirtyChange={onSettingsDirty} localModels={localModelsPanel} localConnection={localConnection} endpoints={endpoints ?? []} onModelsOpen={() => { void refreshLocal(); }} section={settingsSection} onClose={() => setAgentSettingsOpen(false)} onSaved={() => { catalogRequest.current?.abort(); setLocalConnection(null); setSettingsRevision(value => value + 1); }} />}
          {deleteRecovery && <DeleteConversationRecovery key={`${deleteRecovery.id}:${deleteRecovery.forget}`} recovery={deleteRecovery} disabled={running}
            onClose={() => setDeleteRecovery(null)} onOpenConversation={id => { setTasksOpen(false); void openConversation(id); }} onRetry={() => removeConversation(deleteRecovery.id, { forget: deleteRecovery.forget, backups: deleteRecovery.backups })} />}
          <ResizableReviewLayout hidden={agentSettingsOpen || tasksOpen} panel={panel.open && <TaskPanel panel={panel} runId={panel.pending ? null : panel.runId || shownRun?.id || null} running={running} bot={activeBot} notice={reviewNotice} active={!agentSettingsOpen && !tasksOpen} onTab={selectPanelTab} onClose={closeReview} onEditLockChange={onEditLockChange} onOpenConversation={openConversationById} />}>
          <div className={cx("sp-panel", visibleTurns.length === 0 && !loadingChat && !delegation && !historicalBotView && "sp-chat-empty")}>
            {delegation && <div className="sp-delegated-session" role="region" aria-label="Delegated session">
              <div><strong>Delegated session · Read-only</strong><small>{running ? "Live work updates here. " : ""}Continue or stop this task in the parent chat.</small></div>
              <div className="sp-delegated-actions">
                <button type="button" onClick={() => void openConversation(delegation.parentConversationId)}>← Back to parent chat</button>
                {activeId && <button type="button" disabled={running || Boolean(conversations.find(item => item.id === delegation.parentConversationId)?.running)}
                  onClick={() => void askToRemove(activeId, currentConversation?.title || "Worker chat", true)}>Delete worker chat</button>}
              </div>
            </div>}
            {incomingHandoff && <div className="sp-delegated-context"><div><strong>Task from {incomingHandoff.from.name}</strong><small>{turnsBeforeTakeover > 0 ? `${turnsBeforeTakeover} earlier ${turnsBeforeTakeover === 1 ? "turn stays" : "turns stay"} in ${incomingHandoff.from.name}'s history. ` : ""}The original request, work and task history remain available to {activeBot.name}.</small></div><button type="button" onClick={() => activeId && void openConversation(activeId, incomingHandoff.from.id)}>View {incomingHandoff.from.name} history</button></div>}
            <div className="sp-stream" ref={stick.scrollerRef}>
              <div className={cx("sp-stream-content", visibleTurns.length === 0 && "empty")} ref={stick.contentRef}>
              {visibleTurns.length === 0 ? (
                loadingChat ? <div className="sp-transcript-loading" role="status"><span className="sp-visually-hidden">Loading chat…</span><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /></div> : null
              ) : (
                visibleTurns.map(turn => <ChatTurn key={turn.id} turn={turn} bot={activeBot} historical={historicalBotView} coding={turn.id === lastVisibleTurnId ? displayedCoding ?? undefined : undefined} searchMessageId={searchTarget?.conversationId === activeId ? searchTarget.messageId : undefined}
                  plan={turn.id === lastVisibleTurnId ? plan : undefined} objective={turn.id === lastVisibleTurnId ? contract?.objective : undefined}
                  canContinue={!delegation && !running && turn.id === lastVisibleTurnId} onOpenBot={openBotView} onReviewFile={openReview}
                  onOpenConversation={openConversationById} onContinue={continueTask}
                  onEdit={canRewind(turn) ? editLast : undefined} onRegenerate={canRewind(turn) ? regenerateLast : undefined} />)
              )}
              </div>
            </div>

            {historicalBotView && <div className="sp-delegated-context"><div><strong>Task transferred to {bots.find(bot => bot.id === conversationOwner)?.name || conversationOwner}</strong><small>This is {activeBot.name}'s handoff history. Continue in the recipient's chat.</small></div><button type="button" onClick={() => activeId && void openConversation(activeId)}>Open current task</button></div>}
            {!delegation && !historicalBotView && <div className="sp-composer-wrap">
              {visibleTurns.length === 0 && !loadingChat && (                <div className="sp-intro">
                  <span className="sp-intro-spark"><BotAvatar bot={activeBot} /></span><h1>What shall we work on?</h1>
                  <p>
                    {activeBot.name} · {activeBot.description}
                  </p>
                </div>)}
              {running && activeId && runId && <ToolApproval key={`${activeId}:${runId}`} conversationId={activeId} runId={runId} />}
              <ScreenShare ref={screenShare} botId={activeBotId} conversationId={activeId ?? undefined} disabled={conversationLoading || routingBusy || uploading || botSaving}
                snapshotDisabled={running} onError={setUploadError} onSnapshot={file => attachFiles([file])}
                model={pickedModel}
                onChooseModel={() => { document.querySelector<HTMLButtonElement>('.sp-model-trigger')?.click(); }}
                ensureConversation={async () => {
                  if (activeIdRef.current) return activeIdRef.current;
                  const ticket = navigationRef.current;
                  const response = await fetch("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bot_id: activeBotId }) });
                  const data: { conversation?: Conversation; error?: string } = await response.json();
                  if (!response.ok || !data.conversation) throw new Error(data.error || "Could not create a chat for sharing.");
                  if (ticket !== navigationRef.current) throw new Error("Chat changed. Start sharing again in the selected chat.");
                  setActiveId(data.conversation.id); dispatch({ type: "conversationCreated", conversation: data.conversation });
                  conversationListRevision.current++;
                  setConversations(current => [data.conversation!, ...current]);
                  return data.conversation.id;
                }} />
              {!running && <p className="sp-composer-recipient">Selected: <strong>{activeBot.name}</strong> · {pickedModel?.model || "Choose a model"}
                {pickedModel && <span> · {endpoints?.find(endpoint => endpoint.id === pickedModel.endpoint)?.label || pickedModel.endpoint}</span>}
                {hostedCoding && <span className="sp-composer-team">Existing coding team: {bots.find(bot => bot.id === hostedCoding.orchestratorBotId)?.name || "Coordinator"} coordinates · {bots.find(bot => bot.id === hostedCoding.workerBotId)?.name || "Worker"} implements</span>}
              </p>}
              {!running && !!draft.trim() && <TaskModelAdvice key={`${activeBotId}:${pickedModel?.endpoint}:${pickedModel?.model}`} botName={activeBot.name} message={draft} choice={pickedModel} endpoints={endpoints}
                disabled={botSaving || routingBusy || conversationLoading || uploading} onChoose={saveBotModel} />}
              <div className="sp-composer">
                {(pending.length > 0 || uploading || uploadError || draftWarning || backupNote || view.transport === "reconnecting") && <div className="sp-staged">
                  {view.transport === "reconnecting" && <p className="sp-staged-note" role="status">Reconnecting to the saved task…</p>}
                  <AttachmentChips items={pending} onRemove={id => setPending(current => current.filter(item => item.id !== id))} />
                  {uploading && <p className="sp-staged-note">Reading…</p>}{backupNote && <p className="sp-staged-note" role="status">{backupNote}</p>}{(draftWarning || uploadError) && <p className="sp-staged-error" role="alert">{draftWarning || uploadError}</p>}
                </div>}
                {editingHere && <div className="sp-editing-note" role="status"><span>Editing your last message. Sending it replaces that message and its answer.</span><button type="button" onClick={() => { if (draft === editing?.text) setDraft(""); setEditing(null); }}>Cancel edit</button></div>}
                {queued.length > 0 && <div className="sp-queued" role="list" aria-label="Queued messages">
                  {queued.map(item => <div key={item.id} className="sp-queued-item" role="listitem"><span className="sp-queued-label">Queued</span><span className="sp-queued-text">{item.content}</span><button type="button" aria-label="Remove queued message" onClick={() => void removeQueued(item.id)}>×</button></div>)}
                  <div className="sp-queued-footer"><small>{shownCodingTeam ? "The coding team" : activeBot.name} reads {queued.length === 1 ? "this" : "these"} at the next step.</small><button type="button" className="sp-queued-now" onClick={() => void sendNow()}>Send now</button></div>
                </div>}
                <textarea ref={inputRef} className="sp-input" rows={1} value={draft} aria-label="Message" placeholder={running ? "Add to the task for the next step…" : "Ask anything, or work on a file…"} disabled={conversationLoading || routingBusy}
                  onChange={event => setDraft(event.target.value)}
                  onPaste={event => {
                    const images = Array.from(event.clipboardData.items).filter(item => item.kind === "file" && item.type.startsWith("image/"))
                      .map(item => item.getAsFile()).filter((file): file is File => file !== null);
                    if (!images.length) return;
                    // Keep native insertion for plain text copied with an image.
                    if (!event.clipboardData.getData("text/plain")) event.preventDefault();
                    void attachFiles(images, "clipboard");
                  }}
                  onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void (running ? queueDraft(event.ctrlKey || event.metaKey) : editingHere ? sendEdited() : send()); } }} />
                <div className="sp-composer-actions">
                  <input ref={fileRef} type="file" multiple hidden accept={ATTACHMENT_ACCEPT} onChange={event => void attachFiles(event.target.files)} />
                  <button type="button" className="sp-attach" onClick={() => fileRef.current?.click()} disabled={running || uploading || routingBusy} aria-label="Attach files"><span aria-hidden="true">+</span></button>
                  {/* Dictation adds to the draft rather than replacing it, and stays available while the agent runs:
                      what gets queued for the next step is as worth speaking as what starts a task. */}
                  <Dictation disabled={conversationLoading || routingBusy}
                    onText={text => { setDraft(draft.trim() ? `${draft.trim()} ${text}` : text); inputRef.current?.focus(); }}
                    onNeedsSetup={() => { setTasksOpen(false); setSettingsSection({ id: "speech" }); setAgentSettingsOpen(true); }} />
                  {running && <button type="button" className="sp-send sp-queue" onClick={() => void queueDraft()} disabled={!draft.trim() || !runId}
                    aria-label="Queue message"><span aria-hidden="true">↑</span></button>}
                  <button type="button" className="sp-send" onClick={() => showStop ? void stop() : void (editingHere ? sendEdited() : send())}
                    disabled={showStop ? stopping || (!runId && !pendingStopCommand && !pendingRunStop) : view.transport === "reconnecting" || Boolean(activeId && (commandInbox.get(activeId) || queueInbox.get(activeId))) || botSaving || conversationLoading || uploading || routingBusy || (!draft.trim() && !pending.length) || (!activeBot.model && !choice && !bots.some(bot => bot.model))}
                    aria-label={showStop ? "Stop agent" : "Send message"}><span aria-hidden="true">{showStop ? stopping || (!runId && !pendingStopCommand && !pendingRunStop) ? "…" : "■" : "↑"}</span></button>
                </div>
              </div>
              {visibleTurns.length === 0 && !loadingChat && !draft.trim() && pending.length === 0 && <div className="sp-start-suggestions" aria-label="Start a conversation">
                {[["Explore a topic", "Help me research "], ["Build something", "Help me build "], ["Work with a file", "Help me work with this file: "]].map(([label, text]) => <button type="button" key={label} disabled={routingBusy || conversationLoading} onClick={() => { setDraft(text); inputRef.current?.focus(); }}>{label}</button>)}
              </div>}
              {shownCodingTeam && <div className="sp-coding-mode" role="status"><span>{shownCodingWorker} writes code · {shownCodingReviewer} reviews</span></div>}
              {routingChecking && <RoutingProgress onCancel={cancelRouting} />}
              {codingRoutingNotice && <p className="sp-coding-routing-notice" role="status">{codingRoutingNotice}</p>}
              <div className="sp-composer-meta"><span>{routingChecking ? <span role="status">Choosing who handles this task…</span> : running ? "Enter queues for the next step · Ctrl+Enter sends now · ■ stops" : "Enter to send · Shift+Enter for a new line · C dictates (Esc leaves the box)"}</span><ApprovalMode /><span>{contextInfo && `Context ≈ ${Math.round(100 * contextInfo.estimatedTokens / contextInfo.limit)}% · `}Local chat history</span></div>
            </div>}
          </div>
          </ResizableReviewLayout>
        </main>
      </div>

      {botEditor && <BotSettings key={botEditor === "new" ? "new" : botEditor.id} bot={botEditor === "new" ? undefined : botEditor} bots={bots} endpoints={endpoints ?? []} memory={botEditor === "new" ? undefined : <AgentProfile botId={botEditor.id} workspace={shownRun?.workspace || workspace?.root} onOpenConversation={id => { setBotEditor(null); void openConversation(id); }} />} onClose={() => setBotEditor(null)} onSaved={(updated, saved) => { setBots(updated); setBotEditor(null); if (botEditor === "new") { setActiveBotId(saved.id); setTasksOpen(false); try { localStorage.setItem("spark-chat.bot", saved.id); } catch { /* Optional UI preference. */ } newConversation(); } }} />}
      {workspaceBrowserOpen && <WorkspaceBrowser onReviewFile={target => { setWorkspaceBrowserOpen(false); openReview(target); }} runId={shownRun?.id} onClose={() => setWorkspaceBrowserOpen(false)} onChangeFolder={() => { setWorkspaceBrowserOpen(false); setWorkspaceOpen(true); }} />}
      {routingProposal && <RoutingConfirmation proposal={routingProposal} onDecide={decideRouting} />}
      {deleteCandidate && <div ref={deleteModelDialog} tabIndex={-1} className="sp-modal" role="dialog" aria-modal="true" aria-label={deleteCandidate.external ? "Hide external model" : "Delete downloaded model"}>
        <div className="sp-modal-card">
          <header><h2>{deleteCandidate.external ? "Hide model from the list?" : "Delete downloaded model?"}</h2><button type="button" aria-label="Close delete confirmation" disabled={localBusy === "delete"} onClick={() => setDeleteCandidate(null)}>×</button></header>
          <p><strong>{deleteCandidate.name}</strong> · {gb(deleteCandidate.bytes)}</p>
          <p className="sp-modal-note">{deleteCandidate.external ? "The original file stays on disk for other applications. Show it again from Local models › Get models › Already on this computer." : "This permanently removes this library copy, including all weight shards and supporting files. Imported originals stay on disk and are hidden from this list; show them again from Local models › Get models › Already on this computer."}</p>
          <code className="sp-delete-model-path">{deleteCandidate.deleteDirectory || deleteCandidate.file}</code>
          {deleteError && <p role="alert" className="sp-modal-warn">{deleteError}</p>}
          <footer><button type="button" data-autofocus disabled={localBusy === "delete"} onClick={() => setDeleteCandidate(null)}>Cancel</button><button type="button" className="sp-delete-model-confirm" disabled={localBusy === "delete"} onClick={() => void deleteModel()}>{localBusy === "delete" ? "Removing…" : deleteCandidate.external ? "Hide from list" : "Delete model files"}</button></footer>
        </div>
      </div>}
      {chatToDelete && <div ref={deleteChatDialog} tabIndex={-1} className="sp-modal" role="dialog" aria-modal="true" aria-label="Delete chat">
        <div className="sp-modal-card">
          <header><h2>Delete this chat?</h2><button type="button" aria-label="Close delete confirmation" onClick={() => setChatToDelete(null)}>×</button></header>
          <p><strong>{chatToDelete.title}</strong></p>
          {chatToDelete.worker && <p className="sp-modal-note">This deletes the worker chat and any subchats it created. The parent chat and other workers stay available. Findings already included in the parent chat remain there.</p>}
          <p className="sp-modal-note">
            The messages and the run records are erased from the chat database. Copies remain in the last 7 daily
            backups — one is taken on each day the app starts, so they can reach back weeks — unless you also remove
            it from them below, and in any database an earlier restore set aside; restoring a backup in
            Settings › Diagnostics brings them back. Files in the workspace stay where they are, and so does what the
            bot learned here — a memory outlives the chat it came from, which is what makes it a memory.
          </p>
          <label className="sp-agent-field"><span>Also forget what was learned here</span>
            <input type="checkbox" aria-label="Also forget what was learned here" checked={forgetToo} onChange={event => setForgetToo(event.target.checked)} />
          </label>
          <p className="sp-modal-note">
            {chatToDelete.memories} {chatToDelete.memories === 1 ? "note" : "notes"} came from this chat
            {chatToDelete.keys.length > 0 && <>: {chatToDelete.keys.join(", ")}{chatToDelete.memories > chatToDelete.keys.length ? ", …" : ""}</>}.
            They can also be removed one at a time in Settings › Identity &amp; memory — but only from here can they be
            found by the chat they came from, because deleting it clears that link.
          </p>
          <label className="sp-agent-field"><span>Also remove it from backups</span>
            <input type="checkbox" aria-label="Also remove it from backups" checked={backupsToo} onChange={event => setBackupsToo(event.target.checked)} />
          </label>
          <p className="sp-modal-note">
            Off unless you tick it, because the backups are how a chat deleted by mistake comes back. Ticked, each backup
            that holds this chat is rewritten without it{forgetToo ? " and without what it taught" : ""} once the chat is
            deleted. That runs in the background, with a note above the message box until it is done; if the app is
            closed first, it is finished the next time the app starts.
          </p>
          <footer>
            <button type="button" data-autofocus onClick={() => setChatToDelete(null)}>Cancel</button>
            <button type="button" className="sp-delete-model-confirm" onClick={() => { const target = chatToDelete; setChatToDelete(null); scheduleRemove({ id: target.id, title: target.title, forget: forgetToo, backups: backupsToo }); }}>
              {forgetToo ? "Delete and forget" : "Delete chat"}
            </button>
          </footer>
        </div>
      </div>}
      {workspaceOpen && (
        <div ref={workspaceDialog} tabIndex={-1} className="sp-modal" role="dialog" aria-modal="true" aria-label="Working folder">
          <div className="sp-modal-card">
            <header>
              <h2>Working folder</h2>
              <button type="button" onClick={() => setWorkspaceOpen(false)} aria-label="Close">
                &times;
              </button>
            </header>

            <p className="sp-modal-note">
              File tools use this folder. Commands start here with your account permissions.
              Existing runs keep their original folder.
            </p>

            {/* Worth saying plainly: picking a real project here means the
                agent can overwrite it. */}
            <p className="sp-modal-warn">
              Whatever you choose becomes writable. A command it runs starts here but is not
              otherwise fenced in, so point it at a folder you would not mind it changing.
            </p>

            {workspaceError && <p className="sp-modal-warn">{workspaceError}</p>}

            <label className="sp-folder-field">
              <span>Folder</span>
              <input
                data-autofocus
                value={workspaceDraft}
                spellCheck={false}
                onChange={(event) => setWorkspaceDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void saveWorkspace({ folder: workspaceDraft });
                }}
              />
            </label>

            <footer>
              <span>
                {workspace
                  ? `${workspace.files} file${workspace.files === 1 ? "" : "s"} in there now`
                  : ""}
              </span>
              <span className="sp-folder-actions">
                {workspace?.canBrowse && (
                  <button type="button" onClick={() => void saveWorkspace({ browse: true })}>
                    Browse…
                  </button>
                )}
                <button type="button" onClick={() => void saveWorkspace({ folder: workspaceDraft })}>
                  Use this folder
                </button>
              </span>
            </footer>
          </div>
        </div>
      )}

      {pendingDelete && <div className="sp-undo-toast" role="status" onPointerEnter={() => holdToast("pointer", true)} onPointerLeave={() => holdToast("pointer", false)}
        onFocus={() => holdToast("focus", true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) holdToast("focus", false); }}><span>Deleted “{pendingDelete.title}”{pendingDelete.forget ? " and what it taught" : ""}.</span><label className="sp-undo-backups"><input type="checkbox" checked={pendingDelete.backups} onChange={event => chooseBackups(event.target.checked)} />Also remove it from backups</label><button type="button" onClick={undoRemove}>Undo</button><button type="button" className="sp-undo-now" onClick={deletes.flush}>Delete now</button></div>}
      {chatSearchOpen && <ChatSearch onSelect={openSearchResult} onClose={() => setChatSearchOpen(false)} />}
    </ResizableChatLayout>
    </CodeReviewContext.Provider>
  );
}
