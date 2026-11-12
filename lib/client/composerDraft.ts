import type { Attachment } from "../types";

export type ComposerDraft = { text: string; attachments: Attachment[]; queuedMessageIds?: string[]; restoredCommandIds?: string[] };
export type ComposerDrafts = Record<string, ComposerDraft>;
export const EMPTY_COMPOSER_DRAFTS: ComposerDrafts = {};

/** A rejected send returns before whatever the user has typed while waiting for the server. */
export function restoreUnsentDraft(sent: ComposerDraft, current?: ComposerDraft, commandId?: string): ComposerDraft {
  if (commandId && current?.restoredCommandIds?.includes(commandId)) return current;
  return {
    text: current?.text && current.text !== sent.text ? [sent.text, current.text].filter(Boolean).join("\n\n") : sent.text,
    attachments: [...new Map([...sent.attachments, ...(current?.attachments ?? [])].map(file => [file.id, file])).values()],
    ...((sent.queuedMessageIds?.length || current?.queuedMessageIds?.length) ? { queuedMessageIds: [...new Set([...(sent.queuedMessageIds ?? []), ...(current?.queuedMessageIds ?? [])])] } : {}),
    ...((commandId || current?.restoredCommandIds?.length) ? { restoredCommandIds: [...new Set([...(current?.restoredCommandIds ?? []), ...(commandId ? [commandId] : [])])] } : {}),
  };
}

/** Clear only the submitted snapshot; a late queue claim or newer typing belongs to the next send. */
export function consumeSentDraft(sent: ComposerDraft, current?: ComposerDraft): ComposerDraft {
  const sentIds = new Set(sent.attachments.map(file => file.id));
  return {
    text: current?.text === sent.text ? "" : current?.text ?? "",
    attachments: (current?.attachments ?? []).filter(file => !sentIds.has(file.id)),
    ...(current?.queuedMessageIds?.length ? { queuedMessageIds: current.queuedMessageIds.filter(id => !sent.queuedMessageIds?.includes(id)) } : {}),
    ...(current?.text !== sent.text && current?.restoredCommandIds?.length ? { restoredCommandIds: current.restoredCommandIds } : {}),
  };
}

/** A durable claim can repeat after a lost response or reload. Never prepend an item twice. */
export function retainQueuedMessages(items: readonly { id: string; content: string }[], current?: ComposerDraft): ComposerDraft {
  const known = new Set(current?.queuedMessageIds ?? []), fresh = items.filter(item => !known.has(item.id));
  if (!fresh.length && current) return current;
  return { text: [...fresh.map(item => item.content), current?.text ?? ""].filter(Boolean).join("\n\n"), attachments: current?.attachments ?? [],
    ...(current?.restoredCommandIds?.length ? { restoredCommandIds: current.restoredCommandIds } : {}),
    queuedMessageIds: [...known, ...fresh.map(item => item.id)] };
}

/** Synchronous persistence before acknowledging a rejected/cancelled command. Session-scoped, never auto-sent. */
export function createComposerDraftStore(key: string, storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">) {
  let drafts: ComposerDrafts = EMPTY_COMPOSER_DRAFTS, persisted: ComposerDrafts = EMPTY_COMPOSER_DRAFTS, loaded = false;
  const dirty = new Set<string>();
  const listeners = new Set<() => void>();
  const backing = () => { try { return storage ?? (typeof window === "undefined" ? undefined : window.sessionStorage); } catch { return undefined; } };
  const load = () => {
    if (loaded) return;
    const target = backing(); if (!target) return;
    try {
      const raw = target.getItem(key);
      let saved: unknown; try { saved = JSON.parse(raw ?? "{}"); } catch { saved = {}; }
      persisted = saved && typeof saved === "object" && !Array.isArray(saved) ? Object.fromEntries(Object.entries(saved).filter(([, value]) =>
        value && typeof value.text === "string" && Array.isArray(value.attachments))) : {};
      const merged = { ...persisted };
      for (const id of dirty) { if (drafts[id]) merged[id] = drafts[id]; else delete merged[id]; }
      drafts = merged; loaded = true;
    } catch { /* Retry reading an unavailable baseline later, preserving RAM edits and deletion tombstones. */ }
  };
  const write = (value: ComposerDrafts) => {
    const target = backing(); if (!target) throw new Error("Session storage is unavailable");
    if (Object.keys(value).length) target.setItem(key, JSON.stringify(value)); else target.removeItem(key);
  };
  const update = (value: ComposerDrafts | ((current: ComposerDrafts) => ComposerDrafts), strict = false, removedKeys: readonly string[] = []) => {
    load();
    const next = typeof value === "function" ? value(drafts) : value;
    const saved = Object.fromEntries(Object.entries(next).filter(([, draft]) => draft.text || draft.attachments.length || draft.queuedMessageIds?.length));
    let failed = false;
    try {
      if (!loaded) throw new Error("Session storage could not be read");
      write(saved); persisted = saved; dirty.clear();
    } catch {
      if (strict) throw new Error("The recovered draft could not be saved. The pending message is kept for recovery; free browser storage and retry.");
      failed = true;
      // A valid large attachment may exceed browser quota. Keep editing in RAM, but remove stale
      // persisted versions of changed drafts when possible; other chats retain their saved drafts.
      const unchanged = Object.fromEntries(Object.entries(persisted).filter(([id, draft]) => saved[id] === draft));
      try { if (loaded) { write(unchanged); persisted = unchanged; } } catch { /* The warning also covers storage being disabled entirely. */ }
    }
    if (!loaded) {
      for (const id of new Set([...Object.keys(drafts), ...Object.keys(saved), ...removedKeys])) {
        if (drafts[id] !== saved[id] || removedKeys.includes(id)) dirty.add(id);
      }
    }
    drafts = saved;
    for (const listener of listeners) listener();
    if (failed) throw new Error("Draft changes are kept in this window but could not be saved. They may be lost on reload.");
  };
  return {
    getSnapshot() { load(); return drafts; },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    update,
    restoreCommand(command: { id: string; conversationId: string; body: string }) {
      const body = JSON.parse(command.body);
      if (body.resume) return false;
      update(current => ({ ...current, [command.conversationId]: restoreUnsentDraft({ text: body.action === "queue" ? body.content : body.message.content,
        attachments: body.message?.attachments ?? [], queuedMessageIds: body.queuedMessageIds }, current[command.conversationId], command.id) }), true);
      return true;
    },
  };
}
