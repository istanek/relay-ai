import type { BotIdentity } from "./botTypes";
import type { AttemptActivity } from "../agent/attemptActivity";

export type TeamActivityRunNode = {
  id: string; runId: string | null; conversationId: string; bot: BotIdentity;
  role: string; task: string; state: "working" | "completed" | "attention" | "stopped" | "source";
  status: string; detail: string; started: number | null; ended: number | null;
  lastSignal: number | null; lastEvidence: number | null;
  error?: string;
};
export type TeamActivityAssignment = TeamActivityRunNode & {
  assignedBy: { id: string; name: string }[];
  contextSources: { id: string; name: string; label: string }[];
};
export type TeamActivityNode = TeamActivityRunNode & { assignments?: TeamActivityAssignment[]; assignmentSummary?: string };
export type TeamActivityEdge = { id: string; from: string; to: string; kind: "assignment" | "context"; label: string };
export type TeamActivitySnapshot = {
  runId: string; title: string; running: boolean; checkedAt: number; started: number; ended: number | null;
  phase: "intake" | "assign" | "work" | "review" | "done" | null;
  /** Whole-run stage or outcome; independent of the selected agent. */
  phaseStatus: string;
  /** Aggregate includes every descendant, even if its card is outside the page. */
  activity?: AttemptActivity;
  nodes: TeamActivityNode[]; edges: TeamActivityEdge[]; limited: boolean;
};
