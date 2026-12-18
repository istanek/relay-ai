"use client";
import StopTeammate from "./StopTeammate";
import { useEffect, useId, useRef, useState } from "react";
import type { BotIdentity } from "@/lib/team/botTypes";
import type { TeamActivityNode, TeamActivitySnapshot } from "@/lib/team/teamActivityTypes";
import BotAvatar from "./BotAvatar";
import TeamViewPreference from "./TeamViewPreference";
import { teamActivityPresentation, teamModelLabel, teamWorkLabel } from "@/lib/client/teamActivityPresentation";

const duration = (ms: number) => { const seconds = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(seconds / 60).toString().padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`; };
/** Delegated runs listed on a bot's card; the rest are in its details. */
const CARD_TASKS = 3;
const phases = [{ id: "intake", label: "Intake" }, { id: "assign", label: "Assign" }, { id: "work", label: "Work" }, { id: "review", label: "Review" }, { id: "done", label: "Done" }];
export default function TeamActivityView({ runId, running, bot, active, onOpenConversation }: {
  runId: string | null; running: boolean; bot: BotIdentity; active: boolean; onOpenConversation: (id: string) => void;
}) {
  const [data, setData] = useState<TeamActivitySnapshot | null>(null), [stale, setStale] = useState(false), [selected, setSelected] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0), [detailsExpanded, setDetailsExpanded] = useState(true);
  const detail = useRef<HTMLElement>(null), detailId = useId(), detailBodyId = useId();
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
  const parent = node && node.id !== data?.runId && data?.edges.find(edge => edge.kind === "assignment" && edge.to === node.id);
  const owner = parent && data?.nodes.find(item => item.id === parent.from);
  const context = node ? data?.edges.filter(edge => edge.kind === "context" && edge.to === node.id) || [] : [];
  const selectNode = (id: string) => { setSelected(id); setDetailsExpanded(true); detail.current?.scrollTo({ top: 0 }); };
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
      {node && <section ref={detail} id={detailId} className="sp-team-detail" aria-label="Selected agent details">
        <header><BotAvatar bot={node.bot} /><h3>{node.bot.name}</h3><span className={`sp-team-status ${node.state}`}>{node.status}</span><button type="button" className="sp-team-details-toggle" aria-expanded={detailsExpanded} aria-controls={detailBodyId} onClick={() => setDetailsExpanded(value => !value)}>{detailsExpanded ? "Hide details" : "Show details"}<span aria-hidden="true">{detailsExpanded ? "⌄" : "⌃"}</span></button></header>
        <div id={detailBodyId} hidden={!detailsExpanded}>
        <p>{node.detail}</p>
        {teamModelLabel(node) && <p className="sp-team-assignment">Model: {teamModelLabel(node)}</p>}
        {node.assignments ? <div className="sp-team-assignments" aria-label={`Assignments for ${node.bot.name}`}>
          <h4>Assignments ({node.assignments.length})</h4>
          {node.assignments.map(assignment => <details key={assignment.id} data-assignment-run={assignment.runId ?? assignment.id}>
            <summary><span>{assignment.task}</span><span className={`sp-team-status ${assignment.state}`}>{assignment.status}</span></summary>
            <p>{assignment.detail}</p>
            <p className="sp-team-assignment">{assignment.role}{assignment.work ? ` · ${teamWorkLabel[assignment.work]}` : ""}{teamModelLabel(assignment) !== teamModelLabel(node) ? ` · ${teamModelLabel(assignment)}` : ""}{assignment.assignedBy.length ? ` · Assigned by ${assignment.assignedBy.map(source => source.name).join(", ")}` : ""}</p>
            {assignment.error && <p className="sp-team-assignment-error">{assignment.error}</p>}
            {!!assignment.contextSources.length && <p className="sp-team-assignment">{assignment.contextSources.map(source => `${source.name}: ${source.label}`).join(" · ")}</p>}
            {assignment.started !== null && <small>Started {new Date(assignment.started).toLocaleTimeString()} · {assignment.ended === null ? "Running" : `Ended ${new Date(assignment.ended).toLocaleTimeString()}`}</small>}
            <small>Run {assignment.runId ?? "not recorded"}</small>
            <button type="button" className="sp-team-open-chat" onClick={() => onOpenConversation(assignment.conversationId)}>Open assignment chat<span aria-hidden="true">↗</span></button>
            {assignment.state === "working" && assignment.runId && <StopTeammate runId={assignment.runId} name={node.bot.name} onStopped={() => setRefresh(value => value + 1)} />}
          </details>)}
        </div> : <><p className="sp-team-assignment">{owner ? `Assigned by ${owner.bot.name} · ` : ""}{node.work ? `${teamWorkLabel[node.work]} · ` : ""}{node.task}</p>{node.error && <p className="sp-team-assignment-error">{node.error}</p>}</>}
        {context.length > 0 && <div className="sp-team-sources">{context.map(edge => { const source = data.nodes.find(item => item.id === edge.from); return source && <button key={edge.id} type="button" aria-controls={detailId} onClick={() => selectNode(source.id)}>{source.bot.name}<span>{edge.label}</span></button>; })}</div>}
        {node.lastSignal && <small>Last activity {new Date(node.lastSignal).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</small>}
        {node.id !== data.runId && !node.assignments && <button type="button" className="sp-team-open-chat" onClick={() => onOpenConversation(node.conversationId)}>{node.state === "source" ? "Open source chat" : "Open worker chat"}<span aria-hidden="true">↗</span></button>}
        {node.id !== data.runId && !node.assignments && node.state === "working" && node.runId && <StopTeammate runId={node.runId} name={node.bot.name} onStopped={() => setRefresh(value => value + 1)} />}
        </div>
      </section>}
      <footer className="sp-team-footer">
        <div className="sp-team-phase-heading"><span>Overall task</span><strong role="status">{data.phaseStatus || phases.find(phase => phase.id === data.phase)?.label}</strong></div>
        <ol className={`sp-team-phases${data.phase === "done" ? " is-complete" : ""}`} aria-label="Task stages">{phases.map(phase => <li key={phase.id} aria-current={data.phase === phase.id ? "step" : undefined}><i />{phase.label}</li>)}</ol>
        <div className="sp-team-footnote">Current stage for this run · Select an agent for details</div>
        <TeamViewPreference />
      </footer>
    </>}
  </div>;
}

function CollaborationMap({ data, selected, detailId, onSelect }: { data: TeamActivitySnapshot; selected: string | null; detailId: string; onSelect: (id: string) => void }) {
  const map = useRef<HTMLDivElement>(null), marker = useId().replaceAll(":", "");
  const [paths, setPaths] = useState<{ id: string; d: string; context: boolean }[]>([]);
  // Grouping can create multiple parents or a return edge to the same bot. Use shortest distance from the root.
  const depths = new Map([[data.runId, 0]]), pending = [data.runId];
  while (pending.length) {
    const from = pending.shift()!;
    for (const edge of data.edges.filter(edge => edge.kind === "assignment" && edge.from === from)) {
      if (depths.has(edge.to)) continue;
      depths.set(edge.to, depths.get(from)! + 1); pending.push(edge.to);
    }
  }
  const depth = (id: string) => depths.get(id) ?? 1;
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
  const card = (node: TeamActivityNode) => <button key={node.id} type="button" className={`sp-team-node ${node.state}${selected === node.id ? " selected" : ""}`} data-agent-id={node.id} data-bot-id={node.bot.id} aria-controls={detailId} aria-pressed={selected === node.id} onClick={() => onSelect(node.id)}>
    <div><BotAvatar bot={node.bot} /><span><strong>{node.bot.name}</strong><small>{node.role}{node.assignments ? ` · ${node.assignments.length} assignments` : ""}</small>{teamModelLabel(node) && <small className="sp-team-model" data-team-model>{teamModelLabel(node)}</small>}</span></div>
    <span className={`sp-team-status ${node.state}`}><span className="sp-team-state-icon" aria-hidden="true">{node.state === "working" ? "ϟ" : node.state === "completed" ? "✓" : node.state === "attention" ? "!" : node.state === "source" ? "↗" : "○"}</span>{node.status}</span>
    {node.assignmentSummary && <small className="sp-team-assignment-counts">{node.assignmentSummary}</small>}
    {node.subagents && <small className="sp-subagent-summary" data-subagents>{node.subagents}</small>}
    {node.tasks && <span className="sp-subagents">
      {node.tasks.slice(0, CARD_TASKS).map(task => <span key={task.id} className={`sp-subagent ${task.state}`} data-subagent-run={task.runId ?? task.id}>
        <span className="sp-subagent-task"><i aria-hidden="true" />{task.task}</span>
        <span className="sp-subagent-doing">
          {task.work && <em>{teamWorkLabel[task.work]}</em>}
          {/* A card with one task already says its status above; with several, each row says its own. */}
          {node.tasks!.length > 1 && <span>{task.status}</span>}
          {task.started !== null && <time>{duration((task.ended ?? data.checkedAt) - task.started)}</time>}
        </span>
      </span>)}
      {node.tasks.length > CARD_TASKS && <small>+{node.tasks.length - CARD_TASKS} more · select the card for all</small>}
    </span>}
  </button>;
  return <div className="sp-team-map" ref={map} aria-label="Team collaboration map">
    <svg className="sp-team-connections" aria-hidden="true"><defs><marker id={marker} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" /></marker></defs>{paths.map(path => <path key={path.id} d={path.d} className={path.context ? "context" : "assignment"} markerEnd={path.context ? undefined : `url(#${marker})`} />)}</svg>
    {root && <div className="sp-team-level root">{card(root)}</div>}
    {levels.map(level => <div className="sp-team-level" key={level}>{workers.filter(node => depth(node.id) === level).map(card)}</div>)}
    {sources.length > 0 && <div className="sp-team-level sources">{sources.map(card)}</div>}
  </div>;
}
