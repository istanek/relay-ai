"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { BotIdentity } from "@/lib/botTypes";
import type { TeamActivityNode, TeamActivitySnapshot } from "@/lib/teamActivityTypes";
import BotAvatar from "./BotAvatar";
import { teamActivityPresentation } from "@/lib/teamActivityPresentation";

const duration = (ms: number) => { const seconds = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(seconds / 60).toString().padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`; };
const phases = [{ id: "intake", label: "Intake" }, { id: "assign", label: "Assign" }, { id: "work", label: "Work" }, { id: "review", label: "Review" }, { id: "done", label: "Done" }];
export default function TeamActivityView({ runId, running, bot, active, onOpenConversation }: {
  runId: string | null; running: boolean; bot: BotIdentity; active: boolean; onOpenConversation: (id: string) => void;
}) {
  const [data, setData] = useState<TeamActivitySnapshot | null>(null), [stale, setStale] = useState(false), [selected, setSelected] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const detail = useRef<HTMLDivElement>(null), detailId = useId();
  useEffect(() => {
    if (!runId || !active) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    let live = running;
    const read = async () => {
      if (document.hidden) { timer = setTimeout(read, 2000); return; }
      try {
        const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/activity`, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) });
        if (!response.ok) throw new Error("Activity unavailable");
        const snapshot: TeamActivitySnapshot = await response.json();
        if (!controller.signal.aborted) { live = snapshot.running; setData(teamActivityPresentation(snapshot)); setStale(false); }
      } catch { if (!controller.signal.aborted) setStale(true); }
      finally { if (!controller.signal.aborted && live) timer = setTimeout(read, 2000); }
    };
    void read();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [runId, running, active, refresh]);
  const node = data?.nodes.find(item => item.id === selected) || data?.nodes.find(item => item.id !== data.runId && item.state === "working") || data?.nodes[0];
  const parent = node && data?.edges.find(edge => edge.kind === "assignment" && edge.to === node.id);
  const owner = parent && data?.nodes.find(item => item.id === parent.from);
  const context = node ? data?.edges.filter(edge => edge.kind === "context" && edge.to === node.id) || [] : [];
  const messages = node ? (data?.messages ?? []).filter(message => message.senderRunId === node.runId || message.recipientRunId === node.runId) : [];
  const selectNode = (id: string) => { setSelected(id); detail.current?.scrollTo({ top: 0 }); };
  return <div className="sp-team-view">
    <div className="sp-team-overview">
    <header className="sp-team-heading"><div><h2>Team activity</h2><p>Who’s working on what</p></div><span className={data?.running || running ? "is-live" : ""}><i />{data ? data.running ? "Live" : "Recorded" : running ? "Starting" : "Recorded"}</span></header>
    {stale && <div className="sp-team-stale" role="status">Updates unavailable. {data ? "Showing the last recorded activity." : "The chat remains available."}<button type="button" onClick={() => setRefresh(value => value + 1)}>Retry</button></div>}
    {data ? <>
      <div className="sp-team-task"><span aria-hidden="true">⑂</span><span>{data.title}</span><time aria-label="Run duration">{duration((data.ended ?? data.checkedAt) - data.started)}</time></div>
      <CollaborationMap data={data} selected={node?.id ?? null} detailId={detailId} onSelect={selectNode} />
      <div className="sp-team-legend"><span><i />Work assignment</span>{data.edges.some(edge => edge.kind === "context") && <span><i className="context" />Shared context</span>}</div>
      {data.limited && <p className="sp-team-footnote">Showing a bounded activity record. Open the chats for the full history.</p>}
    </> : <div className="sp-team-wait"><BotAvatar bot={bot} /><h3>{bot.name}</h3><p>{runId ? stale ? "Activity could not be loaded." : "Loading task activity…" : running ? "Receiving your task…" : "No run was started. See the chat for details."}</p></div>}
    </div>
    {data && <>
      {node && <section id={detailId} className={`sp-team-detail${detailsExpanded ? "" : " collapsed"}`} aria-label="Selected agent details">
        <header><BotAvatar bot={node.bot} /><h3>{node.bot.name}</h3><span className={`sp-team-status ${node.state}`}>{node.status}</span>
          <button className="sp-team-detail-toggle" type="button" aria-expanded={detailsExpanded} aria-controls={`${detailId}-body`}
            onClick={() => setDetailsExpanded(value => !value)}>
            <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={detailsExpanded ? "m4 6 4 4 4-4" : "m4 10 4-4 4 4"} /></svg>
            <span>{detailsExpanded ? "Collapse details" : "Expand details"}</span>
          </button>
        </header>
        <div ref={detail} id={`${detailId}-body`} className="sp-team-detail-body" hidden={!detailsExpanded}>
        <p>{node.detail}</p><p className="sp-team-assignment">{owner ? `Assigned by ${owner.bot.name} · ` : ""}{node.task}</p>
        {!!node.previousAttempts?.length && <details className="sp-team-attempts"><summary>Previous work ({node.previousAttempts.length})</summary>
          {node.previousAttempts.map((attempt, index) => <p key={attempt.runId ?? index}><button type="button" className="sp-team-open-chat" onClick={() => onOpenConversation(attempt.conversationId)}>{attempt.status} · {attempt.task}<span aria-hidden="true">↗</span></button></p>)}
        </details>}
        {context.length > 0 && <div className="sp-team-sources">{context.map(edge => { const source = data.nodes.find(item => item.id === edge.from); return source && <button key={edge.id} type="button" aria-controls={detailId} onClick={() => selectNode(source.id)}>{source.bot.name}<span>{edge.label}</span></button>; })}</div>}
        {messages.length > 0 && <div className="sp-team-messages" aria-label="Agent messages">
          <h4>Team messages</h4>
          {messages.slice(0, 8).map(message => <details key={message.id}>
            <summary><span>{data.nodes.find(item => item.runId === message.senderRunId || item.previousAttempts?.some(attempt => attempt.runId === message.senderRunId))?.bot.name ?? "Worker"} · {message.kind}</span><small>{message.status}</small></summary>
            <p>{message.body}</p>{message.reply && <><strong>Coordinator reply</strong><p>{message.reply}</p></>}
          </details>)}
          <small>Messages are agent reports. A received reply does not verify the result.</small>
        </div>}
        {node.lastSignal && <small>Last activity {new Date(node.lastSignal).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</small>}
        {node.id !== data.runId && <button type="button" className="sp-team-open-chat" onClick={() => onOpenConversation(node.conversationId)}>{node.state === "source" ? "Open source chat" : "Open worker chat"}<span aria-hidden="true">↗</span></button>}
        </div>
      </section>}
      <footer className="sp-team-footer">
        <ol className="sp-team-phases" aria-label="Task stages">{phases.map(phase => <li key={phase.id} aria-current={data.phase === phase.id ? "step" : undefined}><i />{phase.label}</li>)}</ol>
        <div className="sp-team-footnote">This run only · Select an agent for details</div>
      </footer>
    </>}
  </div>;
}

