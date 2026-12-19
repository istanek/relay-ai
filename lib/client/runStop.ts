/** Renderer delivery retries for a Stop intent; continuation policy lives on the server. */
export type RunStopIntent = { conversationId: string; runId: string | null; stopped: boolean; pending?: boolean };

export function createRunStopIntents(storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">) {
  const chats = new Map<string, Map<string | null, RunStopIntent>>();
  const key = "spark.run-stop-intents.v1";
  let loaded = false;
  const backing = () => { try { return storage ?? (typeof window === "undefined" ? undefined : window.sessionStorage); } catch { return undefined; } };
  const load = () => {
    if (loaded) return;
    const target = backing(); if (!target) return;
    loaded = true;
    try {
      for (const item of JSON.parse(target.getItem(key) ?? "[]")) {
        if (typeof item?.conversationId !== "string" || typeof item.runId !== "string" || item.stopped !== true) continue;
        let attempts = chats.get(item.conversationId);
        if (!attempts) { attempts = new Map(); chats.set(item.conversationId, attempts); }
        attempts.set(item.runId, { conversationId: item.conversationId, runId: item.runId, stopped: true, pending: item.pending === true });
      }
    } catch { /* An invalid optional cache must never initiate work. */ }
  };
  const save = () => {
    try { const entries = [...chats.values()].flatMap(attempts => [...attempts.values()]).filter(intent => intent.stopped && intent.runId);
      if (entries.length) backing()?.setItem(key, JSON.stringify(entries)); else backing()?.removeItem(key);
    } catch { /* The current renderer still retains its intent when storage is unavailable. */ }
  };
  const capture = (conversationId: string, runId: string | null) => {
    load();
    let attempts = chats.get(conversationId);
    if (!attempts) { attempts = new Map(); chats.set(conversationId, attempts); }
    let intent = attempts.get(runId);
    if (!intent) { intent = { conversationId, runId, stopped: false }; attempts.set(runId, intent); }
    return intent;
  };
  return {
    stop(conversationId: string, runId: string) { Object.assign(capture(conversationId, runId), { stopped: true, pending: true }); save(); },
    acknowledge(conversationId: string, runId: string) { const intent = capture(conversationId, runId); intent.pending = false; save(); },
    pending(conversationId: string): RunStopIntent[] { load(); return [...chats.get(conversationId)?.values() ?? []].filter(intent => intent.pending); },
    // Explicit sends can clear acknowledged Stop delivery history for this chat.
    userSend(conversationId: string) {
      load();
      for (const intent of chats.get(conversationId)?.values() ?? []) intent.stopped = true;
      chats.delete(conversationId);
      save();
    },
  };
}

/**
 * Whether a view of a chat offers Stop: the chat has something to stop, and the view is the one the task is worked in.
 * Two views are not. A delegated session is read-only: its task is continued or stopped in the parent chat, as its
 * banner says, and stop() in app/page.tsx does nothing in one, so a Stop drawn there would be a button without an
 * effect. A handoff's history is the part of a bot that gave the task to another: it has no message box, the task goes
 * on in the recipient's chat, as its banner says, and that chat is where it is stopped. Stop pressed in the history
 * did stop the task; it is not offered there because the app had none there before the redesign (owner's decision of
 * 2026-12-19), at any window width.
 */
export const stopOffered = (stoppable: boolean, delegated: boolean, handoffHistory: boolean) => stoppable && !delegated && !handoffHistory;

/** Run cancellation goes out first. Screen/Chrome cleanup must never delay it or mask its error. */
export async function requestRunStop(runId: string, stopSharing: () => Promise<unknown> | undefined,
  send: typeof fetch = fetch): Promise<void> {
  const pending = send(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
  try { void stopSharing()?.catch(() => {}); } catch { /* Local sharing cleanup is independent of stopping the agent. */ }
  const response = await pending;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof data.error === "string" ? data.error : "Could not stop this run. Try again.");
  }
  if (data?.run?.id !== runId || !["running", "completed", "stopped", "failed", "interrupted", "budget_exhausted", "needs_review"].includes(data.run.status)
    || (data.run.status === "running" && !data.run.cancel_requested)) throw new Error("Could not confirm Stop for this run yet. The saved Stop request will be retried.");
}
