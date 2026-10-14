"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { BotProfile } from "@/lib/botTypes";
import type { Conversation } from "@/lib/types";
import { activityToken, readActivityState, taskActivity, unreadActivity, type ActivityReadState } from "@/lib/teamActivity";
import BotAvatar from "./BotAvatar";

const storageKey = "relay.team-activity.v1";
export default function TeamActivity({ conversations, bots, visibleConversation, disabled, onOpen }: {
  conversations: Conversation[]; bots: BotProfile[]; visibleConversation: string | null; disabled: boolean;
  onOpen: (id: string) => Promise<boolean>;
}) {
  const [read, setRead] = useState<ActivityReadState | null>(null), [open, setOpen] = useState(false);
  const [foreground, setForeground] = useState(true);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), id = useId();
  useEffect(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem(storageKey); } catch { /* Private browsing. */ }
    setRead(readActivityState(saved, Date.now()));
    const visibility = () => setForeground(document.visibilityState === "visible");
    visibility(); document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, []);
  useEffect(() => { if (read) try { localStorage.setItem(storageKey, JSON.stringify(read)); } catch { /* In-memory tracking still works. */ } }, [read]);
  useEffect(() => {
    const chat = conversations.find(item => item.id === visibleConversation);
    if (!foreground || !chat || chat.running || !taskActivity(chat)) return;
    setRead(current => {
      if (!current || current.seen[chat.id] === activityToken(chat)) return current;
      return { ...current, seen: Object.fromEntries([...Object.entries(current.seen).filter(([id]) => id !== chat.id), [chat.id, activityToken(chat)]].slice(-500)) };
    });
  }, [conversations, visibleConversation, foreground]);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>(".sp-activity-popover button")?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const rows = read ? conversations.filter(chat => unreadActivity(chat, read)).sort((a, b) => Number(!!b.awaitingApproval) - Number(!!a.awaitingApproval) || Number(!!b.running) - Number(!!a.running) || (b.lastRunEnded ?? 0) - (a.lastRunEnded ?? 0)) : [];
  const count = (kind: string) => rows.filter(chat => taskActivity(chat)?.kind === kind).length;
  const working = count("working"), completed = count("completed"), attention = count("attention");
  const label = `Team activity: ${working} working, ${completed} new results, ${attention} need attention`;
  return <div ref={root} className="sp-team-activity" onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false); }} onKeyDown={event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
  }}>
    <button ref={trigger} type="button" className="sp-activity-trigger" aria-label={label} title={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l3-7 4 14 3-7h4" /></svg>
      {working > 0 && <span className="sp-activity-working">{working}<span className="sp-activity-word"> working</span></span>}
      {completed > 0 && <span className="sp-activity-completed">✓ {completed}</span>}
      {attention > 0 && <span className="sp-activity-attention">! {attention}</span>}
    </button>
    {open && <section id={id} className="sp-activity-popover" aria-label="Team activity">
      <header><strong>Team activity</strong><button type="button" aria-label="Close activity" onClick={() => { setOpen(false); trigger.current?.focus(); }}>×</button></header>
      {rows.length === 0 ? <p>No active tasks or new results.</p> : rows.map(chat => {
        const bot = bots.find(bot => bot.id === chat.bot_id), state = taskActivity(chat)!;
        return <button type="button" disabled={disabled} key={chat.id} className="sp-activity-row" onClick={async () => { if (await onOpen(chat.id)) setOpen(false); }}>
          {bot && <BotAvatar bot={bot} />}<span><strong>{bot?.name ?? "Bot"} · {chat.title}</strong><small className={`sp-activity-${state.kind}`}>{state.label}</small></span>
        </button>;
      })}
    </section>}
  </div>;
}
