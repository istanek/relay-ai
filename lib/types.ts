/** One line of the conversation, in the shape the OpenAI chat API expects. */
import type { BotIdentity, BotHandoff } from "./team/botTypes";
import type { BrowserApprovalPreview } from "./integrations/browserTypes";
import type { ReasoningChoice } from "./models/reasoning";
import type { ModelThinking } from "./models/reasoningMenu";
import type { ReviewCorrection, ReviewRevision } from "./agent/answerRevision";
export type ChatRole = "system" | "user" | "assistant" | "tool";

/**
 * Something the user dropped on the composer, after the server has had a look
 * at it. An image travels to the model as a picture; a document travels as the
 * text pulled out of it - including a scan, which is read by a vision model
 * first and arrives here already transcribed.
 */
export type Attachment = {
  id: string;
  name: string;
  mime: string;
  kind: "image" | "document";
  /** Extracted text, for documents. */
  text: string;
  /** data: URL, for images. */
  data: string;
  /** Short line for the UI: "4 pages", "scanned, read as 2 images". */
  note: string;
  /** The original the server keeps until the message is sent (lib/prompt/attachmentFiles.ts); the pages of a scan share one. */
  upload?: string;
  /** Where the original was saved in the workspace, e.g. attachments/hero.png. */
  path?: string;
  /** The workspace it was saved in, which a later change of the default workspace does not move. */
  savedIn?: string;
  /** Why saving the original into the workspace failed; the attachment was still sent. */
  saveError?: string;
};

export type ChatMessage = {
  role: ChatRole;
  content: string;
  attachments?: Attachment[];
};

export type ConversationDelegation = { parentConversationId: string; parentRunId: string; parentTitle: string };
/** "unverified": the step ran but confirmed nothing, such as a Jev review that abstained; neither done (✓) nor a warning. */
export type ToolStageState = "active" | "queued" | "done" | "error" | "stopped" | "warning" | "unverified";
/** Observed task activity, independent of model transport and terminal run outcomes. */
export type RunTaskPhase = "intake" | "assign" | "work" | "review";

export type CodingActivityPhase = "planning" | "working" | "coding" | "waiting" | "reviewing" | "returned" | "completed" | "attention" | "stopping" | "stopped";
export type CodingActivityParticipant = { bot: BotIdentity; runId?: string; phase: CodingActivityPhase; label: string };
export type CodingActivity = { runId: string; reviewer: CodingActivityParticipant; worker: CodingActivityParticipant; activity?: import("./agent/attemptActivity").AttemptActivity };

export type Conversation = {
  bot_id: string;
  coding?: { orchestratorBotId: string; workerBotId: string };
  /** Roles of this chat's current/latest run, never inferred from an old routing preference. */
  codingActivity?: CodingActivity;
  activity?: import("./agent/attemptActivity").AttemptActivity;
  handoffBotIds?: string[];
  delegation?: ConversationDelegation;
  running?: boolean;
  lastRunStatus?: RunStatus;
  lastRunId?: string;
  awaitingApproval?: boolean;
  lastRunEnded?: number | null;
  id: string;
  title: string;
  model: string;
  endpoint: string;
  created: number;
  updated: number;
};

export type RunStats = {
  ms: number;
  completionTokens: number;
  promptTokens: number;
  tokensPerSecond: number;
  /** True when the server reported no usage and the count is derived from text. */
  estimated: boolean;
  /** Which model answered, and where it was served from. */
  model: string;
  endpoint: string;
  rounds?: number;
  toolCalls?: number;
  contextTokens?: number;
  contextLimit?: number;
  /** Measured per model request (lib/agent/runTelemetry.ts); absent on runs recorded before it. */
  speed?: RunSpeed;
};

/**
 * Where a run's time went. null = the provider does not report it. Rates are
 * token-weighted; ttftMs and firstContentMs are medians over the run's requests.
 */
