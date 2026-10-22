"use client";
import { useEffect, useState } from "react";
import type { AgentRun } from "@/lib/types";
import { taskBudgetLabels } from "@/lib/reviewPresentation";
import type { JevUsageSummary } from "@/lib/jevUsageTypes";
import JevUsageView from "./JevUsageView";

type State = { task: { taskId: string; attempt: number; attemptState: string; ownerBotName: string; state: string; roundsUsed: number; roundLimit: number; roundsRemaining: number | null; contractVersion: number } | null;
  attempts: { run_id: string; state: string; parent_run_id: string | null }[]; jevUsage?: JevUsageSummary };

/** The application shows measured task state; this is not an extra model agent. */
export default function TaskOversight({ run, initialUsage }: { run: AgentRun; initialUsage?: JevUsageSummary }) {
  const [state, setState] = useState<State | null>(null);
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    setState(null);
    const refresh = async () => {
      try {
        const response = await fetch(`/api/runs/${encodeURIComponent(run.id)}/task`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) return;
        const value = await response.json(); if (!controller.signal.aborted) setState(value);
      } catch { /* A saved run receipt remains available if polling is interrupted. */ }
      finally { if (!controller.signal.aborted && run.status === "running") timer = setTimeout(refresh, 2000); }
    };
    void refresh();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [run.id, run.status]);
  const task = state?.task, workers = state?.attempts.filter(attempt => attempt.parent_run_id) ?? [];
  const labels = task ? taskBudgetLabels(task) : null;
  const usage = state?.jevUsage ?? initialUsage;
  return <>{task && labels && <div className="sp-receipt-contract" aria-label="Live task oversight">
    <strong>Task oversight · {task.ownerBotName}</strong>
    <p>Task: {labels.task} · {task.roundsUsed}{task.roundLimit === 0 ? " shared model requests · no fixed limit" : ` / ${task.roundLimit} shared model requests`}</p>
    <p>Attempt {task.attempt}: {labels.attempt}</p>
    {workers.length > 0 && <p>{workers.filter(worker => worker.state === "running").length} consultations running · {workers.filter(worker => worker.state === "completed").length} returned · {workers.length} total</p>}
    <small>{labels.continuation}</small>
  </div>}{usage && <JevUsageView usage={usage} />}</>;
}
