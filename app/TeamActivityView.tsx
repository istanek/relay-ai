"use client";
import StopTeammate from "./StopTeammate";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { BotIdentity } from "@/lib/team/botTypes";
import TeamMap, { AgentLinks } from "./TeamMap";
import type { TeamActivitySnapshot } from "@/lib/team/teamActivityTypes";
import BotAvatar from "./BotAvatar";
import TeamViewPreference from "./TeamViewPreference";
import { teamActivityPresentation, teamModelLabel, teamWorkLabel, type TeamMapMode, type TeamMapNode } from "@/lib/client/teamActivityPresentation";

const duration = (ms: number) => { const seconds = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(seconds / 60).toString().padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`; };
const phases = [{ id: "intake", label: "Intake" }, { id: "assign", label: "Assign" }, { id: "work", label: "Work" }, { id: "review", label: "Review" }, { id: "done", label: "Done" }];
function MapGrouping({ mode, onChange }: { mode: TeamMapMode; onChange: (mode: TeamMapMode) => void }) {
  return <div className="sp-map-grouping" role="group" aria-label="Group team map">
    <button type="button" aria-pressed={mode === "tasks"} onClick={() => onChange("tasks")}>By task</button>
    <button type="button" aria-pressed={mode === "agents"} onClick={() => onChange("agents")}>By agent</button>
  </div>;
}

function SourceChats({ node, open }: { node: TeamMapNode; open: (id: string) => void }) {
  if (!node.sources?.length) return null;
  return <div className="sp-team-assignments">
    <h4>Context sources ({node.sources.length})</h4>
    {node.sources.map(source => <button key={source.id} type="button" className="sp-team-open-chat"
      onClick={() => open(source.conversationId)}>{source.task || "Open source chat"}<span aria-hidden="true">↗</span></button>)}
  </div>;
}

function useTeamSnapshot(runId: string | null, running: boolean, active: boolean) {
  const [raw, setData] = useState<TeamActivitySnapshot | null>(null), [stale, setStale] = useState(false);
  const [refresh, setRefresh] = useState(0);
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
        if (!controller.signal.aborted) { live = snapshot.running; setData(snapshot); setStale(false); }
      } catch { if (!controller.signal.aborted) setStale(true); }
      finally { if (!controller.signal.aborted && live) timer = setTimeout(read, 2000); }
    };
    void read();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [runId, running, active, refresh]);
  return { raw, stale, refresh: () => setRefresh(value => value + 1) };
}

export default function TeamActivityView({ runId, running, bot, active, onOpenConversation, routingNote, mode, onMode }: {
  mode: TeamMapMode; onMode: (mode: TeamMapMode) => void;
  routingNote?: string;
  runId: string | null; running: boolean; bot: BotIdentity; active: boolean; onOpenConversation: (id: string) => void;
}) {
  const { raw, stale, refresh } = useTeamSnapshot(runId, running, active);
  const [selected, setSelected] = useState<{ id: string; bot: string } | null>(null);
  const [graph, setMapOpen] = useState(true);
  const data = useMemo(() => raw ? teamActivityPresentation(raw, mode) : null, [raw, mode]);
  const [detailsExpanded, setDetailsExpanded] = useState(true);
  const detail = useRef<HTMLElement>(null), detailId = useId(), detailBodyId = useId();
  const chosen = selected && (data?.nodes.find(item => item.id === selected.id) ?? data?.nodes.find(item => item.bot.id === selected.bot));
  const node = chosen ?? data?.nodes.find(item => item.id !== data.runId && item.state === "working") ?? data?.nodes[0];
  const selectNode = (id: string) => {
    const target = data?.nodes.find(item => item.id === id);
    if (!target) return;
    setSelected({ id, bot: target.bot.id });
    setDetailsExpanded(true);
    detail.current?.scrollTo({ top: 0 });
  };
  return <div className="sp-team-view" data-graph={graph}>
    <header className="sp-team-heading">
      <h2>{graph ? "Team map" : "Timeline"}</h2>
      {data && <time aria-label="Run duration">{duration((data.ended ?? data.checkedAt) - data.started)}</time>}
      {graph && data && <MapGrouping mode={mode} onChange={onMode} />}
      {data && <button type="button" className="sp-team-switch"
        onClick={() => setMapOpen(open => !open)}>{graph ? "Show timeline" : "Show map"}</button>}
    </header>
    {stale && <div className="sp-team-stale" role="status">Updates unavailable. {data ? "Showing the last recorded activity." : "The chat remains available."}
      <button type="button" onClick={refresh}>Retry</button></div>}
    <div className="sp-team-overview" key={mode}>
      {data && raw ? <>
        {graph ? <>
          <TeamMap data={data} mode={mode} stale={stale} selected={node?.id ?? null}
            highlight={!!chosen} detailId={detailId} onSelect={selectNode} />
        </> : <ActivityTimeline data={raw} onOpen={onOpenConversation} refresh={refresh} />}
        {routingNote && <p className="sp-team-footnote">{routingNote}</p>}
        {data.limited && <p className="sp-team-footnote">Showing recent activity. Open the chats for the full history.</p>}
      </> : <div className="sp-team-wait"><BotAvatar bot={bot} /><h3>{bot.name}</h3>
        <p>{runId ? stale ? "Activity could not be loaded." : "Loading activity…" : running ? "Receiving your task…" : "No recorded activity yet."}</p>
      </div>}
    </div>
    {data && graph && <>
      {node && <section key={mode} ref={detail} id={detailId} className="sp-team-detail" aria-label="Selected agent details">
        <header><BotAvatar bot={node.bot} /><h3>{node.bot.name}</h3><span className={`sp-team-status ${node.state}`}>{node.status}</span><button type="button" className="sp-team-details-toggle" aria-expanded={detailsExpanded} aria-controls={detailBodyId} onClick={() => setDetailsExpanded(value => !value)}>{detailsExpanded ? "Hide details" : "Show details"}<span aria-hidden="true">{detailsExpanded ? "⌄" : "⌃"}</span></button></header>
        <div id={detailBodyId} hidden={!detailsExpanded}>
        <div className="sp-team-role">{node.role}{node.work && " · " + teamWorkLabel[node.work]}</div>
        {node.assignmentSummary && <div className="sp-team-assignment-counts">{node.assignmentSummary}</div>}
        {node.subagents && <div className="sp-subagent-summary" data-subagents>{node.subagents}</div>}
        <AgentLinks node={node} data={data} onSelect={selectNode} />
        {node.task !== node.detail && !node.assignments && !(node.state === "source" && node.sources) && <p className="sp-team-assignment">{node.task}</p>}
        <p>{node.detail}</p>
        {teamModelLabel(node) && <p className="sp-team-assignment" data-team-model>Model: {teamModelLabel(node)}</p>}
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
            {assignment.state === "working" && assignment.runId && <StopTeammate runId={assignment.runId} name={node.bot.name} onStopped={refresh} />}
          </details>)}
        </div> : node.error && <p className="sp-team-assignment-error">{node.error}</p>}
        <SourceChats node={node} open={onOpenConversation} />
        {node.started !== null && node.id !== data.runId && !node.assignments && <small>
          {duration((node.ended ?? data.checkedAt) - node.started)} · Started {timeOf(node.started)}
        </small>}
        {node.lastSignal && <small>Last activity {new Date(node.lastSignal).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</small>}
        {node.id !== data.runId && !node.assignments && !(node.state === "source" && node.sources) &&
          <button type="button" className="sp-team-open-chat" onClick={() => onOpenConversation(node.conversationId)}>{node.state === "source" ? "Open source chat" : "Open worker chat"}<span aria-hidden="true">↗</span></button>}
        {node.id !== data.runId && !node.assignments && node.state === "working" && node.runId && <StopTeammate runId={node.runId} name={node.bot.name} onStopped={refresh} />}
        </div>
      </section>}
    </>}
    <footer className="sp-team-footer">
      {data && <div className="sp-team-phase-heading">
        <span>{stale ? "Last update" : data.running ? "Live" : "Recorded"}</span><strong role="status">
          {data.phaseStatus || phases.find(phase => phase.id === data.phase)?.label}
        </strong>
      </div>}
      {data?.phase && <ol className={"sp-team-phases" + (data.phase === "done" ? " is-complete" : "")} aria-label="Task phase">
        {phases.map(phase => <li key={phase.id} aria-current={data.phase === phase.id ? "step" : undefined}>
          <i aria-hidden="true" />{phase.label}
        </li>)}
      </ol>}
      <TeamViewPreference />
    </footer>
  </div>;
}

const timeOf = (value: number) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The timeline follows assignments in time order. Repeated assignments to one agent share a card only on the map. */
function ActivityTimeline({ data, onOpen, refresh }: {
  data: TeamActivitySnapshot; onOpen: (id: string) => void; refresh: () => void;
}) {
  const sources = data.nodes.filter(node => node.state === "source");
  const agents = data.nodes.filter(node => node.state !== "source").sort((left, right) =>
    left.id === data.runId ? -1 : right.id === data.runId ? 1 : (left.started ?? 0) - (right.started ?? 0));
  const byId = new Map(data.nodes.map(node => [node.id, node]));
  return <>
    <ol className="sp-activity-log" aria-label="Activity timeline">
      {agents.map(node => {
        const root = node.id === data.runId;
        const assigned = data.edges.find(edge => edge.kind === "assignment" && edge.to === node.id);
        const parent = assigned && byId.get(assigned.from);
        const inputs = data.edges.filter(edge => edge.kind === "context" && edge.to === node.id);
        const handoff = root && node.detail.startsWith("Task transferred from");
        return <li key={node.id} className={`sp-team-node ${node.state}`} data-bot-id={node.bot.id}>
          <div>
            <BotAvatar bot={node.bot} />
            <strong>{node.bot.name}</strong>
            <small>{root ? "Task owner" : node.role}</small>
            {node.started !== null && <time dateTime={new Date(node.started).toISOString()}>{timeOf(node.started)}</time>}
          </div>
          <p className={`sp-team-status ${node.state}`} role={root ? "status" : undefined}>{node.status}</p>
          {!root && <p>{node.task}</p>}
          {(handoff || node.state === "attention") && node.detail !== node.status && <p>{node.detail}</p>}
          {node.error && <p className="sp-team-assignment-error">{node.error}</p>}
          {!root && <div className="sp-timeline-actions">
            <button type="button" className="sp-team-open-chat" onClick={() => onOpen(node.conversationId)}>
              {node.ended === null ? "Open worker chat" : "View result and checks"} ↗
            </button>
            {node.state === "working" && node.runId && <StopTeammate runId={node.runId} name={node.bot.name} onStopped={refresh} />}
          </div>}
          <details>
            <summary>{root ? "Task details" : parent ? `Assigned by ${parent.bot.name}` : "Assignment details"}</summary>
            {root && <p>{node.task}</p>}
            {!handoff && node.state !== "attention" && node.detail !== node.status && <p>{node.detail}</p>}
            {node.work && <p>{teamWorkLabel[node.work]}</p>}
            {teamModelLabel(node) && <p>{teamModelLabel(node)}</p>}
            {node.lastEvidence !== null && <p>Last evidence · {timeOf(node.lastEvidence)}</p>}
            {node.lastSignal !== null && <p>Last activity · {timeOf(node.lastSignal)}</p>}
            {node.ended !== null && <p>Ended · {timeOf(node.ended)}</p>}
            {inputs.map(edge => {
              const source = byId.get(edge.from);
              return source && <button key={edge.id} className="sp-team-open-chat" type="button" onClick={() => onOpen(source.conversationId)}>
                {edge.label} · {source.bot.name} ↗
              </button>;
            })}
          </details>
        </li>;
      })}
    </ol>
    {sources.length > 0 && <details className="sp-context-sources"><summary>Shared context · {sources.length}</summary>
      {sources.map(node => <div key={node.id}>
        <button type="button" className="sp-team-open-chat" onClick={() => onOpen(node.conversationId)}>
          {node.bot.name} · {node.task} ↗
        </button>
        <p>{node.detail}</p>
      </div>)}
    </details>}
  </>;
}
