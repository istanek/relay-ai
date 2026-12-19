import type {
  TeamActivityAssignment, TeamActivityEdge, TeamActivityNode, TeamActivityRunNode, TeamActivitySnapshot, TeamActivityWork,
} from "../team/teamActivityTypes";

export type TeamMapMode = "tasks" | "agents";
export type TeamMapNode = TeamActivityNode & {
  /** Earlier chats behind this agent's point. These are never counted as work on the current task. */
  sources?: TeamActivityRunNode[];
  /** Reuse a sender already on the map, including a previous owner shared by two recipients. */
  transferredFromId?: string;
};
export type TeamMapSnapshot = Omit<TeamActivitySnapshot, "nodes"> & { nodes: TeamMapNode[]; grouping: TeamMapMode };

const latest = (nodes: TeamActivityNode[]) => nodes.reduce((chosen, node) => (node.started ?? -1) >= (chosen.started ?? -1) ? node : chosen);
const maximum = (values: (number | null)[]) => values.some(value => value !== null) ? Math.max(...values.filter((value): value is number => value !== null)) : null;
const countLabel = (count: number, text: string) => count ? `${count} ${text}` : "";

/** What a delegated run may do in the workspace, as the Team view names it. */
export const teamWorkLabel: Record<TeamActivityWork, string> = {
  read: "Read-only", commands: "Runs commands", files: "Writes files", code: "Writes code",
};

/** The model a run works on and its connection, in one line; empty for a card with no run (a retrieved source). */
export const teamModelLabel = (run: Pick<TeamActivityRunNode, "model" | "connection">) =>
  run.model ? run.connection ? `${run.model} · ${run.connection}` : run.model : run.connection ?? "";

/** A run that waits for the user's approval is still open: its state is attention and it has not ended. */
const needsUser = (run: TeamActivityRunNode) => run.state === "attention" && run.ended === null;
const taskRank = (run: TeamActivityRunNode) => needsUser(run) ? 0 : run.state === "working" ? 1 : run.ended === null ? 2 : 3;

/** How many runs an agent started and how they stand; the parts that are zero are left out. */
function subagentSummary(runs: TeamActivityRunNode[], mode: TeamMapMode): string {
  const count = (test: (run: TeamActivityRunNode) => boolean) => runs.filter(test).length;
  const attention = count(run => run.state === "attention" && run.ended !== null);
  const noun = mode === "agents" ? "delegated task" : "subagent";
  return [`${runs.length} ${noun}${runs.length === 1 ? "" : "s"}`, countLabel(count(run => run.state === "working"), "working"),
    countLabel(count(needsUser), "waiting for approval"), countLabel(count(run => run.state === "completed"), "done"),
    countLabel(attention, attention === 1 ? "needs attention" : "need attention"), countLabel(count(run => run.state === "stopped"), "stopped"),
  ].filter(Boolean).join(" · ");
}

/**
 * What a bot's card says about delegated work, beside its own status: the delegated runs it received (`tasks`, the
 * ones that need the user or are working first) and a count of the runs its own runs started (`subagents`).
 */
function delegatedWork(group: TeamActivityNode[], snapshot: TeamActivitySnapshot, mode: TeamMapMode): Pick<TeamActivityNode, "tasks" | "subagents"> {
  if (group[0].state === "source") return {};
  const ids = new Set(group.map(node => node.id));
  const started = snapshot.nodes.filter(node => node.state !== "source" &&
    snapshot.edges.some(edge => edge.kind === "assignment" && edge.to === node.id && ids.has(edge.from)));
  const tasks = group.filter(node => node.id !== snapshot.runId)
    .sort((a, b) => taskRank(a) - taskRank(b) || (b.started ?? 0) - (a.started ?? 0));
  return { ...(tasks.length ? { tasks } : {}), ...(started.length ? { subagents: subagentSummary(started, mode) } : {}) };
}

