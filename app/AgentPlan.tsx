"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import type { PlanStep } from "@/lib/types";

const labels = { completed: "Completed", in_progress: "In progress", pending: "Pending" };

export default function AgentPlan({ steps, running }: { steps: PlanStep[]; running: boolean }) {
  const [expanded, setExpanded] = useState(running);
  const listId = useId();
  const currentRow = useRef<HTMLLIElement>(null);
  const current = steps.findIndex(item => item.status === "in_progress");
  const done = steps.filter(item => item.status === "completed").length;

  // Follow a new step, without taking the user back to it on every poll.
  useLayoutEffect(() => {
    const row = currentRow.current;
    const list = row?.parentElement;
    if (!expanded || !row || !list || list.scrollHeight <= list.clientHeight) return;
    const item = row.getBoundingClientRect(), bounds = list.getBoundingClientRect();
    if (item.top < bounds.top || item.bottom > bounds.bottom) {
      list.scrollTop += Math.min(item.top - bounds.top, item.bottom - bounds.bottom);
    }
  }, [expanded, current]);

  return <div className="sp-agent-plan">
    <button type="button" aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(!expanded)}>
      <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true">
        <path d="m3 6 2 2 4-4M12 6h9M3 13l2 2 4-4m3 2h9M4 20h3m5 0h9" />
      </svg>
      <strong>Plan</strong>
      <span className="sp-plan-current">{!expanded && steps[current]?.step}</span>
      <progress value={done} max={steps.length} aria-hidden="true" />
      <span>{done}/{steps.length} complete</span>
      <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    </button>
    <ol id={listId} hidden={!expanded} aria-label="Plan steps">
      {steps.map(({ step, status }, index) => (
        <li key={index} ref={index === current ? currentRow : undefined} data-status={status}
          aria-current={status === "in_progress" ? "step" : undefined}>
          <svg className="rs-line" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            {status === "completed" && <path d="m8 12 3 3 5-6" />}
            {status === "in_progress" && <circle cx="12" cy="12" r="4" fill="currentColor" />}
          </svg>
          <span><span className="sp-visually-hidden">{labels[status]} </span>{step}</span>
        </li>
      ))}
    </ol>
  </div>;
}
