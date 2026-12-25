"use client";
import { useEffect, useRef } from "react";
import { agentRow } from "@/lib/client/agentRows";
import type { BotActivity } from "@/lib/client/botActivity";
import type { BotProfile } from "@/lib/team/botTypes";
import type { Conversation, EndpointModels } from "@/lib/types";
import BotAvatar from "./BotAvatar";

/** Every agent with its model, its access and what it does now. It looks like Tasks (app/tasks.css); the settings it
 * opens are the page's own dialog, and choosing an agent uses Home's draft, running-task and editor guards. */
export default function AgentsPage({ bots, endpoints, choice, conversations, status, busy, onOpen, onConfigure, onCreate, onClose }: {
  bots: BotProfile[]; endpoints: EndpointModels[] | null; choice: { endpoint: string; model: string } | null;
  conversations: Conversation[]; status: (id: string) => BotActivity | null; busy: boolean;
  onOpen: (id: string) => void; onConfigure: (bot: BotProfile) => void; onCreate: () => void; onClose: () => void;
}) {
  // Opened from the header's menu, which is not shown here: the keyboard starts at the page, not at the window's top.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (document.activeElement === document.body) heading.current?.focus(); }, []);
  return <section className="sp-tasks sp-agents" aria-label="All agents">
    <header>
      <h1 ref={heading} tabIndex={-1}>Agents</h1>
      <button type="button" onClick={onClose}>Back to chat</button>
      <button type="button" className="sp-task-new" disabled={busy} onClick={onCreate}>New agent</button>
    </header>
    <div className="sp-task-list">
      <div className="sp-task-columns" aria-hidden="true"><span>Agent</span><span>Model</span><span>Access</span><span>Status</span></div>
      {bots.map(bot => {
        const row = agentRow(bot, { bots, endpoints, choice, conversations, activity: status(bot.id) });
        return <article key={bot.id} className="sp-task-card" data-agent-state={row.state} aria-label={bot.name}>
          <div className="sp-task-columns">
            <div className="sp-agent-name"><BotAvatar bot={bot} />
              <div><h3>{bot.name}</h3><small>{bot.description}</small></div></div>
            <div><span className="sp-agent-model">{row.model}</span><small>{row.connection}</small></div>
            <div>{row.access}{row.detail && <small>{row.detail}</small>}</div>
            <div className="sp-task-status"><span>{row.state === "working" && <i className="sp-bot-working" aria-hidden="true" />}{row.status}</span>
              {row.tasks && <small>{row.tasks}</small>}</div>
            <div className="sp-task-actions">
              <button type="button" disabled={busy} aria-label={`Open chat · ${bot.name}`} onClick={() => onOpen(bot.id)}>Open chat</button>
              <button type="button" disabled={busy} aria-label={`Settings · ${bot.name}`} onClick={() => onConfigure(bot)}>Settings</button>
            </div>
          </div>
        </article>;
      })}
    </div>
  </section>;
}