function CollaborationMap({ data, selected, detailId, onSelect }: { data: TeamActivitySnapshot; selected: string | null; detailId: string; onSelect: (id: string) => void }) {
  const map = useRef<HTMLDivElement>(null), marker = useId().replaceAll(":", "");
  const [paths, setPaths] = useState<{ id: string; d: string; context: boolean }[]>([]);
  const depth = (id: string, seen = new Set<string>()): number => {
    if (seen.has(id)) return 0;
    seen.add(id); const parent = data.edges.find(edge => edge.kind === "assignment" && edge.to === id);
    return parent ? 1 + depth(parent.from, seen) : 0;
  };
  const workers = data.nodes.filter(node => node.state !== "source" && node.id !== data.runId);
  const levels = [...new Set(workers.map(node => depth(node.id)))].sort((a, b) => a - b);
  const sources = data.nodes.filter(node => node.state === "source"), root = data.nodes.find(node => node.id === data.runId);
  useEffect(() => {
    const element = map.current; if (!element) return;
    const measure = () => {
      const origin = element.getBoundingClientRect();
      const cards = new Map([...element.querySelectorAll<HTMLButtonElement>("[data-agent-id]")].map(card => [card.dataset.agentId!, card.getBoundingClientRect()]));
      const next = data.edges.flatMap((edge, index) => {
        const from = cards.get(edge.from), to = cards.get(edge.to); if (!from || !to) return [];
        const context = edge.kind === "context";
        const x1 = (context ? from.right : from.left + from.width / 2) - origin.left, y1 = (context ? from.top + from.height / 2 : from.bottom) - origin.top;
        const x2 = (context ? to.right : to.left + to.width / 2) - origin.left, y2 = (context ? to.top + to.height / 2 : to.top) - origin.top;
        const middle = (y1 + y2) / 2, side = origin.width - 8 - (index % 3) * 5;
        let d = `M${x1},${y1} V${middle} H${x2} V${y2 - 5}`;
        if (context) {
          const targetX = to.left + to.width / 2 - origin.left, targetY = to.bottom - origin.top;
          if (Math.abs(from.top - to.top) < 4) {
            const sourceX = from.left + from.width / 2 - origin.left, sourceY = from.bottom - origin.top, lane = Math.max(sourceY, targetY) + 24;
            d = `M${sourceX},${sourceY} V${lane} H${targetX} V${targetY}`;
          } else if (from.top > to.bottom && from.right < to.left) {
            const lane = targetY + 24, elbow = (from.right + to.left) / 2 - origin.left;
            d = `M${x1},${y1} H${elbow} V${lane} H${targetX} V${targetY}`;
          } else d = `M${x1},${y1} H${side} V${y2} H${x2 + 2}`;
        }
        return [{ id: edge.id, context, d }];
      });
      setPaths(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    };
    measure(); const observer = new ResizeObserver(measure); observer.observe(element);
    element.querySelectorAll("[data-agent-id]").forEach(card => observer.observe(card));
    return () => observer.disconnect();
  }, [data]);
  const card = (node: TeamActivityNode) => <button key={node.id} type="button" className={`sp-team-node ${node.state}${selected === node.id ? " selected" : ""}`} data-agent-id={node.id} aria-controls={detailId} aria-pressed={selected === node.id} onClick={() => onSelect(node.id)}>
    <div><BotAvatar bot={node.bot} /><span><strong>{node.bot.name}</strong><small>{node.role}</small></span></div>
    {node.task && <span className="sp-team-node-task" title={node.task}>{node.task}</span>}
    <span className={`sp-team-status ${node.state}`}><span className="sp-team-state-icon" aria-hidden="true">{node.state === "working" ? "ϟ" : node.state === "completed" ? "✓" : node.state === "attention" ? "!" : node.state === "source" ? "↗" : "○"}</span>{node.status}</span>
  </button>;
  return <div className="sp-team-map" ref={map} aria-label="Team collaboration map">
    <svg className="sp-team-connections" aria-hidden="true"><defs><marker id={marker} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" /></marker></defs>{paths.map(path => <path key={path.id} d={path.d} className={path.context ? "context" : "assignment"} markerEnd={path.context ? undefined : `url(#${marker})`} />)}</svg>
    {root && <div className="sp-team-level root">{card(root)}</div>}
    {levels.map(level => <div className="sp-team-level" key={level}>{workers.filter(node => depth(node.id) === level).map(card)}</div>)}
    {sources.length > 0 && <div className="sp-team-level sources">{sources.map(card)}</div>}
  </div>;
}
