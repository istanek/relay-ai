"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { chatViewReducer, EMPTY_CHAT_VIEW } from "@/lib/client/chatView";
import { toTurns, type ConversationSnapshot, type Turn } from "@/lib/client/chatTurns";
import { cancelChatCommand, chatCommand, ChatCommandRejected, createPendingChatCommands, observeConversation, recoverChatCommand, submitChatCommand } from "@/lib/client/conversationClient";
import { consumeSentDraft, restoreUnsentDraft } from "@/lib/client/composerDraft";
import { useComposerDrafts } from "../useComposerDrafts";
import { createRunStopIntents, requestRunStop } from "@/lib/client/runStop";
import { detectLanguage } from "@/lib/prompt/responseLanguage";
import { presentResponses, type PresentedResponse } from "@/lib/client/responsePresentation";
import { CONTINUE_PROMPT, continuePrompt, runNotice } from "@/lib/review/reviewPresentation";
import { isContinuePrompt } from "@/lib/agent/continuePrompt";
import { deferredDeletes, serverHolds } from "@/lib/storage/undoableDelete";
import { createDeletionCleanupWatcher } from "@/lib/client/deletionCleanupClient";
import type { Attachment, Conversation } from "@/lib/types";
import PortableSettings from "./PortableSettings";
import PortableApproval from "./PortableApproval";
import ScreenShare, { type ScreenShareHandle } from "./ScreenShare";
import { portableJson, type PortableConfig } from "./portableTypes";
import "./portable.css";

const narrowWindow = () => matchMedia("(max-width: 780px)");
function watchWidth(change: () => void) {
  const media = narrowWindow();
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}

function Shield() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m12 3 8 3v5c0 5-5 9-8 10-3-1-8-5-8-10V6l8-3Z" /><path d="m8 12 3 3 5-6" /></svg>;
}

function FixerAvatar({ image }: { image?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  return image && failed !== image ? <img src={image} alt="" onError={() => setFailed(image)} /> : <Shield />;
}

function Copy({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { if (!copied && !failed) return; const timer = setTimeout(() => { setCopied(false); setFailed(false); }, 2000); return () => clearTimeout(timer); }, [copied, failed]);
  return <button className="pf-icon-button pf-copy" type="button" aria-label={failed ? "Could not copy" : copied ? "Copied" : "Copy message"}
    onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true)).catch(() => setFailed(true))}>
    {copied ? <span aria-hidden="true">✓</span> : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></svg>}
  </button>;
}

function Markdown({ text }: { text: string }) {
  return <div className="pf-markdown" lang={detectLanguage(text.slice(0, 2000))?.code}><ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    a: ({ href, children }) => /^https?:\/\//i.test(href ?? "") ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
    img: ({ alt }) => <span>{alt || "Image reference"}</span>,
  }}>{text}</ReactMarkdown></div>;
}

function EarlierResponse({ part }: { part: PresentedResponse }) {
  const superseded = part.earlierVersion === "superseded", touched = useRef(false);
  const [open, setOpen] = useState(!superseded);
  useEffect(() => { if (superseded && !touched.current) setOpen(false); }, [superseded]);
  return <>
    {!superseded && <p className="pf-note" role="status"><strong>{part.earlierVersion === "pending" ? "Revising after Jev review…" : "Revision not completed"}</strong></p>}
    <details className="pf-withdrawn" data-response-status="earlier-version" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary onClick={() => { touched.current = true; }}>Earlier version · {part.bot.name}</summary>
      {open && <><Markdown text={part.content} /><Copy text={part.content} />
        {part.corrected && <details><summary>Review details</summary><p>{part.corrected}</p></details>}</>}
    </details>
  </>;
}

