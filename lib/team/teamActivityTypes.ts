import type { BotIdentity } from "./botTypes";
import type { AttemptActivity } from "../agent/attemptActivity";

/** What a delegated run may do in the workspace: read only, run commands, write its assigned files, or write code. */
export type TeamActivityWork = "read" | "commands" | "files" | "code";
export type TeamActivityRunNode = {
  id: string; runId: string | null; conversationId: string; bot: BotIdentity;
  role: string; task: string; state: "working" | "completed" | "attention" | "stopped" | "source";
  status: string; detail: string; started: number | null; ended: number | null;
  lastSignal: number | null; lastEvidence: number | null;
  error?: string;
  /** Confirmed changes of owner in task event order, including returns to an earlier owner. */
  handoffs?: { id: string; at: number; from: BotIdentity; to: BotIdentity }[];
  /** Most recent sender, or the original owner when only a speaker change was recorded. */
  transferredFrom?: BotIdentity;
  /** Time of the matching recorded ownership transfer, if available. */
  transferredAt?: number;
  /** Absent for the task's own run and for a run delegated before this was recorded. */
  work?: TeamActivityWork;
  /** The model the run was started with and the name of its connection (the connection's ID once it is no longer configured). */
  model?: string; connection?: string;
};
export type TeamActivityAssignment = TeamActivityRunNode & {
  assignedBy: { id: string; name: string }[];
  contextSources: { id: string; name: string; label: string }[];
};
export type TeamActivityNode = TeamActivityRunNode & {
  assignments?: TeamActivityAssignment[]; assignmentSummary?: string;
  /** The delegated runs shown on this bot's card, the ones that need the user or are working first. */
  tasks?: TeamActivityRunNode[];
  /** How many runs this bot's runs started and how they stand, e.g. "3 subagents · 2 working · 1 done". */
  subagents?: string;
};
export type TeamActivityEdge = {
  id: string; from: string; to: string; kind: "assignment" | "context"; label: string;
  /** A child run per assignment or a tool delivery per context transfer, in time order. Absent on older snapshots. */
  signals?: { id: string; at: number }[];
};
export type TeamActivitySnapshot = {
  runId: string; title: string; running: boolean; checkedAt: number; started: number; ended: number | null;
  phase: "intake" | "assign" | "work" | "review" | "done" | null;
  /** Whole-run stage or outcome; independent of the selected agent. */
  phaseStatus: string;
  /** Aggregate includes every descendant, even if its card is outside the page. */
  activity?: AttemptActivity;
  nodes: TeamActivityNode[]; edges: TeamActivityEdge[]; limited: boolean;
};
