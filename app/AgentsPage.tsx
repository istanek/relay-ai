"use client";
import { useEffect, useRef, useState } from "react";
import { agentRow } from "@/lib/client/agentRows";
import type { BotActivity } from "@/lib/client/botActivity";
import type { BotProfile } from "@/lib/team/botTypes";
import type { Conversation, EndpointModels } from "@/lib/types";
import BotAvatar from "./BotAvatar";

/** Keep the chat and editor guards in Home when opening an agent from the directory. */
export default function AgentsPage({ bots, endpoints, choice, conversations, status, busy, onOpen, onConfigure, onCreate, onClose }: {
  bots: BotProfile[]; endpoints: EndpointModels[] | null; choice: { endpoint: string; model: string } | null;
  conversations: Conversation[]; status: (id: string) => BotActivity | null; busy: boolean;
  onOpen: (id: string) => void; onConfigure: (bot: BotProfile) => void; onCreate: () => void; onClose: () => void;
}) {
  // Opened from the header's menu, which is not shown here: the keyboard starts at the page, not at the window's top.
  const heading = useRef<HTMLHeadingElement>(null);
  const [query, setQuery] = useState("");
  const filter = query.trim().toLowerCase();
  const agents = bots.map(bot => ({
    bot, row: agentRow(bot, { bots, endpoints, choice, conversations, activity: status(bot.id) }),
  })).filter(({ bot, row }) => [bot.name, bot.description, row.model, row.connection, row.status]
    .some(value => value.toLowerCase().includes(filter)));
  useEffect(() => { if (document.activeElement === document.body) heading.current?.focus(); }, []);
  return <section className="sp-tasks sp-agents" aria-label="All agents">
    <header>
      <h1 ref={heading} tabIndex={-1}>Agents</h1>
      <label className="sp-agent-search">
        <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></svg>
        <input type="search" aria-label="Search agents" placeholder="Search agents…" value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      <button type="button" onClick={onClose}>Back to chat</button>
      <button type="button" className="sp-task-new" disabled={busy} onClick={onCreate}>
        <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14" /></svg>New agent
      </button>
    </header>
    {!agents.length && <p className="sp-task-empty" role="status">{filter ? "No matching agents." : "No agents yet."}</p>}
    <div className="sp-agent-grid">
      {agents.map(({ bot, row }) => (
        <article key={bot.id} className="sp-task-card" data-agent-state={row.state} aria-label={bot.name}>
          <div className="sp-task-columns">
            <div className="sp-agent-name"><BotAvatar bot={bot} /><h3>{bot.name}</h3></div>
            <p>{bot.description}</p>
            <div className="sp-agent-info" aria-label="Model" role="group">
              <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10" /></svg>
              <div>{row.model}<small>{row.connection}</small></div>
            </div>
            <div className="sp-agent-info" aria-label="Access" role="group">
              <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 5v6c0 5 5 9 8 11 3-2 8-6 8-11V5zM9 12l2 2 4-5" /></svg>
              <div>{row.access}{row.detail && <small>{row.detail}</small>}</div>
            </div>
            <div className="sp-agent-state"><span>{row.status}</span>{row.tasks && <small>{row.tasks}</small>}</div>
            <div className="sp-task-actions">
              <button type="button" disabled={busy} aria-label={`Open chat · ${bot.name}`} onClick={() => onOpen(bot.id)}>
                <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2Z" /></svg>
                Open chat
              </button>
              <button type="button" disabled={busy} aria-label={`Settings · ${bot.name}`} onClick={() => onConfigure(bot)}>
                <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zM13 15h4v4h-4z" /></svg>
                Settings
              </button>
            </div>
          </div>
        </article>
      ))}
    </div>
  </section>;
}
