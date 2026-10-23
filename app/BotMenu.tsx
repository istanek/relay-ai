"use client";
import { useEffect, useId, useRef } from "react";
import type { BotProfile } from "@/lib/botTypes";
import type { BotActivity } from "@/lib/botActivity";
import BotAvatar from "./BotAvatar";

/** Presentation only: switching still uses Home's draft, running-task and editor guards. */
export default function BotMenu({ bots, active, open, onOpen, disabled, onSelect, onConfigure, onCreate, status }: {
  bots: BotProfile[]; active: BotProfile; open: boolean; onOpen: (open: boolean) => void; disabled: boolean;
  onSelect: (id: string) => void; onConfigure: (bot: BotProfile) => void; onCreate: () => void;
  status: (id: string) => BotActivity | null;
}) {
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), id = useId();
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) onOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, onOpen]);
  const close = () => { onOpen(false); trigger.current?.focus(); };
  const activeStatus = status(active.id);
  return <div className="sp-bot-menu" ref={root} onBlur={event => {
    if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) onOpen(false);
  }} onKeyDown={event => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close(); }
    if (!open || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const buttons = [...(root.current?.querySelectorAll<HTMLButtonElement>(".sp-team-popover button:not(:disabled)") ?? [])];
    if (!buttons.length) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (current + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length]?.focus();
  }}>
    <button ref={trigger} type="button" className="sp-bot-trigger" aria-label={`Choose bot: ${active.name}`} aria-expanded={open} aria-controls={id} disabled={disabled} onClick={() => onOpen(!open)}>
      <BotAvatar bot={active} /><span className="sp-bot-current"><strong>{active.name}</strong>{activeStatus && <small className={`sp-activity-${activeStatus.kind}`}>{activeStatus.label}</small>}</span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
    </button>
    <button type="button" className="sp-header-bot-settings" aria-label="Bot settings" disabled={disabled} onClick={() => { onOpen(false); onConfigure(active); }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 17h16M9 4v6M15 14v6" /></svg></button>
    {open && <div className="sp-team-popover" id={id} role="region" aria-label="Your team">
      <header><strong>Your team</strong><button type="button" aria-label="Close team menu" onClick={close}>×</button></header>
      <nav aria-label="Bots">{bots.map(bot => { const activity = status(bot.id); return <div className="sp-team-row" key={bot.id}>
        <button type="button" aria-label={bot.name} aria-pressed={active.id === bot.id} data-bot-status={activity?.kind} data-bot-status-label={activity?.label} disabled={disabled} onClick={() => { close(); onSelect(bot.id); }}>
          <BotAvatar bot={bot} /><span><strong>{bot.name}</strong><small>{bot.description}</small></span>
          {activity?.kind === "working" && <i className="sp-bot-working" role="img" aria-label="Bot is working" aria-description={activity.label} />}
          {activity?.kind === "attention" && <span className="sp-activity-attention" role="img" aria-label="Task needs attention" aria-description={activity.label}>!</span>}
          {activity?.kind === "completed" && <span className="sp-bot-completed" role="img" aria-label="Bot completed its latest task" aria-description={activity.label}>✓</span>}
          {activity?.kind === "waiting" && <small className="sp-activity-waiting">{activity.label}</small>}
        </button>
        <button type="button" className="sp-team-configure" aria-label={`Configure ${bot.name}`} disabled={disabled} onClick={() => { close(); onConfigure(bot); }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 17h16M9 4v6M15 14v6" /></svg></button>
      </div>; })}</nav>
      <footer><button type="button" disabled={disabled} onClick={() => { close(); onCreate(); }}>+ New bot</button></footer>
    </div>}
  </div>;
}
