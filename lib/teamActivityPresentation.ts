import type { TeamActivityNode, TeamActivitySnapshot } from "./teamActivityTypes";

/** Fold sequential limit recovery into a stable card; keep the recorded graph untouched. */
export function teamActivityPresentation(snapshot: TeamActivitySnapshot): TeamActivitySnapshot {
  const nodes: TeamActivityNode[] = [], aliases = new Map<string, string>();
  const parent = (id: string) => snapshot.edges.find(edge => edge.kind === "assignment" && edge.to === id)?.from;
  const resolve = (id: string) => aliases.get(id) ?? id;
  for (const node of snapshot.nodes) {
    const owner = parent(node.id);
    const candidates = node.id !== snapshot.runId && node.state !== "source" && owner && node.started !== null
      ? nodes.filter(previous => previous.id !== snapshot.runId && previous.state !== "source"
        && previous.bot.id === node.bot.id && previous.role === node.role && parent(previous.id) === owner
        && previous.status === "Limit reached" && previous.ended !== null && previous.ended <= node.started!)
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
