import { STAGE_LABELS, STAGE_ICONS } from "../tools/toolMetadata";
import { DEFAULT_BOT, type BotIdentity, type BotHandoff } from "../team/botTypes";
import { runHasOnlyPartialReview } from "../review/reviewPresentation";
import type { ResponsePart, ResponseStep } from "./responsePresentation";
import { decodeAnswerDetail } from "../agent/answerRevision";
import { deepEqual } from "../platform/deepEqual";
import type { AgentRun, Attachment, BrowserViewTarget, ChatMessage, CodeProgress, Conversation, PlanStep, ReviewFile, ReviewTarget, RunReceipt, RunStats, TaskContract } from "../types";

/**
 * React-free mapping from persisted conversation data to the presentation
 * model the chat renders. Moved out of app/page.tsx so it can be unit-tested
 * under node:test; nothing here touches the DOM, fetch or React state.
 */
export type Stage = ResponseStep & { botId?: string };
/** Enriched by the conversation API; the SQLite run row remains scalar-only. */
export type PresentedRun = AgentRun & { coding?: { orchestratorBotId: string; workerBotId: string } };

/**
 * One exchange, kept rather than replaced. Tool stages stay available in the
 * expandable activity history above the conversation.
 */
export type Turn = {
  responses?: ResponsePart[];
  id: string;
  /** Persisted user message anchor for opening a result from global chat search. */
  questionMessageId?: string;
  question: string;
  attachments: Attachment[];
  stages: Stage[];
  thinking: string;
  reply: string;
  stats: RunStats | null;
  error: string | null;
  done: boolean;
  run?: PresentedRun;
};

export type StoredMessage = ChatMessage & {
  id?: string;
  bot?: BotIdentity;
  handoff?: BotHandoff;
  runId?: string;
  reasoning?: string;
  state?: string;
  /** On a rejected round, why it was withdrawn - the same sentence the live event carried. */
  detail?: string;
  toolCalls?: { id: string; name: string; detail?: string; state?: Stage["state"]; attachments?: Attachment[] }[];
};

/** The shape GET /api/conversations/[id] returns and the reopened-run poll reads. */
export type SnapshotCodePreview = CodeProgress & { parentRunId?: string };
export type ConversationSnapshot = { conversation: Conversation; messages: StoredMessage[]; runs: PresentedRun[]; plan: PlanStep[]; contract: TaskContract | null; codePreview?: SnapshotCodePreview; browserView?: BrowserViewTarget };

/** A coding parent can verify a worker's HTML without writing it itself. Deliver
 * that recorded result without relying on a Markdown link or claiming worker
 * authorship. Never revive a previous task's verification or infer a filename.
 * Opening remains an explicit user action, checked against these bytes by the API. */
