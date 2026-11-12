"use client";
import { useEffect, useState } from "react";
import type { AgentRun } from "@/lib/types";
import { taskBudgetLabels } from "@/lib/review/reviewPresentation";
import type { JevUsageSummary } from "@/lib/review/jevUsageTypes";
import JevUsageView from "./JevUsageView";
import RunHealthView from "./RunHealthView";
import type { RunHealthReport } from "@/lib/agent/runHealth";
import type { IndependentObservation } from "@/lib/agent/spectreObservation";

type State = { task: { taskId: string; attempt: number; attemptState: string; ownerBotName: string; state: string; roundsUsed: number; roundLimit: number; roundsRemaining: number | null; contractVersion: number } | null;
  attempts: { run_id: string; state: string; parent_run_id: string | null }[]; jevUsage?: JevUsageSummary; health?: RunHealthReport | null; independent?: IndependentObservation | null };

/** The application shows measured task state; this is not an extra model agent. */
export default function TaskOversight({ run, initialUsage }: { run: AgentRun; initialUsage?: JevUsageSummary }) {
  const [state, setState] = useState<State | null>(null);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    const settleUntil = run.status === "running" ? Date.now() + 30000 : Math.min(Date.now() + 30000, (run.ended ?? Date.now()) + 30000);
    setState(null); setStale(false);
    const refresh = async () => {
      let independentPending = false;
      try {
        const response = await fetch(`/api/runs/${encodeURIComponent(run.id)}/task`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]), cache: "no-store" });
        if (!response.ok) throw new Error("Could not read task state.");
        const value = await response.json();
        independentPending = !!value.independent && (!value.independent.available || !value.independent.run || value.independent.run.status === "running");
        if (!controller.signal.aborted) { setState(value); setStale(false); }
      } catch { independentPending = true; if (!controller.signal.aborted) setStale(true); }
      finally { if (!controller.signal.aborted && (run.status === "running" || independentPending && Date.now() < settleUntil)) timer = setTimeout(refresh, 2000); }
    };
    void refresh();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [run.id, run.status, run.ended]);
  const task = state?.task, workers = state?.attempts.filter(attempt => attempt.parent_run_id) ?? [];
  const labels = task ? taskBudgetLabels(task) : null;
  const usage = state?.jevUsage ?? initialUsage;
  return <>{state?.health && <RunHealthView health={state.health} stale={stale} independent={state.independent} />}
    {stale && !state?.health && <p role="status">Live task details are unavailable. Your saved run record remains available.</p>}
    {task && labels && <div className="sp-receipt-contract" aria-label="Live task oversight">
    <strong>Task oversight · {task.ownerBotName}</strong>
    <p>Task: {labels.task} · {task.roundsUsed}{task.roundLimit === 0 ? " shared model requests · no fixed limit" : ` / ${task.roundLimit} shared model requests`}</p>
    <p>Attempt {task.attempt}: {labels.attempt}</p>
    {workers.length > 0 && <p>{workers.filter(worker => worker.state === "running").length} consultations running · {workers.filter(worker => worker.state === "completed").length} returned · {workers.length} total</p>}
    <small>{labels.continuation}</small>
  </div>}{usage && <JevUsageView usage={usage} />}</>;
}
