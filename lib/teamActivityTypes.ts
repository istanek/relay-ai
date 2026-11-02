import type { BotIdentity } from "./botTypes";

export type TeamActivityNode = {
  id: string; runId: string | null; conversationId: string; bot: BotIdentity;
  role: string; task: string; state: "working" | "completed" | "attention" | "stopped" | "source";
  status: string; detail: string; started: number | null; ended: number | null;
  lastSignal: number | null; lastEvidence: number | null;
  previousAttempts?: { runId: string | null; conversationId: string; task: string; status: string }[];
};
export type TeamActivityEdge = { id: string; from: string; to: string; kind: "assignment" | "context"; label: string };
export type TeamActivitySnapshot = {
  runId: string; title: string; running: boolean; checkedAt: number; started: number; ended: number | null;
  phase: "intake" | "assign" | "work" | "review" | "done" | null;
  /** Whole-run stage or outcome; independent of the selected agent. */
  phaseStatus: string;
  nodes: TeamActivityNode[]; edges: TeamActivityEdge[]; limited: boolean;
};