export function websiteArtifactsFromRun(run: AgentRun, saved?: RunReceipt | null): ReviewFile[] {
  if (run.status !== "completed" || !run.id || !run.workspace || !Number.isFinite(run.started) || !Number.isFinite(run.ended)) return [];
  try {
    const receipt = saved === undefined ? JSON.parse(run.receipt || "null") as RunReceipt | null : saved;
    const verification = receipt?.verification;
    if (receipt?.workspace !== run.workspace || verification?.passed !== true || !Number.isFinite(verification.checkedAt)
      || verification.checkedAt < run.started || verification.checkedAt > run.ended!
      || !/^[a-f0-9]{64}$/i.test(verification.contractHash ?? "") || !Array.isArray(verification.artifacts)
      || !Array.isArray(verification.results) || !verification.results.length || verification.results.some(check => check?.passed !== true)) return [];
    const files = new Map<string, ReviewFile>();
    for (const item of verification.artifacts) {
      if (!item || typeof item.path !== "string" || !/\.html?$/i.test(item.path)
        || /[\u0000-\u001f\u007f:?#]/.test(item.path) || /^[\\/]/.test(item.path)
        || !/^[a-f0-9]{64}$/i.test(item.sha256) || !Number.isSafeInteger(item.bytes) || item.bytes <= 0) continue;
      const parts = item.path.replaceAll("\\", "/").split("/");
      if (parts.some(part => part === "..")) continue;
      const path = parts.filter(part => part && part !== ".").join("/");
      if (path) files.set(path, { kind: "file", path, root: run.workspace, runId: run.id, sha256: item.sha256, view: "current" });
    }
    return [...files.values()];
  } catch { return []; }
}

/**
 * The document a finished run opens in the review panel: its last written document or image. A browser screenshot is
 * evidence the run took, not its document, so it never counts; and when the panel ended on one (the run's last change),
 * the run's own last written file opens instead, whatever its type.
 */
/** Observed outputs are reviewable even when checks failed; the label makes no authorship/success claim. */
export function declaredArtifactsFromRun(run: AgentRun, saved?: RunReceipt | null): ReviewFile[] {
  if (run.status === "running" || !run.workspace || !run.id) return [];
  try {
    const receipt = saved === undefined ? JSON.parse(run.receipt || "null") as RunReceipt | null : saved;
    if (receipt?.workspace !== run.workspace || !Array.isArray(receipt.artifacts)) return [];
    const files = new Map<string, ReviewFile>();
    for (const item of receipt.artifacts) {
      if (!item || typeof item.path !== "string" || /[\u0000-\u001f\u007f:?#]/.test(item.path) || /^[\\/]/.test(item.path)
        || !/^[a-f0-9]{64}$/i.test(item.sha256) || !Number.isSafeInteger(item.bytes) || item.bytes < 0) continue;
      const parts = item.path.replaceAll("\\", "/").split("/");
      if (parts.some(part => part === "..")) continue;
      const path = parts.filter(part => part && part !== ".").join("/");
      if (path) files.set(path, { kind: "file", path, root: run.workspace, runId: run.id, sha256: item.sha256, view: "current" });
    }
    return [...files.values()];
  } catch { return []; }
}

/** The pictures the rows under an answer know (isImage in app/ArtifactPreview.tsx) and view_image reads. */
const PICTURE = /\.(png|jpe?g|webp|gif)$/i;

/**
 * The files under an answer that Open hands to the desktop only as the bytes the run recorded (POST /api/artifacts
 * refuses one that has changed since): its verified websites, and the outputs it declared without recording a change
 * of them or looking at them as a picture. Every other file listed there - one the run changed, a picture it looked
 * at - opens as it is now. A later turn usually writes the same file again, and Open on the earlier turn would
 * otherwise refuse it. The row's review button keeps the recorded hash either way, and the panel says when the file
 * has changed since.
 *
 * A picture a command made and the run then looked at is both a declared output and a viewed picture. Before the
 * redesign it had two rows, one refusing a changed file and one opening it. The one row it has now follows the
 * second, so nothing that could be opened then is refused now; following the first instead is this one exclusion.
 */
export function recordedOpenPaths(run: AgentRun, receipt: RunReceipt): Set<string> {
  const changed = new Set(receipt.changes.map(change => change.path.replaceAll("\\", "/")));
  const seen = new Set((receipt.viewed ?? []).map(picture => picture.path.replaceAll("\\", "/")).filter(path => PICTURE.test(path)));
  const unchanged = declaredArtifactsFromRun(run, receipt).filter(file => !changed.has(file.path) && !seen.has(file.path));
  return new Set([...websiteArtifactsFromRun(run, receipt), ...unchanged].map(file => file.path));
}

export function artifactFromRun(run: AgentRun): ReviewTarget | null {
  if (run.status === "running" || !run.receipt) return null;
  const website = websiteArtifactsFromRun(run)[0];
  if (website) return website;
  try {
    const receipt = JSON.parse(run.receipt);
    const changes: { path: string; sha256?: string; operation?: string }[] = receipt.changes ?? [];
    const own = changes.filter(item => item.operation !== "browser");
    const change = [...own].reverse().find(item => /\.(md|markdown|png|jpe?g|webp|gif)$/i.test(item.path)) ?? (changes.at(-1)?.operation === "browser" ? own.at(-1) : undefined);
    // No document of its own, but it looked at a picture: that is what the run has to show, and it is how a render
    // fetched by a command reaches the panel at all. A written document still wins.
    const viewed: { path: string; sha256?: string }[] = receipt.viewed ?? [];
    const declared = declaredArtifactsFromRun(run, { ...receipt,
      artifacts: Array.isArray(receipt.artifacts) ? receipt.artifacts.filter((item: { producer?: string }) => item?.producer !== "browser") : [] });
    const target = change ?? declared.at(-1) ?? viewed.at(-1);
    return target ? { kind: "file", path: target.path, root: run.workspace, runId: run.id, sha256: target.sha256 } : null;
  } catch { return null; }
}

export function previewTarget(preview: CodeProgress): ReviewTarget {
  return preview.phase === "saved" ? { kind: "file", path: preview.path, root: preview.root, runId: preview.runId, sha256: preview.sha256 } : { ...preview, kind: "draft" };
}

/** The turn a new user message starts with, before any stream event arrives. */
export function newTurn(id: string, question: string, attachments: Attachment[]): Turn {
  return { id, question, attachments, stages: [], thinking: "", reply: "", stats: null, error: null, done: false };
}

/**
 * A fresh snapshot of the same conversation that shares every turn which did not change.
 * The observed-run poll and the recovery after each run rebuild all turns from the server; without sharing, every
 * turn is a new object, the whole chat re-renders (about 0.4 s for 40 long turns) and the live turn remounts because
 * its id changes. A turn at the same position with the same question keeps the id it had.
 */
export function reconcileTurns(previous: Turn[], next: Turn[]): Turn[] {
  let changed = previous.length !== next.length;
  const turns = next.map((turn, index) => {
    const old = previous[index];
    if (!old || old.question !== turn.question) { changed = true; return turn; }
    const candidate = turn.id === old.id ? turn : { ...turn, id: old.id };
    if (deepEqual(old, candidate)) return old;
    changed = true;
    return candidate;
  });
  return changed ? turns : previous;
}

export const findActiveRun = (runs?: PresentedRun[]): PresentedRun | undefined => runs?.find(run => run.status === "running");

/** The preview a fresh snapshot opens: the active run's draft, or the last finished run's artifact. */
export function snapshotPreview(runs: PresentedRun[] | undefined, codePreview: SnapshotCodePreview | undefined): ReviewTarget | null {
  const active = findActiveRun(runs);
  if (active) {
    const belongs = codePreview && (codePreview.runId === active.id || (active.coding && codePreview.parentRunId === active.id));
    return belongs ? previewTarget(codePreview) : null;
  }
  return runs?.length ? artifactFromRun(runs.at(-1)!) : null;
}

/**
 * A user turn can now span several assistant messages - the rounds the agent
 * took - so prose accumulates and tool calls become the step trail.
 */
/** What a rebuilt conversation can say about a withdrawn round: the reason travelled with the live event, not the row. */
const WITHDRAWN_NOTE = "Replaced during the run.";

export function toTurns(messages: StoredMessage[], runs: PresentedRun[] = []): Turn[] {
  // Historical revisions predate structured metadata. Bind only actual reviewed,
  // no-tool candidates in the same run; an intervening progress update is not a replacement.
  const reviewedCandidates = new Set<string>(), candidates = new Map<string, string>();
  for (const message of messages) {
    const key = message.runId ?? "";
    if (message.role === "user") candidates.delete(key);
    if (message.role !== "assistant") continue;
    if (message.content.trim() && !message.toolCalls?.length && message.id) candidates.set(key, message.id);
    if (message.toolCalls?.some(call => call.name === "review_answer")) {
      const id = candidates.get(key);
      if (id) reviewedCandidates.add(id);
      candidates.delete(key);
    }
  }
  const turns: Turn[] = [];
  // A run's receipt holds only its last review, so only that step may be read from it: a concern on an answer that was
  // withdrawn and repaired keeps the warning it was stored with, whatever the review of the repaired answer said.
  const lastReview = new Map<string, string>();
  for (const message of messages) for (const call of message.toolCalls ?? []) if (call.name === "review_answer" && message.runId) lastReview.set(message.runId, call.id);

  for (const message of messages) {
    if (message.role === "user") {
      // A message delivered during a run (lib/agent/steering.ts) belongs to the same run: the receipt, stats and error move to the latest turn.
      const previous = turns.at(-1);
      if (previous && message.runId && previous.run?.id === message.runId) { previous.run = undefined; previous.stats = null; previous.error = null; previous.done = true; }
      turns.push({
        id: `turn-${turns.length}`,
        ...(message.id ? { questionMessageId: message.id } : {}),
        question: message.content,
        attachments: message.attachments ?? [],
        stages: [],
        thinking: "",
        reply: "",
        responses: [],
        stats: runs.find(run => run.id === message.runId)?.stats ? JSON.parse(runs.find(run => run.id === message.runId)!.stats) : null,
        error: runs.find(run => run.id === message.runId)?.status === "failed" ? runs.find(run => run.id === message.runId)!.error : null,
        done: runs.find(run => run.id === message.runId)?.status !== "running",
        run: runs.find(run => run.id === message.runId),
      });
      continue;
    }

    // An assistant message with no question before it would mean a corrupt
    // thread; drop it rather than render a reply to nothing.
    const last = turns[turns.length - 1];
    if (!last) continue;

    // Built once and kept twice: the turn's flat list is what the run record and the receipt read, and the same
    // steps ride along with the round that made them, so the transcript can show them where they happened.
    const steps: Stage[] = [];
    for (const call of message.toolCalls ?? []) {
      const partialReview = call.name === "review_answer" && last.run !== undefined && lastReview.get(last.run.id) === call.id && runHasOnlyPartialReview(last.run);
      steps.push({
        id: call.id,
        botId: message.bot?.id ?? DEFAULT_BOT.id,
        label: STAGE_LABELS[call.name] ?? `Running ${call.name}`,
        detail: partialReview ? "Partial review: favorable judgments on excerpts; full evidence was not verified." : call.detail || undefined,
        icon: STAGE_ICONS[call.name] ?? "search",
        attachments: call.attachments,
        // A partial review did not verify the answer, so even rows stored before "unverified" existed show its neutral mark.
        state: partialReview ? "unverified" : call.name === "review_answer" && call.state === "error" ? "warning" : call.state ?? "done",
      });
    }
    last.stages.push(...steps);

    if (message.content.trim() && message.state !== "rejected") {
      last.reply = last.reply ? `${last.reply}\n\n${message.content}` : message.content;
    }
    // A rejected row is a round the run took back. It is not the answer - last.reply above skips it - but it was on
    // the reader's screen, so it comes back folded with its reason rather than not at all (lib/client/responsePresentation.ts).
    if (message.role === "assistant" && message.state === "rejected" && message.content.trim()) {
      last.responses!.push({ id: message.id || `reply-${last.responses!.length}`, bot: message.bot ?? DEFAULT_BOT,
        content: message.content, thinking: message.reasoning || "", withdrawn: message.detail?.trim() || WITHDRAWN_NOTE });
    }
    if (message.role === "assistant" && message.state !== "rejected" && (message.content || message.reasoning || message.handoff || message.toolCalls?.length || message.state === "active")) {
      last.responses!.push({ id: message.id || `reply-${last.responses!.length}`, bot: message.bot ?? DEFAULT_BOT, content: message.content, thinking: message.reasoning || "", handoff: message.handoff,
        ...decodeAnswerDetail(message.detail, Boolean(message.id && reviewedCandidates.has(message.id))), ...(steps.length ? { steps } : {}) });
    }
    if (message.reasoning) last.thinking += message.reasoning;
  }

  for (const turn of turns) {
    let earlier: ResponsePart | undefined;
    for (const part of turn.responses ?? []) {
      if (earlier && !part.reviewRevision && !part.withdrawn && reviewedCandidates.has(part.id)) {
        part.reviewRevision = { ...earlier.reviewCorrection!, previousMessageId: earlier.id };
      }
      if (part.reviewCorrection) earlier = part;
    }
  }
  return turns;
}
