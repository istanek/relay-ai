"use client";

import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { teamModelLabel, type TeamMapMode, type TeamMapNode, type TeamMapSnapshot } from "@/lib/client/teamActivityPresentation";
import { mapHandoffs, teamCurve, teamLanes, teamLinks, teamMapLayout, type Lane, type Link } from "@/lib/client/teamMapLayout";
import { TransferSignal, useTeamMotion } from "./TeamMotion";
import BotAvatar from "./BotAvatar";

const names: Record<Lane, string> = { assignment: "Task", handoff: "Handoff", result: "Result", context: "Context" };
const states = {
  working: "M5 8h6M8 5v6", completed: "M4 8l3 3 5-6", attention: "M8 4v5m0 2v1",
  stopped: "M5 5h6v6H5z", source: "M4 12l8-8M5 4h7v7",
};

function useMapDimensions() {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 340, available: 0 });
  useLayoutEffect(() => {
    const element = box.current!, area = element.parentElement!;
    const measure = () => {
      const width = element.clientWidth;
      if (!width) return;
      const style = getComputedStyle(area);
      const extras = [...area.children].reduce((sum, item) => {
        if (item === element) return sum;
        const css = getComputedStyle(item);
        return sum + item.getBoundingClientRect().height + parseFloat(css.marginBlockStart) + parseFloat(css.marginBlockEnd);
      }, 0);
      const available = Math.floor(area.clientHeight - parseFloat(style.paddingBlockStart) - parseFloat(style.paddingBlockEnd) - extras);
      setSize(old => old.width === width && old.available === available ? old : { width, available });
    };
    const observer = new ResizeObserver(measure);
    const observe = () => {
      observer.disconnect();
      observer.observe(area);
      for (const child of area.children) observer.observe(child);
      measure();
    };
    const changes = new MutationObserver(observe);
    changes.observe(area, { childList: true });
    observe();
    return () => { observer.disconnect(); changes.disconnect(); };
  }, []);
  return { box, ...size };
}

function mapCaption(node: TeamMapNode, mode: TeamMapMode, owner: boolean) {
  if (node.state !== "completed") return node.status;
  if (node.assignments) return `${node.assignments.length} assignments`;
  if (owner || mode === "agents") return node.role;
  return node.status === "Run completed" && node.task ? node.task : node.status;
}