/**
 * Which card a run belongs to. One card per bot, except below a teammate that delegates: a teammate that reads or
 * writes its assigned files, is not the task's own run and gave this run its task. Its readers have cards of their
 * own, a level below its card, so the tree of the task is the tree on the map, also where one bot works on both levels.
 */
function cardKeys(snapshot: TeamActivitySnapshot) {
  const byId = new Map(snapshot.nodes.map(node => [node.id, node])), keys = new Map<string, string>();
  /** The delegating teammate that gave this run its task; undefined for a run the task's own run started. */
  const lead = (node: TeamActivityNode): TeamActivityNode | undefined => {
    const from = byId.get(snapshot.edges.find(edge => edge.kind === "assignment" && edge.to === node.id)?.from ?? "");
    return from && from.id !== snapshot.runId && (from.work === "read" || from.work === "files") ? from : undefined;
  };
  const key = (node: TeamActivityNode): string => {
    // Retrieved history is context, not another assignment of the current task.
    if (node.state === "source") return `source:${node.id}`;
    if (!keys.has(node.id)) {
      keys.set(node.id, node.bot.id);
      const from = lead(node);
      if (from) keys.set(node.id, `${key(from)}>${node.bot.id}`);
    }
    return keys.get(node.id)!;
  };
  return { key, lead };
}
/**
 * What a card a level below a delegating teammate says in place of its role: whom it reads for. The same bot can
 * stand on both levels, and the lines alone did not say which card is whose (the owner's trial of 2026-12-15: "prijde
 * mi to uz zmateny").
 */
const readerRole = (node: TeamActivityNode, lead: TeamActivityNode) =>
  lead.bot.id === node.bot.id ? "Reads a part for itself" : `Reads for ${lead.bot.name}`;

/** Repeated runs share one arrow. A batch that delivered several results on this arrow still counts as one delivery. */
function cardEdges(edges: TeamActivityEdge[], aliases: Map<string, string>) {
  const grouped = new Map<string, TeamActivityEdge>();
  for (const edge of edges) {
    const from = aliases.get(edge.from) ?? edge.from, to = aliases.get(edge.to) ?? edge.to;
    if (from === to) continue;
    const key = JSON.stringify([from, to, edge.kind, edge.label]);
    let link = grouped.get(key);
    if (!link) {
      link = { id: edge.id, from, to, kind: edge.kind, label: edge.label };
      grouped.set(key, link);
    }
    for (const signal of edge.signals ?? []) {
      const signals = link.signals ??= [];
      if (!signals.some(item => item.id === signal.id)) signals.push(signal);
    }
  }
  for (const link of grouped.values()) link.signals?.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  return [...grouped.values()];
}

/** Only the first handoff from an otherwise absent sender needs a separate portrait. */
function reuseSenders(nodes: TeamMapNode[]) {
  const points = new Map(nodes.map(node => [node.bot.id, node.id]));
  for (const node of nodes) {
    if (!node.transferredFrom) continue;
    const sender = node.transferredFrom.id;
    const existing = points.get(sender);
    if (existing) node.transferredFromId = existing;
    else points.set(sender, `previous:${node.id}`);
  }
}