export type RunSpeed = {
  /** Provider protocol, joined with " -> " after a handoff changed it. */
  source: string;
  contextSource: "setting" | "connection" | "server" | "reported";
  outputCeiling: number;
  /** The smallest per-request output limit outside the closing turn: how far input pressure lowered it. */
  maxTokensMin: number | null;
  /** Requests that reached the provider. */
  measured: number;
  promptTokensMax: number | null;
  cachedTokens: number | null;
  /** Server-reported cache reuse over the requests that report it. */
  cacheHitPct: number | null;
  /** Client-side share of each request that repeats the previous one's start (second request on). */
  prefixPct: number | null;
  /** Requests whose leading system message changed, which re-processes the whole prompt on llama.cpp. */
  frontChanges: number;
  prefillTokens: number | null;
  prefillMs: number | null;
  prefillTps: number | null;
  decodeTps: number | null;
  decodeSource: "server" | "client" | null;
  reasoningTokens: number | null;
  /** The run's Reasoning level as it started (lib/models/reasoning.ts recordedLevel: "default" is a model's own depth under Auto,
   * "on" under On), absent in older runs. */
  reasoningLevel?: string;
  /** The largest thinking budget its requests sent (llama.cpp), null when none did; absent in older runs. */
  reasoningBudget?: number | null;
  /** Thinking tokens per request that reported or counted them: the median and the most. */
  reasoningPerRequest?: number | null;
  reasoningMax?: number | null;
  ttftMs: number | null;
  ttftMaxMs: number | null;
  firstContentMs: number | null;
  prepareMs: number;
  waitMs: number;
  queueMs?: number;
  queueRequests?: number;
  modelMs: number;
  toolsMs: number;
  reviewMs: number;
  /** Extra attempts: transport retries, context retries and stream recoveries. */
  retries: number;
  cutoffs: number;
  packedMax: number;
  forcedPacking: number;
  omittedMax: number;
  compactions: number;
};

export type RunStatus = "running" | "completed" | "stopped" | "failed" | "interrupted" | "budget_exhausted" | "needs_review";
export type PlanStep = { step: string; status: "pending" | "in_progress" | "completed" };
/** The two revisions the settings editor compares before it saves: of everything saved, and of the saved secrets. */
export type SettingsBase = { revision: string; credentialRevision: string };
/** What one save beside the settings editor did to them (lib/storage/settingsRevision.ts settingsStep). */
export type SettingsStep = { before: SettingsBase; after: SettingsBase };
export type HarnessSettings = { maxTaskRequests: number; maxRounds: number; maxRunSeconds: number; contextTokens: number; maxOutputTokens: number; reducerEndpoint: string; reducerModel: string; typeSafeEnabled: boolean; typeSafeModel: string; approvalMode: "auto" | "ask";
  hybridAgents: import("./team/hybridAgents").HybridAgents;
  /** Copy chat attachments into the workspace's attachments/ folder when a message is sent (lib/prompt/attachmentFiles.ts). */
  saveAttachments: boolean;
  /** Keep how a deleted chat's runs went and what they met on the way, as counts without any text, for the team outcome
   * report, the experience book and an owner's team card (team_outcome_archive in lib/storage/db.ts). Turning it off
   * deletes the counts kept so far. */
  keepTeamOutcomes: boolean;
  /**
   * Work that runs without the user: a scheduled run and the workers below it (lib/team/autonomy.ts). autonomyPaused:
   * nothing of it starts until the user resumes it. unattendedRequestsPerHour: the most model requests such work may
   * make in any hour, a brake on a run that loops where nobody watches; 0 means no such limit.
   * continueUnattendedRuns: a scheduled run that was interrupted, or that ended needing attention, continues once by
   * itself (lib/team/scheduledTasks.ts continuation); off unless the user turns it on.
   * continueAfterRestart: a chat whose work ended because the app was closed or died goes on by itself after the next
   * start (lib/agent/restartContinuations.ts); on unless the user turns it off.
   */
  autonomyPaused: boolean; unattendedRequestsPerHour: number; continueUnattendedRuns: boolean; continueAfterRestart: boolean;
  /**
   * The app may change a setting of the first tier by itself when the experience book shows a reason, and takes the
   * change back when the runs after it end worse (lib/review/selfAdjust.ts; the changes are records laid over the
   * user's settings, lib/storage/selfAdjustments.ts). On unless the user turns it off; off, no record applies.
   */
  adjustFromExperience: boolean;
  /**
   * The daily upkeep of memory may ask the bot's own model whether two notes that share most of their words say the
   * same, and replace such a pair by one note made of their own sentences (lib/memory/memoryMerge.ts). The app sends a
   * request to the user's model by itself with it, so it is off unless the user turns it on.
   */
  mergeSimilarNotes: boolean;
  /**
   * Jev's three jobs, each switched on its own under typeSafeEnabled (lib/storage/harnessSettings.ts jevEnabled): routing and
   * request checks before work starts, suggestions and content checks during it, and the final answer review.
   */
  jevStartChecks: boolean; jevAssistance: boolean; jevAnswerReview: boolean;
  /**
   * Which service answers Jev's questions (lib/review/jevService.ts): TypeSafe, or a decision model on this computer, a
   * llama-server that serves /v1/systemone at jevLocalUrl. Jev's questions, thresholds and routing are the same for both.
   */
  jevService: "typesafe" | "local"; jevLocalUrl: string };
