import type { BotIdentity } from "./botTypes";

export type TeamActivityNode = {
  id: string; runId: string | null; conversationId: string; bot: BotIdentity;
  role: string; task: string; state: "working" | "completed" | "attention" | "stopped" | "source";
  status: string; detail: string; started: number | null; ended: number | null;
  lastSignal: number | null; lastEvidence: number | null;
  /** Display-only history of earlier sequential assignments, including different tasks and outcomes. */
  previousAttempts?: { runId: string | null; conversationId: string; task: string; status: string }[];
};
export type TeamActivityEdge = { id: string; from: string; to: string; kind: "assignment" | "context"; label: string };
export type TeamMessageView = {
  id: string; senderRunId: string; recipientRunId: string; kind: "finding" | "blocker" | "question";
  body: string; reply: string; status: string; created: number; waiting: boolean;
};
export type TeamActivitySnapshot = {
  runId: string; title: string; running: boolean; checkedAt: number; started: number; ended: number | null;
  phase: "intake" | "assign" | "work" | "review" | "done";
  nodes: TeamActivityNode[]; edges: TeamActivityEdge[]; limited: boolean;
  messages?: TeamMessageView[];
};
