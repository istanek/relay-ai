"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { BotProfile } from "@/lib/team/botTypes";
import type { Conversation } from "@/lib/types";
import { activityToken, codingActivityKind, readActivityState, taskActivity, taskActivitySummary, unreadActivity, type ActivityReadState } from "@/lib/client/teamActivity";
import BotAvatar from "./BotAvatar";

const storageKey = "relay.team-activity.v1";
export default function TeamActivity({ conversations, bots, visibleConversation, currentConversation, disabled, onOpen }: {
  conversations: Conversation[]; bots: BotProfile[]; visibleConversation: string | null; currentConversation?: string | null; disabled: boolean;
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
  const current = conversations.find(chat => chat.id === currentConversation);
  const currentState = current && taskActivitySummary(current);
  const context = current && (currentState || current.codingActivity) && !rows.some(chat => chat.id === current.id) ? current : null;
  const summary = currentState ?? (attention ? { kind: "attention", label: `${attention} need${attention === 1 ? "s" : ""} attention` }
    : working ? { kind: "working", label: `${working} running` }
    : completed ? { kind: "completed", label: `${completed} new result${completed === 1 ? "" : "s"}` }
    : { kind: "waiting", label: "Activity" });
  const otherTasks = currentState ? rows.filter(chat => chat.id !== current?.id) : [];
  const otherAttention = otherTasks.some(chat => taskActivity(chat)?.kind === "attention");
  const roles = ["worker", "reviewer"] as const;
  const label = `Team activity: ${working} working, ${completed} new results, ${attention} need attention${current?.codingActivity ? `. ${roles.map(role => `${current.codingActivity![role].bot.name}: ${current.codingActivity![role].label}`).join("; ")}` : ""}`;
  const activityRow = (chat: Conversation) => {
    if (chat.codingActivity) return <div key={chat.id} className="sp-coding-activity-task" data-coding-surface="activity" data-conversation-id={chat.id}>
      <p className="sp-coding-activity-title">{chat.title}</p>
      {roles.map(role => {
        const participant = chat.codingActivity![role];
        return <button key={role} type="button" disabled={disabled} className="sp-activity-row" data-coding-role={role} data-phase={participant.phase} data-run-id={participant.runId} data-bot-id={participant.bot.id}
          onClick={async () => { if (await onOpen(chat.id)) setOpen(false); }}>
          <BotAvatar bot={participant.bot} /><span><strong>{participant.bot.name} · {role === "worker" ? "Coding" : "Review"}</strong><small className={`sp-activity-${codingActivityKind(participant)}`}>{participant.label}</small></span>
        </button>;
      })}
    </div>;
    const bot = bots.find(bot => bot.id === chat.bot_id), state = taskActivity(chat)!;
    return <button type="button" disabled={disabled} key={chat.id} className="sp-activity-row" onClick={async () => { if (await onOpen(chat.id)) setOpen(false); }}>
      {bot && <BotAvatar bot={bot} />}<span><strong>{bot?.name ?? "Bot"} · {chat.title}</strong><small className={`sp-activity-${state.kind}`}>{state.label}</small></span>
    </button>;
  };
  return <div ref={root} className="sp-team-activity" onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false); }} onKeyDown={event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
  }}>
    <button ref={trigger} type="button" className="sp-activity-trigger" aria-label={`${label}. ${currentState ? "Current task: " : ""}${summary.label}`} aria-expanded={open} aria-controls={id}
      data-coding-surface={current?.codingActivity ? "header" : undefined} data-conversation-id={current?.id} data-state={summary.kind} onClick={() => setOpen(!open)}>
      <span className={`sp-activity-indicator sp-activity-${summary.kind}`} aria-hidden="true" />
      <span className="sp-activity-summary">{summary.label}</span>
      {otherTasks.length > 0 && <span className={`sp-activity-other${otherAttention ? " sp-activity-attention" : ""}`} aria-hidden="true">+{otherTasks.length}</span>}
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
    </button>
    {open && <section id={id} className="sp-activity-popover" aria-label="Team activity">
      <header><strong>Team activity</strong><button type="button" aria-label="Close activity" onClick={() => { setOpen(false); trigger.current?.focus(); }}>×</button></header>
      {rows.length === 0 && !context ? <p>No active tasks or new results.</p> : rows.map(activityRow)}
      {context && <><p className="sp-coding-activity-context">Current task</p>{activityRow(context)}</>}
    </section>}
  </div>;
}
