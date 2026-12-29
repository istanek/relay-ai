import { setTimeout as sleep } from "node:timers/promises";
import type { TelegramLink } from "../storage/telegramLink";
import { sendTyping, TelegramError, type TelegramUpdate } from "./telegramApi";

// Telegram clears the indicator after five seconds or a new message. A slow or rejected
// status update must never delay the answer, duplicate a task or stop the gateway.
export function startTyping(link: TelegramLink, session: AbortSignal) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, session]);
  async function indicate() {
    while (!signal.aborted) {
      const sent = Date.now();
      let interval = 4000;
      try { await sendTyping(link.token, link.chatId, signal); }
      catch (error) {
        if (signal.aborted || !(error instanceof TelegramError)) return;
        interval = Math.max(interval, error.retrySeconds * 1000);
      }
      await sleep(Math.max(100, interval - (Date.now() - sent)), undefined, { signal, ref: false });
    }
  }
  void indicate().catch(() => { /* An answer, a question or a disconnect ends the timer. */ });
  return controller;
}

// Finish delivery as soon as the task closes. Keep the outstanding long poll so that
// updates received during delivery are still handled once and in the original order.
export async function updatesOrCompletion(poll: Promise<TelegramUpdate[]>, closed: AbortSignal, deliver: () => Promise<void>) {
  let wake!: () => void;
  const finished = new Promise<void>(resolve => { wake = () => resolve(); });
  closed.addEventListener("abort", wake, { once: true });
  try {
    if (closed.aborted) wake();
    const updates = await Promise.race([finished, poll]);
    if (updates) return updates;
    await deliver();
    return await poll;
  } finally { closed.removeEventListener("abort", wake); }
}