function ConversationTurn({ turn, name, avatarImage, onContinue }: { turn: Turn; name: string; avatarImage?: string; onContinue?: (prompt: string) => void }) {
  const parts = presentResponses(turn.responses ?? [], true, !turn.done).visible.filter(part => part.content.trim());
  const active = [...turn.stages].reverse().find(stage => stage.state === "active");
  // The same outcome and the same Continue as Relay AI's run receipt (lib/review/reviewPresentation.ts). A stopped or limited
  // Fixer run used to say "Run budget exhausted · …" and offer nothing to do next (audit 2026-10-21).
  // Fixer keeps its connections in its own dialog, not in Relay's Settings.
  const notice = turn.done ? runNotice(turn.run, turn.error, "Connection & access") : null;
  const unfinished = turn.done && turn.run && turn.run.status !== "completed";
  return <article className="pf-turn">
    {/* Continue's sentence is the app's, not the user's: a marker stands in for it, as in Relay AI (app/page.tsx). */}
    {isContinuePrompt(turn.question)
      ? <div className="pf-user pf-continued">{turn.question === CONTINUE_PROMPT ? <div>Continued</div> : <details><summary>Continued · addressing the review</summary><div>{turn.question}</div></details>}</div>
      : <div className="pf-user"><div>{turn.question}</div><div className="pf-images">{turn.attachments.filter(file => file.kind === "image").map(file => <img key={file.id} src={file.data} alt={file.name} />)}</div><Copy text={turn.question} /></div>}
    <div className="pf-assistant"><div className="pf-speaker"><span className="pf-small-mark"><FixerAvatar image={avatarImage} /></span><strong>{name}</strong>{!turn.done && <span className="pf-live-label">Working</span>}</div>
      {parts.length ? parts.map(part => part.earlierVersion ? <EarlierResponse key={part.id} part={part} /> : part.withdrawn ? <details key={part.id} className="pf-withdrawn"><summary>Earlier response · {part.withdrawn}</summary><Markdown text={part.content} /></details> : <div key={part.id} className="pf-response" data-review-revision={part.reviewRevision?.action}>
        {part.revisionLabel && <p className="pf-revision" data-review-revision-label><strong>{part.revisionLabel}</strong></p>}
        <Markdown text={part.content} />{part.corrected && <p className="pf-note">Correction: {part.corrected}</p>}<Copy text={part.content} /></div>) : turn.reply ? <><Markdown text={turn.reply} /><Copy text={turn.reply} /></> : !turn.done ? <p className="pf-working" role="status">{active?.label || "Thinking…"}</p> : null}
      {!turn.done && active && (parts.length > 0 || turn.reply) && <p className="pf-working" role="status">{active.label}</p>}
      {turn.stages.length > 0 && <details className="pf-activity"><summary>Activity · {turn.stages.length} {turn.stages.length === 1 ? "step" : "steps"}</summary><ol>{turn.stages.map(stage => <li key={stage.id} className={`pf-step pf-step-${stage.state}`}><span>{stage.state === "done" ? "✓" : stage.state === "error" ? "!" : stage.state === "active" ? "…" : "·"}</span><div><strong>{stage.label}</strong>{stage.detail && <pre>{stage.detail}</pre>}</div></li>)}</ol></details>}
      {turn.error && <p className="pf-error" role="alert">{turn.error}</p>}
      {(notice || unfinished) && <div className="pf-run-notice" data-tone={notice?.tone ?? "neutral"} role="status">
        <p><strong>{notice?.title ?? `Run ${turn.run!.status.replaceAll("_", " ")}`}</strong>{notice && ` · ${notice.message}`}</p>
        {turn.run?.error && !turn.error && <p className="pf-note">{turn.run.error}</p>}
        {/* Not where Continue would meet the same failure - a refused key, a missing model (lib/review/reviewPresentation.ts). */}
        {onContinue && notice?.canContinue !== false && <button type="button" className="pf-primary" onClick={() => onContinue(continuePrompt(turn.run))}>{continuePrompt(turn.run) === CONTINUE_PROMPT ? "Continue task" : "Continue and address the review"}</button>}
      </div>}
    </div>
  </article>;
}