export default function TeamMap({ data, mode, selected, detailId, onSelect, highlight, stale }: {
  mode: TeamMapMode;
  data: TeamMapSnapshot; selected: string | null; detailId: string; onSelect: (id: string) => void; highlight: boolean; stale: boolean;
}) {
  const { box, width, available } = useMapDimensions();
  const marker = useId().replaceAll(":", "");
  const { points, height, portraitScale } = teamMapLayout(data, width, available);
  const links = useMemo(() => teamLinks(data), [data]);
  const { portraits } = useMemo(() => mapHandoffs(data), [data]);
  const lanes = useMemo(() => teamLanes(links), [links]);
  const kinds = Object.keys(names).filter(kind => links.some(link => link.kind === kind)) as Lane[];
  const motion = useTeamMotion(links, data.running, stale);
  const linked = (edge: Link) => motion.replay ? motion.replay.link === edge : !highlight || !selected || edge.to === selected || edge.from === selected;
  const paths = links.map((edge, index) => {
    const from = points.get(edge.from), to = points.get(edge.to);
    return from && to ? teamCurve(from, to, width, lanes[index]) : null;
  });
  const actor = (id: string) => data.nodes.find(node => node.id === id)?.bot.name
    ?? portraits.find(prior => prior.id === id)?.bot.name;
  const step = motion.replay?.link;
  const caption = step && `${actor(step.from)} → ${actor(step.to)} · ${step.label}`;

  return <>
    <div ref={box} className="sp-team-map" style={{ height, "--portrait": portraitScale } as CSSProperties} role="group" aria-label="Team collaboration map" aria-description={data.title}
      data-grouping={mode} data-live={data.running && !stale} data-solo={points.size === 1}>
      <svg className="sp-team-connections" aria-hidden="true">
        <defs>{kinds.map(kind => <marker key={kind} className={kind} id={marker + kind} viewBox="0 0 8 8"
          refX="7" refY="4" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto">
          <path d="M0 0 8 4 0 8 2 4z" />
        </marker>)}</defs>
        {links.map((edge, index) => paths[index] && <path key={edge.id} className={edge.kind}
          data-related={linked(edge)} data-playing={step === edge} d={paths[index]!} markerEnd={`url(#${marker + edge.kind})`} />)}
        {motion.signals.map(event => {
          const index = links.findIndex(edge => edge.id === event.link.id);
          const path = paths[index];
          return path && <TransferSignal key={event.key} edge={links[index]} path={path} />;
        })}
      </svg>
      {data.nodes.map(node => {
        const point = points.get(node.id)!;
        const style = { width: point.width, top: point.y, left: point.x };
        const pressed = selected === node.id;
        const subtitle = mapCaption(node, mode, node.id === data.runId);
        // What the agent runs on, as the Session panel's line says it; a card without a known model has no such line.
        const model = teamModelLabel(node);
        return <div key={node.id} className="sp-map-pair">
          {portraits.filter(item => item.owner === node.id).map(({ id, bot }) => {
            const prior = points.get(id)!;
            return <div key={id} className="sp-map-before" style={{ width: prior.width, top: prior.y, left: prior.x }}>
              <span className="sp-map-face"><BotAvatar bot={bot} /></span>
              <strong>{bot.name}</strong><span>Handed over</span>
            </div>;
          })}
          <button type="button" className={`sp-team-node ${node.state}`} data-agent-id={node.id} data-bot-id={node.bot.id}
            style={style} aria-controls={detailId} aria-pressed={pressed} onClick={() => onSelect(node.id)}
            aria-label={[...new Set([node.bot.name, node.role, subtitle, node.status]), ...(model ? [model] : [])].join(", ")}>
            <span className="sp-map-face">
              <BotAvatar bot={node.bot} />
              <svg className="sp-map-indicator" viewBox="0 0 16 16" aria-hidden="true"><path d={states[node.state]} /></svg>
            </span>
            <strong>{node.bot.name}</strong>
            <span className={`sp-team-status ${node.state}`}>{subtitle}</span>
            {model && <span className="sp-team-model">{model}</span>}
          </button>
        </div>;
      })}
    </div>
    {!!links.length && <div className="sp-team-legend">
      <div className="sp-team-key" hidden={!!step}>{kinds.map(kind =>
        <span key={kind}><i className={kind} aria-hidden="true" />{names[kind]}</span>)}</div>
      {step && <div className="sp-team-current" role="status">
        <span>{(motion.index ?? 0) + 1} / {motion.count}</span><b>{caption}</b>
      </div>}
      {motion.available && <button type="button" className="sp-team-replay" onClick={motion.toggle}
        aria-description={step ? "Recorded transfers in time order" : "Replay recorded transfers with shortened pauses"}>
        <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
          <path d={motion.label === "Stop replay" ? "M3 3h10v10H3z" : "M3 2 14 8 3 14Z"} />
        </svg>{motion.label}
      </button>}
    </div>}
  </>;
}

/** Accessible, exact names for the arrows touching the selected agent. Each link selects the other endpoint. */
export function AgentLinks({ data, node, onSelect }: {
  data: TeamMapSnapshot; node: TeamMapNode; onSelect: (id: string) => void;
}) {
  const links = teamLinks(data).filter(edge => edge.from === node.id || edge.to === node.id);
  if (!links.length) return null;
  const { portraits } = mapHandoffs(data);
  return <div className="sp-team-sources" role="group" aria-label={`Connections for ${node.bot.name}`}>
    {links.map(edge => {
      const incoming = edge.to === node.id;
      const peerId = incoming ? edge.from : edge.to;
      const peer = data.nodes.find(item => item.id === peerId);
      const other = peer?.bot ?? portraits.find(item => item.id === peerId)?.bot;
      if (!other) return null;
      const from = incoming ? other : node.bot, to = incoming ? node.bot : other;
      const label = <><span>{from.name} <i aria-hidden="true">→</i><span className="sp-visually-hidden"> to </span> {to.name}</span>
        <small>{edge.label}</small></>;
      return peer
        ? <button type="button" className={edge.kind} key={edge.id} onClick={() => onSelect(peer.id)}>{label}</button>
        : <div className={edge.kind} key={edge.id}>{label}</div>;
    })}
  </div>;
}