/** Keep the task tree by default. The agent view merges identities across levels without rewriting recorded runs. */
export function teamActivityPresentation(snapshot: TeamActivitySnapshot, mode: TeamMapMode = "tasks"): TeamMapSnapshot {
  const groups = new Map<string, TeamActivityNode[]>(), aliases = new Map<string, string>(), cards = cardKeys(snapshot);
  for (const node of snapshot.nodes) {
    const key = mode === "agents" ? node.bot.id : cards.key(node), group = groups.get(key) ?? [];
    group.push(node); groups.set(key, group);
  }
  for (const [key, group] of groups) {
    const sourceOnly = mode === "tasks" && group[0].state === "source";
    const id = group.find(node => node.id === snapshot.runId)?.id ?? (sourceOnly ? group[0].id : `agent:${key}`);
    group.forEach(node => aliases.set(node.id, id));
  }
  const nodes = [...groups.values()].map((members): TeamMapNode => {
    const group = members.filter(node => node.state !== "source");
    const sources = members.filter(node => node.state === "source");
    const id = aliases.get(members[0].id)!;
    if (!group.length) {
      if (sources.length === 1) return { ...sources[0], id };
      return { ...sources[0], id, sources, runId: null, role: "Earlier chats", status: `${sources.length} source chats`,
        detail: "These chats supplied context. Retrieving earlier work does not start the agent." };
    }
    const history = sources.length ? { sources } : {};
    const delegated = delegatedWork(group, snapshot, mode), lead = mode === "tasks" ? cards.lead(group[0]) : undefined;
    const reads = lead ? { role: readerRole(group[0], lead) } : {};
    if (group.length === 1) return { ...group[0], id, ...delegated, ...reads, ...history };
    const active = group.filter(node => node.state === "working" || node.state === "attention" && node.ended === null);
    const attention = group.filter(node => node.state === "attention"), completed = group.filter(node => node.state === "completed"), stopped = group.filter(node => node.state === "stopped");
    const stopping = stopped.filter(node => node.ended === null);
    const pendingApproval = active.filter(node => node.state === "attention");
    const focus = latest(pendingApproval.length ? pendingApproval : active.length ? active : stopping.length ? stopping : attention.length ? attention : group);
    const root = group.find(node => node.id === snapshot.runId), primary = root ?? focus;
    const attentionEnded = attention.filter(node => node.ended !== null).length;
    const counts = [countLabel(active.length, "active"), countLabel(completed.length, "completed"), countLabel(attentionEnded, attentionEnded === 1 ? "needs attention" : "need attention"), countLabel(stopped.length, "stopped")].filter(Boolean).join(" · ");
    const state = pendingApproval.length ? "attention" : active.length ? "working" : stopping.length ? "stopped" : attention.length ? "attention" : stopped.length ? "stopped" : "completed";
    const status = pendingApproval.length ? "Waiting for your approval" : active.length > 1 ? `${active.length} assignments active` : active.length ? focus.status : stopping.length ? "Stop accepted · finishing cleanup"
      : attention.length ? "Needs attention" : stopped.length ? completed.length ? "Some assignments stopped" : "Stopped" : "Assignments completed";
    const roles = [...new Set(group.map(node => node.role))];
    const assignments: TeamActivityAssignment[] = group.map(node => ({ ...node,
      assignedBy: snapshot.edges.filter(edge => edge.kind === "assignment" && edge.to === node.id).flatMap(edge => {
        const source = snapshot.nodes.find(item => item.id === edge.from); return source ? [{ id: source.id, name: source.bot.name }] : [];
      }),
      contextSources: snapshot.edges.filter(edge => edge.kind === "context" && edge.to === node.id).flatMap(edge => {
        const source = snapshot.nodes.find(item => item.id === edge.from); return source ? [{ id: source.id, name: source.bot.name, label: edge.label }] : [];
      }),
    }));
    const starts = group.flatMap(node => node.started === null ? [] : [node.started]);
    return { ...primary, id, state, status, ...history,
      role: root?.role ?? reads.role ?? (roles.length === 1 ? roles[0] : "Multiple roles"),
      detail: `${group.length} assignments in this task. Each assignment keeps its own result and evidence.`, assignmentSummary: counts,
      started: starts.length ? Math.min(...starts) : null,
      ended: active.length || stopping.length ? null : maximum(group.map(node => node.ended)),
      lastSignal: maximum(group.map(node => node.lastSignal)), lastEvidence: maximum(group.map(node => node.lastEvidence)), assignments, ...delegated,
    } satisfies TeamActivityNode;
  });
  if (mode === "agents") reuseSenders(nodes);
  return { ...snapshot, grouping: mode, nodes, edges: cardEdges(snapshot.edges, aliases) };
}