/** Why Auto mode paused for a command anyway; see lib/security/commandSafety.ts. */
export type CommandRisk = { kind: "process-termination" | "deletion-outside-workspace" | "system-power" | "disk-or-registry" | "history-destroying-git" | "key-store-access" | "obfuscated-command" | "host-persistence" | "untrusted-content"; match: string; reason: string };
/** The owner, timing and complete proposed prompt for creation or an in-place edit. */
export type ScheduledTaskPreview = { bot: BotIdentity; requestedBy: BotIdentity; name: string; prompt: string; timing: string; firstRun: number; model: string; endpoint: string;
  edit?: { id: string; name: string; timing: string; nextRun: number; paused: boolean; changes: string[]; unattended: boolean };
  /** The task runs in the chat it is scheduled from, with that chat's history, and not in a chat of its own. */
  sameChat?: true;
  /**
   * Commands the bot asks to have allowed for the task (lib/tools/untrustedContent.ts), each with the places in the
   * workspace that it names as they were when the card was raised. The user allows them with the card's second
   * answer, all or some; "Create task" alone allows none. commandsAfter: what the chat had read from outside before
   * the bot asked, when it had (lib/tools/toolApprovals.ts offeredCommands).
   */
  commands?: { command: string; files: { path: string; sha256: string | null }[] }[]; commandsAfter?: string };
export type ToolApprovalRequest = { id: string; conversationId: string; runId: string; tool: string; workspace: string; args: Record<string, unknown>; created: number; handoff?: { from: BotIdentity; to: BotIdentity; reason: string }; schedule?: ScheduledTaskPreview; risk?: CommandRisk;
  /** A bot policy requiring individual consent even in Auto mode, independently of command risk. */
  requiredReason?: string;
  /** A request the built-in browser holds for an external site (lib/integrations/browserTool.ts); declining it is an answer, not a stop. */
  browser?: BrowserApprovalPreview;
  /** Server-verified relation to the run that delegated this one, for displaying its approval in the responsible parent's chat. */
  parentRunId?: string;
  /** The delegated run is a consultant or specialist rather than the coding worker. */
  teammate?: boolean;
  /**
   * The scheduled task this command can be allowed for, with the places in the workspace that it names as they were
   * when the card was raised (lib/tools/taskCommands.ts). Set by the server, only on a card that waits because of
   * outside content in a scheduled run and for a command no other rule asks about (lib/tools/toolApprovals.ts).
   */
  taskAllow?: { taskId: string; taskName: string; files: { path: string; sha256: string | null }[] } };
export type CodeProgress = { id: string; runId: string; root: string; path: string; content: string; phase: "generating" | "saved" | "not-saved"; operation: "write" | "edit"; sha256?: string };
/** What the review panel shows: a workspace file, a pasted snippet, a draft still being generated or a run's live browser view. */
export type ReviewFile = { kind: "file"; path: string; root: string; runId?: string; sha256?: string; changeId?: string; view?: "changes" | "current" };
/** The live view of a run's built-in browser session (app/BrowserView.tsx), found by its conversation. */
export type BrowserViewTarget = { kind: "browser"; conversationId: string; runId: string;
  /** Server-verified coding parent hosting this child's view; the session still belongs to the child IDs above. */
  parent?: { conversationId: string; runId: string } };
