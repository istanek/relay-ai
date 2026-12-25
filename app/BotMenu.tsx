"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { BotProfile } from "@/lib/team/botTypes";
import type { BotActivity } from "@/lib/client/botActivity";
import BotAvatar from "./BotAvatar";

/** Choosing an agent, and the way to the page that manages them (app/AgentsPage.tsx).
 * Presentation only: switching still uses Home's draft, running-task and editor guards. */
export default function BotMenu({ bots, active, disabled, onSelect, onManage, status }: {
  bots: BotProfile[]; active: BotProfile; disabled: boolean;
  onSelect: (id: string) => void; onManage: () => void; status: (id: string) => BotActivity | null;
}) {
  const [open, onOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), id = useId();
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) onOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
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
    <button ref={trigger} type="button" className="sp-bot-trigger" aria-label={`Choose bot: ${active.name}`} aria-description={activeStatus?.label} aria-expanded={open} aria-controls={id} disabled={disabled} onClick={() => onOpen(!open)}>
      <BotAvatar bot={active} /><span className="sp-bot-current"><strong>{active.name}</strong></span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
    </button>
    {open && <div className="sp-team-popover" id={id} role="region" aria-label="Agents">
      <header><strong>Agents</strong><button type="button" aria-label="Close team menu" onClick={close}>×</button></header>
      <nav aria-label="Bots">{bots.map(bot => { const activity = status(bot.id); return <div className="sp-team-row" key={bot.id}>
        <button type="button" aria-label={bot.name} aria-pressed={active.id === bot.id} data-bot-status={activity?.kind} data-bot-status-label={activity?.label} disabled={disabled} onClick={() => { close(); onSelect(bot.id); }}>
          <BotAvatar bot={bot} /><span><strong>{bot.name}</strong><small>{bot.description}</small></span>
          {activity?.kind === "working" && <i className="sp-bot-working" role="img" aria-label="Bot is working" aria-description={activity.label} />}
          {activity?.kind === "attention" && <span className="sp-activity-attention" role="img" aria-label="Task needs attention" aria-description={activity.label}>!</span>}
          {activity?.kind === "completed" && <span className="sp-bot-completed" role="img" aria-label="Bot completed its latest task" aria-description={activity.label}>✓</span>}
          {activity?.kind === "waiting" && <small className="sp-activity-waiting">{activity.label}</small>}
        </button>
      </div>; })}</nav>
      <footer><button type="button" onClick={() => { close(); onManage(); }}>Manage agents</button></footer>
    </div>}
  </div>;
}
