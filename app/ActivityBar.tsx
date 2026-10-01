"use client";
import { useId, useState } from "react";
import { ICONS, type IconName } from "@/lib/icons";
import type { Attachment, ToolStageState } from "@/lib/types";
import StageAttachments from "./StageAttachments";

type Stage = { id: string; label: string; detail?: string; icon?: string; state: ToolStageState; attachments?: Attachment[] };
type Group = { id: string; question: string; stages: Stage[]; done: boolean; run?: { status: string } };
const stateLabel = { active: "Running", queued: "Queued", done: "Done", error: "Failed", stopped: "Stopped", warning: "Review", unverified: "Not verified" };
function Mark({ stage }: { stage?: Stage }) {
  return <span className={`sp-tool-mark ${stage?.state || "active"}`}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[(stage?.icon || "list") as IconName] || ICONS.list} /></svg></span>;
}

export default function ActivityBar({ turns, running, elapsed }: { turns: Group[]; running: boolean; elapsed: number }) {
  const [open, setOpen] = useState(false), id = useId();
  const groups = turns.filter(turn => turn.stages.length);
  const count = groups.reduce((sum, turn) => sum + turn.stages.length, 0);
  const current = turns.at(-1);
  const latest = running ? current?.stages.slice().reverse().find(stage => stage.state === "active") || current?.stages.at(-1) : groups.at(-1)?.stages.at(-1);
  if (!running && !count) return null;
  return <section className={`sp-tool-activity${running ? " is-running" : ""}`} aria-label="Agent activity">
    <button type="button" className="sp-tool-toggle" aria-label="Tool activity" aria-expanded={open} aria-controls={id} disabled={!count} onClick={() => setOpen(value => !value)}>
      <Mark stage={running ? latest : { id: "history", label: "History", state: "done", icon: "list" }} />
      <span className="sp-tool-current" aria-live="polite"><strong>{latest?.label || "Thinking"}</strong>{running && <small title={latest?.detail}>{latest?.detail || "Preparing the next step…"}</small>}</span>
      <span className="sp-tool-meta"><small>{running ? `Working · ${elapsed}s · ` : "Tool history · "}{count} step{count === 1 ? "" : "s"}</small></span>
      <svg className="sp-tool-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
    </button>
    {running && <div className="sp-tool-progress" aria-hidden="true"><i /></div>}
    {open && <div id={id} className="sp-tool-history" role="region" aria-label="Tool history">
      {[...groups].reverse().map(group => <div className="sp-tool-group" key={group.id}>
        <p className="sp-tool-question" title={group.question}>{group.question || "Agent task"}</p>
        <ol>{[...group.stages].reverse().map(stage => <li key={stage.id} data-state={stage.state}>
          <Mark stage={stage} /><div><header><strong>{stage.label}</strong><small>{stateLabel[stage.state]}</small></header>{stage.detail && <p>{stage.detail}</p>}<StageAttachments attachments={stage.attachments} /></div>
        </li>)}</ol>
      </div>)}
    </div>}
  </section>;
}
