import type { PlanStep } from "../types";
import type { TeamActivityNode, TeamActivitySnapshot } from "../team/teamActivityTypes";

/** A recorded change as the session panel needs it; the full record is lib/tools/fileChanges.ts FileChangeSummary. */
export type SessionChange = { id: string; path: string; root: string; kind: "created" | "modified" | "deleted"; createdAt: number;
  state: "pending" | "completed" | "failed"; undoneAt: number | null };
export type SessionFile = { path: string; root: string; changeId: string; runId: string; label: string; author?: string };

const compact = (tokens: number) => tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M`
  : tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(Math.round(tokens));

/** How full the model's window was at the last request, as a line and a share for the bar. */
export function contextUsage(info: { estimatedTokens: number; limit: number } | null): { label: string; percent: number } | null {
  if (!info || !(info.limit > 0)) return null;
  const percent = Math.max(0, Math.min(100, Math.round(100 * info.estimatedTokens / info.limit)));
  return { label: `≈ ${compact(info.estimatedTokens)} of ${compact(info.limit)} tokens`, percent };
}

/** The plan in one line and the step being worked on, if any. */
export function planProgress(plan: PlanStep[]): { label: string; current: string | null } | null {
  if (!plan.length) return null;
  const done = plan.filter(step => step.status === "completed").length;
  return { label: `${done} of ${plan.length} steps done`, current: plan.find(step => step.status === "in_progress")?.step ?? null };
}

/**
 * The runs of a task whose file changes belong in its list: the task's own run and the delegated runs that may write
 * (a coding worker, a teammate with assigned files). A consultation writes nothing, so it is not asked.
 */
export function writingRuns(snapshot: TeamActivitySnapshot | null, runId: string, limit = 6): { runId: string; author?: string }[] {
  const others = (snapshot?.nodes ?? []).filter(node => node.runId && node.runId !== runId && (node.work === "code" || node.work === "files"))
    .map(node => ({ runId: node.runId!, author: node.bot.name }));
  return [{ runId }, ...others].slice(0, limit);
}

/**
 * One row per file from the recorded changes of those runs, the latest change of each file, newest first. A change
 * that failed or was undone is not a file the task left behind.
 */
export function sessionFiles(lists: { runId: string; author?: string; changes: SessionChange[] }[], limit = 12): { files: SessionFile[]; more: number } {
  const latest = new Map<string, SessionChange & { runId: string; author?: string }>();
  for (const list of lists) for (const change of list.changes) {
    if (change.state !== "completed" || change.undoneAt !== null) continue;
    const key = `${change.root}\n${change.path}`, known = latest.get(key);
    if (!known || change.createdAt >= known.createdAt) latest.set(key, { ...change, runId: list.runId, author: list.author });
  }
  const rows = [...latest.values()].sort((a, b) => b.createdAt - a.createdAt);
  const label = { created: "New", modified: "Edited", deleted: "Deleted" } as const;
  return { files: rows.slice(0, limit).map(change => ({ path: change.path, root: change.root, changeId: change.id, runId: change.runId,
    label: label[change.kind], ...(change.author ? { author: change.author } : {}) })), more: Math.max(0, rows.length - limit) };
}

/** The teammates of a task for the panel: every card but the task's own and the retrieved sources, the busy ones first. */
export function sessionTeam(snapshot: TeamActivitySnapshot | null, limit = 5): { summary: string | null; mates: TeamActivityNode[]; more: number } {
  if (!snapshot) return { summary: null, mates: [], more: 0 };
  const rank = (node: TeamActivityNode) => node.state === "attention" && node.ended === null ? 0 : node.state === "working" ? 1 : 2;
  const mates = snapshot.nodes.filter(node => node.id !== snapshot.runId && node.state !== "source").sort((a, b) => rank(a) - rank(b));
  const summary = snapshot.nodes.find(node => node.id === snapshot.runId)?.subagents ?? null;
  return { summary, mates: mates.slice(0, limit), more: Math.max(0, mates.length - limit) };
}