export default function PortablePage() {
  const [config, setConfig] = useState<PortableConfig | null>(null);
  const [startupError, setStartupError] = useState("");
  const [settings, setSettings] = useState(false);
  const [sourceTarget, setSourceTarget] = useState<HTMLSpanElement | null>(null);
  const historyDialog = useRef<HTMLDialogElement>(null);
  const compact = useSyncExternalStore(watchWidth, () => narrowWindow().matches, () => false);
  useEffect(() => { if (!compact) historyDialog.current?.close(); }, [compact]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [composers, setComposers, restoreCommandDraft, draftWarning] = useComposerDrafts("fixer");
  const composerKey = activeId ?? "new-chat";
  const draft = composers[composerKey]?.text ?? "", images = composers[composerKey]?.attachments ?? [];
  const setDraft = (text: string) => setComposers(current => ({ ...current, [composerKey]: { ...current[composerKey], text, attachments: current[composerKey]?.attachments ?? [] } }));
  const setImages = (value: Attachment[] | ((images: Attachment[]) => Attachment[])) => setComposers(current => ({ ...current,
    [composerKey]: { ...current[composerKey], text: current[composerKey]?.text ?? "", attachments: typeof value === "function" ? value(current[composerKey]?.attachments ?? []) : value } }));
  const [uploading, setUploading] = useState(false);
  const uploadLock = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const screenShare = useRef<ScreenShareHandle>(null);
  const [error, setError] = useState("");
  const [cleanupNotice, setCleanupNotice] = useState("");
  const cleanupWatcher = useRef(createDeletionCleanupWatcher()).current;
  useEffect(() => () => cleanupWatcher.cancel(), [cleanupWatcher]);
  const [sending, setSending] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [view, dispatch] = useReducer(chatViewReducer, EMPTY_CHAT_VIEW);
  const activeIdRef = useRef<string | null>(null);
  const stream = useRef<AbortController | null>(null);
  const commandInbox = useMemo(() => createPendingChatCommands(), []);
  const stopIntents = useMemo(() => createRunStopIntents(), []);
  const submittedCommand = useRef<ReturnType<typeof chatCommand> | null>(null);
  const pendingStopCommand = activeId ? commandInbox.get(activeId) ?? (submittedCommand.current?.conversationId === activeId ? submittedCommand.current : null) : null;
  const pendingRunStop = activeId ? stopIntents.pending(activeId)[0] : undefined;
  const sendLock = useRef(false);
  const deleteLock = useRef<string | null>(null);
  const historyRevision = useRef(0);
  const navigation = useRef(0);
  const transcript = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(true);
  const busy = sending || view.running || view.transport === "reconnecting" || Boolean(activeId && commandInbox.get(activeId)) || Boolean(pendingRunStop);
  const deletingActive = deletingId !== null && deletingId === activeId;

  const reloadHistory = useCallback(async (botId: string, signal?: AbortSignal) => {
    const revision = historyRevision.current;
    const data = await portableJson<{ conversations: Conversation[] }>("/api/conversations", { signal });
    const own = data.conversations.filter(conversation => conversation.bot_id === botId);
    if (mounted.current && !signal?.aborted && revision === historyRevision.current) setConversations(own);
    return own;
  }, []);

  const loadConversation = useCallback(async (id: string, botId: string, signal?: AbortSignal) => {
    if (deleteLock.current === id) return;
    void screenShare.current?.stop({ reason: "chat_changed" });
    const ticket = ++navigation.current;
    activeIdRef.current = id; setActiveId(id); setError(""); following.current = true;
    dispatch({ type: "detach" }); dispatch({ type: "loading", loading: true });
    try {
      const snapshot = await portableJson<ConversationSnapshot>(`/api/conversations/${encodeURIComponent(id)}`, { signal });
      if (!mounted.current || ticket !== navigation.current || signal?.aborted) return;
      if (snapshot.conversation.bot_id !== botId) throw new Error("This chat belongs to a different bot.");
      dispatch({ type: "opened", snapshot, turns: toTurns(snapshot.messages, snapshot.runs) });
    } catch (caught) {
      if (mounted.current && ticket === navigation.current && !signal?.aborted) setError(caught instanceof Error ? caught.message : "Could not open the chat.");
    } finally {
      if (mounted.current && ticket === navigation.current && !signal?.aborted) dispatch({ type: "loading", loading: false });
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    const startupNavigation = navigation.current;
    const start = async () => {
      try {
        const next = await portableJson<PortableConfig>("/api/portable", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setConfig(next); setSettings(!next.configured);
        const chats = await reloadHistory(next.bot.id, controller.signal);
        if (!controller.signal.aborted && navigation.current === startupNavigation && !sendLock.current && chats[0]) await loadConversation(chats[0].id, next.bot.id, controller.signal);
      } catch (caught) { if (!controller.signal.aborted) setStartupError(caught instanceof Error ? caught.message : "Could not start Fixer."); }
    };
    void start();
    return () => { mounted.current = false; controller.abort(); stream.current?.abort(); };
  }, [loadConversation, reloadHistory]);

  // Reopened and disconnected views observe the server; a transport ending never completes a task.
  useEffect(() => {
    if (!activeId || (!view.running && view.transport !== "reconnecting" && !commandInbox.get(activeId) && !stopIntents.pending(activeId).length) || sending) return;
    const controller = new AbortController();
    const dispose = observeConversation({ signal: controller.signal,
      refresh: async () => {
        for (const intent of stopIntents.pending(activeId)) {
          await requestRunStop(intent.runId!, () => undefined);
          stopIntents.acknowledge(activeId, intent.runId!);
        }
        const pendingCommand = commandInbox.get(activeId);
        if (pendingCommand) {
          try {
            const cancellation = await recoverChatCommand(pendingCommand, controller.signal);
            commandInbox.finish(pendingCommand, Boolean(cancellation), () => { if (cancellation && !cancellation.accepted) restoreCommandDraft(pendingCommand); });
          }
          catch (caught) {
            if (!(caught instanceof ChatCommandRejected)) throw caught;
            commandInbox.finish(pendingCommand, caught.code === "command_cancelled", () => restoreCommandDraft(pendingCommand));
            if (!controller.signal.aborted && activeIdRef.current === activeId) setError(caught.message);
          }
        }
        const snapshot = await portableJson<ConversationSnapshot>(`/api/conversations/${encodeURIComponent(activeId)}`, { signal: controller.signal });
        if (!controller.signal.aborted && activeIdRef.current === activeId) dispatch({ type: "polled", snapshot, turns: toTurns(snapshot.messages, snapshot.runs) });
      }, failed: () => dispatch({ type: "streamDetached" }) });
    return () => { controller.abort(); dispose(); };
  }, [activeId, view.running, view.transport, sending, commandInbox, stopIntents, restoreCommandDraft]);

  useEffect(() => {
    const node = transcript.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }, [view.turns, view.running, view.conversationLoading, activeId]);

  const newChat = () => {
    if (busy || sendLock.current) return;
    void screenShare.current?.stop({ reason: "chat_changed" });
    navigation.current++; activeIdRef.current = null; setActiveId(null); setError("");
    dispatch({ type: "detach" }); following.current = true; input.current?.focus();
  };

  const removeConversation = async (chat: Conversation) => {
    // Sent when its Undo time is up, after any deletion still on its way (lib/storage/undoableDelete.ts). The chat is back in the
    // list by then, so a refusal says why instead of leaving it there without a word (review 2026-10-21).
    const refusal = deleteLock.current ? "Another chat is still being deleted." : (activeIdRef.current === chat.id ? busy || sendLock.current : chat.running) ? "Stop its run first." : "";
    if (refusal) { if (mounted.current) setError(`Could not delete "${chat.title}": ${refusal}`); return; }
    deleteLock.current = chat.id; setDeletingId(chat.id); setError("");
    try {
      const result = await portableJson<{ deletedConversationIds?: string[]; cleanup?: { id: string; pending: boolean; error?: string } }>(`/api/conversations/${encodeURIComponent(chat.id)}`, { method: "DELETE" });
      if (!mounted.current) return;
      if (result.cleanup?.id) {
        const pending = `“${chat.title}” history deleted. Related cleanup is not yet confirmed; Fixer will retry automatically.`;
        setCleanupNotice(pending);
        void cleanupWatcher.watch({ cleanupId: result.cleanup.id, progress: state => {
          if (mounted.current) setCleanupNotice(state.error ? pending : `“${chat.title}” history deleted. Cleaning saved history copies…`);
        } }).then(outcome => {
          if (mounted.current && outcome.isCurrent()) setCleanupNotice(outcome.state === "done" ? "" : pending);
        });
      }
      const removed = new Set([chat.id, ...(Array.isArray(result.deletedConversationIds) ? result.deletedConversationIds.filter(id => typeof id === "string") : [])]);
      // An older list request must not restore the chat after deletion succeeds.
      historyRevision.current++;
      setConversations(current => current.filter(item => !removed.has(item.id)));
      setComposers(current => Object.fromEntries(Object.entries(current).filter(([id]) => !removed.has(id))), false, [...removed]);
      // Navigation may have changed while the server was deleting a background chat.
      if (activeIdRef.current && removed.has(activeIdRef.current)) {
        void screenShare.current?.stop({ reason: "chat_changed" });
        navigation.current++; activeIdRef.current = null; setActiveId(null);
        dispatch({ type: "detach" }); following.current = true; requestAnimationFrame(() => input.current?.focus());
      }
    } catch (caught) {
      if (mounted.current) setError(`Could not delete "${chat.title}": ${caught instanceof Error ? caught.message : "Try again."}`);
    } finally {
      deleteLock.current = null;
      if (mounted.current) setDeletingId(null);
    }
  };

  // One click on × deleted at once. The chat now leaves the list and is deleted UNDO_DELETE_MS later, with Undo until
  // then (lib/storage/undoableDelete.ts, audit 2026-10-21); the chat on screen leaves it as after a deletion.
  const removeRef = useRef(removeConversation);
  removeRef.current = removeConversation;
  const [pendingDelete, setPendingDelete] = useState<{ chat: Conversation; wasActive: boolean } | null>(null);
  const deletes = useMemo(() => deferredDeletes<{ chat: Conversation; wasActive: boolean }>(item => removeRef.current(item.chat), setPendingDelete), []);
  // The server knows what is held, and deletes it if Fixer closes within the Undo time (lib/storage/heldDeletions.ts).
  const holdOnServer = useMemo(() => serverHolds(), []);
  useEffect(() => {
    const leave = () => { const item = deletes.take(); if (item) void fetch(`/api/conversations/${encodeURIComponent(item.chat.id)}`, { method: "DELETE", keepalive: true }).catch(() => {}); };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [deletes]);
  const scheduleRemove = (chat: Conversation) => {
    if (deleteLock.current || (activeIdRef.current === chat.id ? busy || sendLock.current : chat.running)) return;
    const wasActive = activeIdRef.current === chat.id;
    if (wasActive) {
      void screenShare.current?.stop({ reason: "chat_changed" });
      navigation.current++; activeIdRef.current = null; setActiveId(null);
      dispatch({ type: "detach" }); following.current = true;
    }
    deletes.schedule({ chat, wasActive });
    holdOnServer(chat.id, { forget: false });
  };
  const undoRemove = () => { const item = deletes.undo(); if (item) holdOnServer(item.chat.id, null); if (item?.wasActive && config) void loadConversation(item.chat.id, config.bot.id); };

  const attachImages = async (files: File[], clipboard = false) => {
    if (!files.length || busy || uploadLock.current || view.conversationLoading || deletingActive || !config?.configured) return;
    if (files.length + images.length > 20) { setError("Attach at most 20 images."); return; }
    const ticket = navigation.current;
    uploadLock.current = true; setUploading(true); setError("");
    try {
      const form = new FormData();
      files.forEach(file => form.append("files", file));
      if (clipboard) form.append("source", "clipboard");
      const response = await fetch("/api/upload", { method: "POST", body: form });
      const data: { attachments?: Attachment[]; failures?: string[]; error?: string } = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not attach the image.");
      if (!mounted.current || navigation.current !== ticket) return;
      setImages(current => [...current, ...(data.attachments ?? []).filter(file => file.kind === "image")]);
      if (data.failures?.length) setError(data.failures.join(" "));
    } catch (caught) {
      if (mounted.current && navigation.current === ticket) setError(caught instanceof Error ? caught.message : "Could not attach the image.");
    } finally {
      uploadLock.current = false;
      if (mounted.current) setUploading(false);
    }
  };

  // `resume`: Continue on a stopped or limited run, which goes on with the same task as in Relay AI and leaves the
  // draft and the attached images alone.
  const send = async (event?: FormEvent, resume?: string) => {
    event?.preventDefault();
    const question = resume ?? draft.trim();
    if (!config?.configured || (!question && !images.length) || busy || uploadLock.current || sendLock.current || view.conversationLoading || (activeIdRef.current !== null && deleteLock.current === activeIdRef.current)) return;
    if (activeIdRef.current) stopIntents.userSend(activeIdRef.current);
    const attachments = resume ? [] : images;
    navigation.current++;
    sendLock.current = true; setSending(true); setError(""); following.current = true;
    submittedCommand.current = null;
    const controller = new AbortController(); stream.current = controller;
    const turnId = `portable-${crypto.randomUUID()}`;
    let id = activeIdRef.current;
    let accepted = false;
    let addedTurn = false, rejectedBeforeRun = false;
    let command: ReturnType<typeof chatCommand> | undefined;
    try {
      if (!id) {
        const data = await portableJson<{ conversation: Conversation }>("/api/conversations", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bot_id: config.bot.id }), signal: controller.signal,
        });
        if (!mounted.current || controller.signal.aborted) return;
        id = data.conversation.id; activeIdRef.current = id; setActiveId(id);
        historyRevision.current++;
        setConversations(current => [data.conversation, ...current.filter(chat => chat.id !== id)]);
        dispatch({ type: "conversationCreated", conversation: data.conversation });
      }
      dispatch({ type: "runStarted", resume: Boolean(resume) });
      dispatch({ type: "turnAdded", id: turnId, question, attachments }); addedTurn = true;
      if (!resume) setComposers(current => ({ ...current, [composerKey]: consumeSentDraft({ text: draft, attachments }, current[composerKey]) }));
      command = chatCommand({ conversationId: id, message: { content: question, attachments }, keepCurrentBot: true, ...(resume ? { resume: true } : {}) });
      commandInbox.remember(command);
      submittedCommand.current = command;
      await submitChatCommand(command, { signal: controller.signal, accepted: () => { accepted = true; commandInbox.finish(command!); }, event: update => {
        if (!mounted.current || activeIdRef.current !== id) return;
        if (update.type === "title") setConversations(current => current.map(chat => chat.id === id ? { ...chat, title: update.title } : chat));
        else dispatch({ type: "streamEvent", turnId, conversationId: id!, fallbackBotId: config.bot.id, event: update });
      } });
    } catch (caught) {
      if (!mounted.current || controller.signal.aborted) return;
      rejectedBeforeRun = caught instanceof ChatCommandRejected || !addedTurn;
      if (rejectedBeforeRun && command) commandInbox.finish(command, caught instanceof ChatCommandRejected && caught.code === "command_cancelled", () => restoreCommandDraft(command!));
      setError(rejectedBeforeRun ? (caught instanceof Error ? caught.message : "Could not start the request.") : "The connection was interrupted. Checking the saved task; no new task will be started.");
      if (rejectedBeforeRun && addedTurn) dispatch({ type: "turnNotStarted", turnId });
      if (rejectedBeforeRun && !command && !accepted && !resume) setComposers(current => ({ ...current,
        [id ?? composerKey]: restoreUnsentDraft({ text: question, attachments }, current[id ?? composerKey]) }));

    } finally {
      if (mounted.current && stream.current === controller) {
        stream.current = null; sendLock.current = false; setSending(false);
        dispatch(rejectedBeforeRun ? { type: "runFinished", turnId } : { type: "streamDetached" });
        if (id && !commandInbox.get(id)) {
          try {
            const snapshot = await portableJson<ConversationSnapshot>(`/api/conversations/${encodeURIComponent(id)}`);
            if (mounted.current && activeIdRef.current === id && !stream.current) dispatch({ type: "recovered", snapshot, turns: toTurns(snapshot.messages, snapshot.runs) });
          } catch { if (mounted.current && activeIdRef.current === id) setError("Could not refresh the saved run. Reopen this chat to check its status."); }
        }
        if (mounted.current) { void reloadHistory(config.bot.id).catch(() => setError("Could not refresh chat history.")); input.current?.focus(); }
      }
    }
  };

  const stop = async () => {
    const targetRunId = view.runId || pendingRunStop?.runId;
    if (view.stopping || (!targetRunId && !pendingStopCommand)) return;
    const ticket = navigation.current;
    dispatch({ type: "stopping", stopping: true }); setError("");
    try {
      if (targetRunId && activeId) {
        stopIntents.stop(activeId, targetRunId);
        const cancellation = requestRunStop(targetRunId, () => screenShare.current?.stop());
        const observer = stream.current; stream.current = null; observer?.abort(); sendLock.current = false; setSending(false);
        dispatch({ type: "streamDetached" });
        await cancellation;
        stopIntents.acknowledge(activeId, targetRunId);
      }
      else if (pendingStopCommand) {
        commandInbox.cancel(pendingStopCommand);
        const cancellation = cancelChatCommand(pendingStopCommand);
        const observer = stream.current; stream.current = null; observer?.abort(); sendLock.current = false; setSending(false);
        try { void screenShare.current?.stop().catch(() => {}); } catch { /* Sharing cleanup cannot delay command cancellation. */ }
        dispatch({ type: "streamDetached" });
        const result = await cancellation;
        commandInbox.finish(pendingStopCommand, true, () => { if (!result.accepted) restoreCommandDraft(pendingStopCommand); });
        if (mounted.current && navigation.current === ticket) dispatch({ type: "streamDetached" });
      }
    }
    catch (caught) { if (mounted.current && navigation.current === ticket) { setError(caught instanceof Error ? caught.message : "Could not stop the run."); dispatch({ type: "stopping", stopping: false }); } }
  };

  if (startupError) return <main className="pf-shell pf-unavailable"><div className="pf-empty-mark"><Shield /></div><h1>Fixer is unavailable</h1><p role="alert">{startupError}</p><p>Open the app with its portable launcher, then try again.</p><button onClick={() => location.reload()}>Retry</button></main>;
  if (!config) return <main className="pf-shell pf-unavailable"><div className="pf-empty-mark"><Shield /></div><p role="status">Opening Fixer…</p></main>;
  const title = view.openedConversation?.title || "New chat";
  const listed = conversations.filter(chat => chat.id !== pendingDelete?.chat.id);
  const history = <nav className="pf-history" aria-label="Conversations">{listed.length ? listed.map(chat => {
        const running = activeId === chat.id ? busy : chat.running;
        const deleting = deletingId === chat.id;
        return <div key={chat.id} className="pf-history-row" aria-busy={deleting || undefined}>
          <button type="button" className="pf-history-open" disabled={busy || deleting} aria-current={activeId === chat.id ? "page" : undefined}
            onClick={() => { historyDialog.current?.close(); void loadConversation(chat.id, config.bot.id); }}>
            <span>{chat.title}</span>{running && <i aria-label="Running" />}
          </button>
          <button type="button" className="pf-icon-button pf-history-delete" aria-label={`Delete chat: ${chat.title}`}
            disabled={Boolean(running) || deletingId !== null} onClick={() => { historyDialog.current?.close(); scheduleRemove(chat); }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>;
      }) : <p className="pf-note">Your chats appear here.</p>}</nav>;
  const access = config.bot.computerAccess.commands === "ask" ? "Repairs require approval" : "Read-only diagnostics";
  return <main className="pf-shell">
    <aside className="pf-sidebar">
      <div className="pf-brand">
        <span className="pf-brand-mark"><FixerAvatar image={config.bot.avatarImage} /></span>
        <strong>{config.bot.name}</strong>
      </div>
      <button type="button" className="pf-new-chat" disabled={busy} onClick={newChat}><span aria-hidden="true">＋</span> New chat</button>
      <button type="button" className="pf-history-button" onClick={() => historyDialog.current?.showModal()}>History</button>
      <span className="pf-history-label">History</span>
      {!compact && history}
    </aside>
    <dialog ref={historyDialog} className="pf-history-dialog" aria-label="Chat history">
      <header><strong>History</strong><button type="button" onClick={() => historyDialog.current?.close()}>Close</button></header>
      {compact && history}
    </dialog>
    <section className="pf-main" aria-label="Portable chat">
      <header className="pf-header"><div><h1>{title}</h1><span>{config.connection.model || "Connect a model to begin"}</span></div><button type="button" className="pf-icon-button" aria-label="Settings" disabled={busy} onClick={() => { void screenShare.current?.stop(); setSettings(true); }}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M4 7h16M4 17h16M9 4v6M15 14v6" /></svg></button></header>
      <div ref={transcript} className="pf-transcript" role="region" aria-label="Conversation" onScroll={event => { const node = event.currentTarget; following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 100; }}>
        {view.conversationLoading ? <p className="pf-note" role="status">Loading chat…</p> : !view.turns.length ? <div className="pf-empty">
          <h2>{config.configured ? "What needs fixing?" : "Connect a model to start"}</h2>
          <p>{config.configured ? "Describe the problem or attach a screenshot." : "Use an exported Relay AI connection or set up your own."}</p>
        </div> : view.turns.map(turn => <ConversationTurn key={turn.id} turn={turn} name={config.bot.name} avatarImage={config.bot.avatarImage}
          onContinue={turn.id === view.turns.at(-1)?.id && !busy && config.configured && !deletingActive ? prompt => void send(undefined, prompt) : undefined} />)}
      </div>
      <div className="pf-composer-area">
        {activeId && view.runId && view.running && <PortableApproval key={view.runId} conversationId={activeId} runId={view.runId} />}
        {view.transport === "reconnecting" && <p className="pf-note" role="status">Reconnecting to the saved task…</p>}
        {cleanupNotice && <p className="pf-note" role="status">{cleanupNotice}</p>}
        {(draftWarning || error) && <p className="pf-error" role="alert">{draftWarning || error}</p>}
        <ScreenShare ref={screenShare} botId={config.bot.id} botName={config.bot.name} conversationId={activeId ?? undefined}
          sourceTarget={sourceTarget} onAttach={() => fileInput.current?.click()} imagesOnly model={{ endpoint: "portable", model: config.connection.model }}
          onChooseModel={() => { void screenShare.current?.stop(); setSettings(true); }} snapshotDisabled={busy}
          disabled={!config.configured || uploading || view.conversationLoading || deletingActive || settings}
          onError={setError} onSnapshot={file => attachImages([file])} ensureConversation={async () => {
            if (activeIdRef.current) return activeIdRef.current;
            const ticket = navigation.current;
            const data = await portableJson<{ conversation: Conversation }>("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bot_id: config.bot.id }) });
            if (!mounted.current || navigation.current !== ticket) throw new Error("Chat changed. Start sharing again in the selected chat.");
            activeIdRef.current = data.conversation.id; setActiveId(data.conversation.id); historyRevision.current++;
            setConversations(current => [data.conversation, ...current]); dispatch({ type: "conversationCreated", conversation: data.conversation });
            return data.conversation.id;
          }} />
        <div className="pf-images pf-pending" aria-label="Attached images">{images.map(file => <div key={file.id}><img src={file.data} alt={file.name} /><button type="button" className="pf-icon-button" aria-label={`Remove ${file.name}`} onClick={() => setImages(current => current.filter(item => item.id !== file.id))}>×</button></div>)}{uploading && <span role="status">Attaching image…</span>}</div>
        <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={event => { void attachImages(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
        {!config.configured && <button className="pf-primary" type="button" disabled={busy} onClick={() => setSettings(true)}>
          {config.vault?.locked ? "Unlock connection" : "Set up a connection"}
        </button>}
        <form className="pf-composer" hidden={!config.configured && !busy} onSubmit={event => void send(event)}>
          <span ref={setSourceTarget} className="rs-source-slot" />
          <textarea ref={input} aria-label="Message" rows={2} value={draft} placeholder="Describe the issue…"
          onPaste={event => {
            const pasted = Array.from(event.clipboardData.items).filter(item => item.kind === "file" && item.type.startsWith("image/")).map(item => item.getAsFile()).filter((file): file is File => file !== null);
            if (!pasted.length) return;
            if (!event.clipboardData.getData("text/plain")) event.preventDefault();
            void attachImages(pasted, true);
          }}
          disabled={!config.configured || view.conversationLoading || deletingActive} maxLength={200000} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!busy) event.currentTarget.form?.requestSubmit(); } }} />
          {busy ? <button type="button" className="pf-send pf-stop" aria-label="Stop run" disabled={view.stopping || (!view.runId && !pendingStopCommand && !pendingRunStop)} onClick={() => void stop()}>{view.stopping ? "…" : "■"}</button> : <button type="submit" className="pf-send" aria-label="Send message" disabled={!config.configured || (!draft.trim() && !images.length) || uploading || view.conversationLoading || deletingActive}>↑</button>}
        </form>
        <div className="pf-composer-note"><span className="pf-access-dot" />{access}</div>
      </div>
    </section>
    {pendingDelete && <div className="pf-undo-toast" role="status"><span>Deleted “{pendingDelete.chat.title}”.</span><button type="button" onClick={undoRemove}>Undo</button><button type="button" className="pf-undo-now" onClick={deletes.flush}>Delete now</button></div>}
    {settings && <PortableSettings config={config} onClose={() => setSettings(false)} onSaved={next => { setConfig(next); setSettings(false); setError(""); }} />}
  </main>;
}
