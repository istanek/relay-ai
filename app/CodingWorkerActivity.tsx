"use client";

import { memo, useEffect, useState } from "react";
import type { AgentRun } from "@/lib/types";
import { DEFAULT_BOT, type BotIdentity } from "@/lib/team/botTypes";
import { keepIfEqual } from "@/lib/platform/deepEqual";
import type { WorkerResponse } from "@/lib/team/workerResponsePresentation";
import type { ResponsePart } from "@/lib/client/responsePresentation";
import { codingWorkerAnchor, codingWorkerPhase } from "@/lib/team/codingTranscript";
import TurnResponses from "./TurnResponses";
import type { AttemptActivity } from "@/lib/agent/attemptActivity";

type Worker = AgentRun & { answer: string; liveAnswer?: string; coding?: boolean; parentMessageId?: string; responses?: WorkerResponse[]; responsesTruncated?: boolean };
function identity(worker: Worker): BotIdentity {
  try {
    const saved = worker.bot_snapshot ? JSON.parse(worker.bot_snapshot) as BotIdentity : null;
    if (saved?.id && saved.name) return saved;
  } catch { /* Old runs may not retain a profile snapshot. */ }
  return { ...DEFAULT_BOT, id: "worker", name: "Coding worker" };
}

/** The child keeps its own durable run, identity and approvals; its prose is also visible in the task's main chat. */
export default memo(function CodingWorkerActivity({ run, parts, running, workerId, onOpenConversation, onOpenBot, searchMessageId }: {
  run: AgentRun; parts: ResponsePart[]; running: boolean; workerId: string; onOpenConversation: (id: string) => void; onOpenBot?: (id: string) => void; searchMessageId?: string;
}) {
  const runId = run.id;
  const [snapshot, setSnapshot] = useState<{ runId: string; workers: Worker[]; activity?: AttemptActivity }>({ runId, workers: [] });
  const workers = snapshot.runId === runId ? snapshot.workers : [];
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController(); let busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/workers`, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Worker activity is temporarily unavailable.");
        const data = await response.json() as { workers: Worker[]; activity?: AttemptActivity };
        if (!controller.signal.aborted) {
          setSnapshot(current => keepIfEqual(current, { runId, activity: data.activity, workers: data.workers.filter(worker => worker.coding === true && identity(worker).id === workerId) }));
          setError("");
        }
      } catch { if (!controller.signal.aborted) setError("Worker activity is temporarily unavailable. Open Run details to inspect the recorded work."); }
      finally { busy = false; }
    };
    void refresh();
    const timer = running ? setInterval(() => void refresh(), 1000) : undefined;
    return () => { controller.abort(); clearInterval(timer); };
  }, [runId, running, workerId]);
  const reviewer = parts.find(part => part.bot.id !== workerId)?.bot.name || "The main bot";
  const anchored = new Map(workers.map(worker => [worker.id, codingWorkerAnchor(parts, worker)]));
  const renderWorker = (worker: Worker) => {
      const index = workers.indexOf(worker);
      const bot = identity(worker), content = worker.liveAnswer ?? worker.answer;
      const active = worker.status === "running";
      const workerParts = worker.responses?.map(response => ({ ...response, bot, thinking: "" }))
        ?? (content ? [{ id: `coding-worker-${worker.id}`, bot, content, thinking: "" }] : []);
      const phase = codingWorkerPhase(worker.status, snapshot.activity?.status ?? (running ? "running" : run.status), reviewer, index === workers.length - 1, snapshot.activity?.phase);
      return <div key={worker.id} className="sp-coding-worker-activity" role="region" aria-label="Coding worker activity"><section className="sp-coding-worker-turn" data-worker-run={worker.id}>
        <div className="sp-coding-worker-heading"><span>{index ? `Coding repair ${index}` : "Coding work"} · {phase.label}</span><button type="button" className="sp-worker-open" onClick={() => onOpenConversation(worker.conversation_id)}>Open coding details</button></div>
        {workerParts.length ? <TurnResponses parts={workerParts} done={!active} run={worker} preserveUpdates /> : <p className="sp-coding-worker-note">{bot.name}{active ? " is working on the files…" : " did not produce a text response."}</p>}
        {phase.note && <p className="sp-coding-worker-note" role="status">{phase.note}</p>}
        {worker.error && <p className="sp-coding-worker-note">{worker.error}</p>}
        {(worker.responsesTruncated ?? content.length >= 20000) && <p className="sp-coding-worker-note">Showing the first 20,000 characters. Open coding details for the complete conversation.</p>}
      </section></div>;
  };
  return <>
    <TurnResponses parts={parts} done={!running} onOpenBot={onOpenBot} run={run} searchMessageId={searchMessageId}
      afterPart={part => workers.filter(worker => anchored.get(worker.id) === part.id).map(renderWorker)} />
    {/* Old/incomplete records with no dispatch anchor stay after known parent prose, never above the task. */}
    {workers.filter(worker => !anchored.get(worker.id)).map(renderWorker)}
    {error && <p className="sp-coding-worker-note" role="status">{error}</p>}
  </>;
});