export type ReviewTarget = ReviewFile | { kind: "snippet"; content: string; language: string } | (CodeProgress & { kind: "draft" }) | BrowserViewTarget;
export type AgentMemoryEntry = { id: string; bot_id: string; scope: string; key: string; value: string; author: "agent" | "user"; source_conversation_id: string | null; source_message_id: string | null; created: number; updated: number };
export type ConnectionSettings = {
  endpoints: { id: string; label: string; baseUrl: string; type: "ollama" | "openai" | "anthropic"; model: string; contextTokens: number | null; keyConfigured: boolean; apiKey?: string; removeKey?: boolean;
    /** Blank or missing means Auto. */
    reasoning?: ReasoningChoice;
    /** The further addresses of a router that serves its models on several ports (lib/models/modelAvailability.ts connectionUrls). */
    extraUrls?: string[];
    /** The connection to the llama-server this app starts: its context field sets that server's window. */
    localServer?: boolean;
    /** contextTokens is LLAMA_MAX_CTX from config.env, shown until a window is saved on the connection. */
    contextFrom?: "LLAMA_MAX_CTX";
    /** LLAMA_MAX_CTX as written, when it was below the smallest window the agent works in and contextTokens raised it. */
    contextRequested?: number }[];
  defaultModel: string;
  ollamaDiscovery?: boolean;
  searchProvider: "duckduckgo" | "brave" | "searxng" | "google" | "google-cse" | "ollama";
  ollamaSearchKeyConfigured?: boolean;
  /** The selected provider refused its saved key (lib/tools/search.ts); web_search uses DuckDuckGo until it is replaced. Read-only. */
  searchKeyRejected?: { provider: string; since: number; message: string };
  ollamaSearchApiKey?: string;
  removeOllamaSearchKey?: boolean;
  googleKeyConfigured?: boolean;
  googleApiKey?: string;
  removeGoogleKey?: boolean;
  googleSearchEngineId?: string;
  serperKeyConfigured?: boolean;
  serperApiKey?: string;
  removeSerperKey?: boolean;
  searxngUrl: string;
  braveKeyConfigured: boolean;
  braveApiKey?: string;
  removeBraveKey?: boolean;
  xSearchEndpoint: string;
  xSearchModel: string;
  xApiBotId?: string;
  xApiTokenConfigured?: boolean;
  xApiBearerToken?: string;
  removeXApiToken?: boolean;
  imageEndpoint?: string;
  imageModel?: string;
  imagePath?: string;
  imageSize?: string;
  imageAlwaysUse?: boolean;
};
/** What the reviewer did not see whole; lib/review/reviewCoverage.ts says which gaps can change a status. */
export type CoverageGap = "answer_truncated" | "request_truncated" | "evidence_truncated" | "tools_omitted" | "criteria_omitted" | "actions_truncated" | "context_trimmed" | "context_omitted" | "earlier_runs_omitted" | "attachment_truncated" | "images_omitted";
/** One typed answer per review question with the decision taken at the stored thresholds; a noul carries no confidence, a choice does. */
export type ReviewAnswer =
  | { kind: "noul"; value: number; confidence: null; decision: "yes" | "no" | "unclear" }
  | { kind: "choice"; value: string; probabilities: Record<string, number>; confidence: number; decision: string };
/**
 * problemLean and leanMass: the lean margin and a criterion's deciding mass the run was routed at (reviewRoute); reviews
 * stored without them read at 0.60 and 0.40 (storedThresholds).
 */
export type ReviewThresholds = { noulYes: number; noulNo: number; noulYesWithGap: number; choiceDecided: number; choiceConcern: number; problemLean?: number; leanMass?: number };
/** Code-facing provenance of state.evidence, same order and length; stored next to the judgment, never sent to the reviewer. */
export type EvidenceIndexEntry = { tool: string; message_id: string; tool_call_id: string | null; created: number; state: string; original_bytes: number; original_sha256: string; supplied_bytes: number; excerpted: boolean; action_excerpted: boolean; earlier_run?: boolean };
/**
 * What Jev decided over a recent window, counted from the receipts the runs already stored.
 * Reasons are question ids turned into English (reviewReason); never criterion labels or detail
 * text, both of which can quote the user's own task.
 */
