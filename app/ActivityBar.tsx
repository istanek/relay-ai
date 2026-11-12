"use client";
import { ICONS, type IconName } from "@/lib/client/icons";
import { promptCostLine } from "@/lib/client/chatView";
import type { Attachment, ToolStageState } from "@/lib/types";

type Stage = { id: string; label: string; detail?: string; icon?: string; state: ToolStageState; attachments?: Attachment[] };
type Group = { stages: Stage[] };
/** What this request costs, when it is large enough to be worth a sentence (lib/prompt/promptCost.ts). */
type Cost = { tokens: number; seconds: number | null };

function Mark({ stage }: { stage?: Stage }) {
  return <span className={`sp-tool-mark ${stage?.state || "active"}`}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[(stage?.icon || "list") as IconName] || ICONS.list} /></svg></span>;
}

/**
 * The one-line status of the work: what the agent is doing now, how long it has been going, how many steps.
 *
 * It used to open into a list of every step of every turn. The steps are in the transcript now, under the round
 * that made them, so that list was a second copy of what was already on screen - and opening it was one more thing
 * to open in a view the user had to open five things to follow. A run's own record keeps the full list in Run
 * details, where it belongs once the run is history.
 */
export default function ActivityBar({ turns, running, elapsed, promptCost }: { turns: Group[]; running: boolean; elapsed: number; promptCost?: Cost | null }) {
  const groups = turns.filter(turn => turn.stages.length);
  const count = groups.reduce((sum, turn) => sum + turn.stages.length, 0);
  const current = turns.at(-1);
  const latest = running ? current?.stages.slice().reverse().find(stage => stage.state === "active") || current?.stages.at(-1) : groups.at(-1)?.stages.at(-1);
  // Only while nothing else has happened yet: once a step starts, the step is the more useful thing to show.
  const waiting = running && !latest && promptCost ? promptCost : null;
  if (!running && !count) return null;
  return <section className={`sp-tool-activity${running ? " is-running" : ""}`} aria-label="Agent activity">
    <div className="sp-tool-toggle" role="status">
      <Mark stage={running ? latest : { id: "history", label: "History", state: "done", icon: "list" }} />
      {/* Before the first step there is nothing to report but the request itself, and "Thinking" was a guess that
          was often untrue: with reasoning switched off a long wait is the model reading a large prompt, not thinking.
          When the request is big enough to matter, say its size and what that costs. */}
      <span className="sp-tool-current" aria-live="polite"><strong>{running ? latest?.label || (waiting ? promptCostLine(waiting) : "Waiting for the model") : "Run history"}</strong>{running && <small>{latest?.detail || (waiting ? "Nothing is wrong; a large prompt takes this long to read." : "Preparing the next step…")}</small>}</span>
      <span className="sp-tool-meta"><small>{running ? `Working · ${elapsed}s · ` : "Steps · "}{count} step{count === 1 ? "" : "s"}</small></span>
    </div>
    {running && <div className="sp-tool-progress" aria-hidden="true"><i /></div>}
  </section>;
}
