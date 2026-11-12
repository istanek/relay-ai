"use client";
import { useEffect, useState } from "react";
import type { AgentRun } from "@/lib/types";
import { runReviewSummary } from "@/lib/review/reviewPresentation";
import BotAvatar from "./BotAvatar";
import { DEFAULT_BOT, type BotIdentity } from "@/lib/team/botTypes";
type Worker = AgentRun & { title: string; answer: string };
export default function WorkerResults({ run, onOpenConversation }: { run: AgentRun; onOpenConversation?: (id: string) => void }) {
  const [workers, setWorkers] = useState<Worker[]>([]), [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController(); let busy = false;
    const refresh = async () => {
      if (busy) return; busy = true;
      try {
        const response = await fetch(`/api/runs/${encodeURIComponent(run.id)}/workers`, { signal: controller.signal });
        if (!response.ok) throw new Error("Could not load worker results.");
        const data = await response.json(); if (!controller.signal.aborted) { setWorkers(data.workers); setError(""); }
      } catch { if (!controller.signal.aborted) setError("Worker results could not be loaded. Reopen run details to retry."); }
      finally { busy = false; }
    };
    void refresh(); const timer = run.status === "running" ? setInterval(() => void refresh(), 2000) : undefined;
    return () => { controller.abort(); clearInterval(timer); };
  }, [run.id, run.status]);
  if (error) return <p role="status">{error}</p>;
  if (!workers.length) return null;
  return <div className="sp-workers" aria-label="Delegated workers"><strong>Delegated workers</strong><p className="sp-modal-note">Research workers read and report. Coding workers edit files; the main orchestrator reviews their source and runs checks. All workers share the task&apos;s request allowance.</p>{workers.map(worker => { const review = runReviewSummary(worker); return <details key={worker.id}>
    <summary><BotAvatar bot={worker.bot_snapshot ? JSON.parse(worker.bot_snapshot) as BotIdentity : DEFAULT_BOT} /> {worker.bot_snapshot ? (JSON.parse(worker.bot_snapshot) as BotIdentity).name : "Worker"}: {worker.title} · {worker.status.replaceAll("_", " ")}{review && <span> · {review.label}</span>}</summary>
    {onOpenConversation && <button type="button" className="sp-worker-open" onClick={() => onOpenConversation(worker.conversation_id)}>Open worker chat</button>}
    {worker.error && <p>{worker.error}</p>}<pre>{worker.answer || (worker.status === "running" ? "Working…" : "No final answer was produced.")}</pre>
    {worker.answer.length >= 20000 && <p className="sp-modal-note">Showing the first 20,000 characters. Download the full worker chat for the complete text.</p>}
    {worker.stats && <p className="sp-modal-note">{JSON.parse(worker.stats).completionTokens} output tokens · {JSON.parse(worker.stats).promptTokens} input tokens</p>}
    <a href={`/api/runs/${encodeURIComponent(worker.id)}/receipt`} download>Download worker record</a>
    {" · "}<a href={`/api/conversations/${encodeURIComponent(worker.conversation_id)}`} download={`worker-${worker.id}.json`}>Download full worker chat</a>
  </details>; })}</div>;
}