export type ReviewWeek = {
  /** Start of the window, epoch ms. */
  since: number;
  days: number;
  /** Runs that finished in the window carrying a review. */
  reviewed: number;
  supported: number;
  /** Routed back for a look: a concern, or a criterion the evidence leans against. */
  needsReview: number;
  /** Completed, but Jev could not verify the answer. */
  notVerified: number;
  /** The review itself did not run. */
  unavailable: number;
  /** What the held-back runs leaned against, most frequent first. */
  reasons: { reason: string; runs: number }[];
};
export type SemanticReview = {
  /** Bounded cited claims paired with the exact source passages supplied; not whole-answer verification. */
  researchChecks?: import("./review/researchChecks").ResearchChecks;
  criteria?: Record<string, string>;
  /** earlierRuns / earlierOmitted: results of the conversation's earlier runs supplied to a follow-up, and left out (lib/review/reviewEvidence.ts). */
  evidenceBytes?: { supplied: number; original: number; omittedTools: number; earlierRuns?: number; earlierOmitted?: number };
  /** Code-computed notes that never change the status: stale research presented as current, a source that steers the reader, a served model other than the configured one. */
  advisory?: string;
  /** Phase B: typed answers with decisions. Absent on receipts written before; read them through reviewAnswers(). */
  answers?: Record<string, ReviewAnswer>;
  /** Phase B: canonical ordered list of what the review did not see whole; `coverage` is "excerpted" iff this is non-empty. */
  gaps?: CoverageGap[];
  /** Phase B: the thresholds the stored decisions were taken at, and since 2026-10-01 the run was routed at, so receipts stay interpretable after they are retuned. */
  thresholds?: ReviewThresholds;
  evidenceIndex?: EvidenceIndexEntry[];
  /** Phase B: recorded for measurement (the reviewer is English-primary); never used in the verdict. */
  language?: "cs" | "en" | "other";
  status: "supported" | "concern" | "uncertain" | "unavailable";
  model: string; probabilities: Record<string, number>; coverage: "complete" | "excerpted";
  detail: string; inputHash: string; ms: number; usage: { input_tokens: number; output_tokens: number } | null;
};
/** The task contract and its check vocabulary live in lib/harness/ (pure modules, reusable outside this app). */
export type BrowserCheckStep = import("./harness/checks").BrowserStep;
/** A check as written: a contract check (with id) or a harness-made check such as a project test or an artifact check. */
export type AcceptanceCheck = import("./harness/checks").CheckSpec & { description: string; id?: string };
export type ReviewObligation = import("./harness/contract").ReviewObligation;
export type TaskContract = import("./harness/contract").TaskContract;
/** checkId: the contract check this result belongs to; absent for project and artifact checks the harness adds. */
export type CheckResult = { checkId?: string; check: AcceptanceCheck; passed: boolean; detail: string; evidence: unknown };
export type Verification = { passed: boolean; results: CheckResult[]; checkedAt: number; contractHash?: string; artifacts?: { path: string; sha256: string; bytes: number }[];
  /** Run-scoped receipt for a blind reconstruction that agreed with all requested file digests. */
  sourceComparison?: string;
  /** Digest of what the checks ran on (verificationInputsDigest, lib/review/verification.ts). Equal later: a rerun would repeat the result. */
  inputs?: string;
  /** Stop after a settled check retains its unsuccessful receipt, never freshness or completion. */
  cancelled?: true;
  /** checksPassed: every executed check passed. acceptanceCoverage: which requirements those results prove. */
  checksPassed?: boolean; acceptanceCoverage?: import("./harness/contract").ContractStatus;
  projectChecks?: { notes: string[]; configFiles: { path: string; sha256: string; bytes: number; missing?: true }[] } };
export type RunReceipt = {
  jevUsage?: import("./review/jevUsageTypes").JevUsageSummary;
  /** An explicit workflow exemption, not a successful semantic judgment or a test result. */
  jevReview?: { applicability: "not_applicable"; reason: "coding_orchestration" | "screen_evidence" | "image_evidence" | "scheduled_task" };
  /** Direct coding children of this attempt only; counts come from their saved receipts, never parent authorship. */
  codingWorkers?: { runId: string; conversationId: string; status: RunStatus; recordedChanges: number | null }[];
  task?: { taskId: string; attempt: number; ownerBotId: string; roundsUsed: number; roundLimit: number; roundsRemaining: number | null; contractVersion: number; state: string } | null;
  operations?: { id: string; tool: string; state: string; started: number; ended: number | null; detail: string }[];
  status: RunStatus; objective: string; userRequest: string; workspace: string;
  error?: string;
  changes: { path: string; sha256: string; operation: string; changeId?: string }[];
  /** Declared and observed deliverables. Their presence does not prove this run authored or changed them. */
  artifacts?: { path: string; sha256: string; bytes: number; producer: string; runId?: string }[];
  /** Pictures the run only looked at (view_image). Not changes - nothing was written - but they are what it had to
   *  show when it wrote nothing, so the review panel falls back to the last of them (lib/client/chatTurns.ts). */
  viewed?: { path: string; sha256?: string }[];
  /** background: left running by run_command (its run stops it), so the tool result has no exit code. */
  commands: { command: string; exitCode: number | null; timedOut: boolean; cancelled: boolean; background?: boolean }[];
  sources: { url: string; title: string }[];
  /** recovered: a successful later call matched the recorded action fingerprint; resolvedBy names its call ID. */
  failures: { tool: string; class: string; detail: string; recovered?: true; callId?: string; inputHash?: string; resolvedBy?: string }[];
  contract: TaskContract | null; verification: Verification | null; semanticReview: SemanticReview | null; stats: RunStats | null;
};
export type AgentRun = {
  cancel_requested?: number | null;
  cancel_reason?: string;
  bot_snapshot?: string;
  id: string;
  conversation_id: string;
  status: RunStatus;
  workspace: string;
  endpoint: string;
  model: string;
  started: number;
  ended: number | null;
  error: string;
  stats: string;
  receipt?: string;
};

