import type { TeamActivityNode, TeamActivitySnapshot } from "./teamActivityTypes";

const timestamp = (value: number | null): value is number => value !== null && Number.isFinite(value) && value >= 0;
const validInterval = (node: TeamActivityNode) => timestamp(node.started)
  && (node.ended === null || timestamp(node.ended) && node.ended >= node.started);

/** Fold unambiguous sequential work into a stable card; keep the recorded graph untouched. */
export function teamActivityPresentation(snapshot: TeamActivitySnapshot): TeamActivitySnapshot {
  const nodes: TeamActivityNode[] = [], aliases = new Map<string, string>();
  const parents = new Map<string, string | null>();
  for (const edge of snapshot.edges) if (edge.kind === "assignment") {
    if (!parents.has(edge.to)) parents.set(edge.to, edge.from);
    else if (parents.get(edge.to) !== edge.from) parents.set(edge.to, null);
  }
  const resolve = (id: string) => aliases.get(id) ?? id;
  // API snapshots are chronological, but grouping must not depend on arrival order.
  // Equal starts cannot establish succession; the ID only stabilizes their layout.
  const ordered = [...snapshot.nodes].sort((left, right) => {
    if (left.id === right.id) return 0;
    if (left.id === snapshot.runId) return -1;
    if (right.id === snapshot.runId) return 1;
    const start = (timestamp(left.started) ? left.started : Infinity) - (timestamp(right.started) ? right.started : Infinity);
    return start || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  });
  for (const node of ordered) {
    const owner = parents.get(node.id);
    const candidates = node.id !== snapshot.runId && node.state !== "source" && node.runId && owner && validInterval(node)
      ? nodes.filter(previous => previous.id !== snapshot.runId && previous.state !== "source"
        && previous.state !== "working" && previous.runId && validInterval(previous)
        && previous.bot.id === node.bot.id && previous.role === node.role && parents.get(previous.id) === owner
        && timestamp(previous.started) && previous.started < node.started!
        && timestamp(previous.ended) && previous.ended <= node.started!)
      : [];
    // Multiple possible predecessors are ambiguous. Concurrent work remains separate.
    if (candidates.length !== 1) { nodes.push(node); continue; }
    const previous = candidates[0];
    aliases.set(node.id, previous.id);
    nodes[nodes.indexOf(previous)] = { ...node, id: previous.id,
      previousAttempts: [...(previous.previousAttempts ?? []), { runId: previous.runId,
        conversationId: previous.conversationId, task: previous.task, status: previous.status }] };
  }
  const edges = snapshot.edges.map(edge => ({ ...edge, from: resolve(edge.from), to: resolve(edge.to) }))
    .filter((edge, index, all) => edge.from !== edge.to
      && all.findIndex(other => other.from === edge.from && other.to === edge.to && other.kind === edge.kind && other.label === edge.label) === index);
  return { ...snapshot, nodes, edges };
}