/** One endpoint and whatever it is currently serving, for the picker. */
export type EndpointModels = {
  id: string;
  label: string;
  type: string;
  baseUrl: string;
  models: string[];
  error: string | null;
  /** Addresses of a connection with several that listed nothing while another one did (lib/models/modelDiscovery.ts). */
  skipped?: string[];
  /** The connection's Reasoning choice; absent means Auto (a network-discovered Ollama server has no setting). */
  reasoning?: ReasoningChoice;
  /** The connection to the llama-server this app starts. */
  localServer?: boolean;
  /** LLM_ENABLE_THINKING=false: Auto means Off on every connection. */
  thinkingOff?: boolean;
  /** What the server reports about each model's thinking, where known, so the model menu can say what a model really gets. */
  thinking?: Record<string, ModelThinking>;
};

/** A participant selected by the run, without any task text or tool arguments. */
export type RunParticipant = {
  role: "owner" | "teammate" | "coding" | "advisor" | "reviewer";
  name: string; model: string; connection: string;
};

/** Everything the UI can receive over the SSE channel. */
export type StreamEvent =
  | { type: "speaker"; messageId: string; bot: BotIdentity }
  | { type: "handoff"; messageId: string; handoff: BotHandoff }
  | { type: "code_preview"; preview: CodeProgress }
  // The run's browser opened a page: the review panel shows its live view (frames come over HTTP, never in the stream).
  | ({ type: "browser_view" } & Omit<BrowserViewTarget, "kind">)
  // `icon` names a glyph in lib/client/icons.ts. Sent with the event rather than
  // worked out on the client from the label: deriving it from wording would
  // break the first time a label is reworded.
  | {
      type: "stage";
      participant?: RunParticipant;
      loadingModel?: boolean;
      id: string;
      label: string;
      detail?: string;
      taskPhase?: RunTaskPhase;
      icon?: string;
      attachments?: Attachment[];
      state: ToolStageState;
    }
  | { type: "thinking"; delta: string }
  // Where the kiosk sent one finished answer card, a chat sends the reply a
  // token at a time. Everything else in this union is unchanged.
  | { type: "delta"; text: string }
  | { type: "replace_reply"; text: string; rejectedMessageId?: string; reason?: string }
  | { type: "correction"; messageId: string; reason: string; reviewCorrection?: ReviewCorrection }
  | { type: "answer_revision"; messageId: string; reviewRevision: ReviewRevision }
  | { type: "stats"; stats: RunStats }
  // The model's own one-line summary of what this conversation is about,
  // asked for once, after the first reply.
  | { type: "title"; title: string }
  // The roster changed during this run (create_bot). The client reloads it; the bot itself is not sent,
  // because a profile carries its avatar image and this only needs to say "look again".
  | { type: "bots" }
  | { type: "run"; run: AgentRun }
  | { type: "plan"; steps: PlanStep[] }
  | { type: "contract"; contract: TaskContract }
  /** promptCost: size and expected wait of a prompt large enough to be worth saying out loud (lib/prompt/promptCost.ts).
   *  Absent for an ordinary request, and its `seconds` is null where the provider reports no prompt/eval split. */
  | { type: "context"; estimatedTokens: number; limit: number; omittedMessages: number; promptCost?: { tokens: number; seconds: number | null } }
  | { type: "error"; message: string }
  // A message the user typed while the agent worked, delivered at the start of a round (lib/agent/steering.ts).
  | { type: "user_message"; messageId: string; queueId: string; content: string }
  // Where the sent attachments' originals were saved in the workspace, by the ids the composer sent them with.
  | { type: "attachment_files"; files: { id: string; path?: string; error?: string }[] }
  | { type: "done" };

export type Emit = (event: StreamEvent) => void;
