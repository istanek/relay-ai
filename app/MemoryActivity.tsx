"use client";
import { useEffect, useRef, useState } from "react";

type Write = { id: string; key: string; value: string; scope: string; operation: string; updated: number };
type Activity = { runId: string; botId: string; botName: string; writes: Write[];
  recall: { method: string; semantic: string; supplied: { id: string; title: string; kind: string }[] } | null;
  learning: { saved: number; retired: number; procedures?: number; procedureNotes?: { id: string; title: string; status: string; steps?: string[]; checks?: string[] }[];
    retiredNotes?: string[]; status: string } | null };
type Data = { activity: Activity[]; pending: boolean };
const statusText: Record<string, string> = {
  pending: "Saving lessons…", saved: "Learning finished", "no-new-lessons": "No new lessons to save",
  "nothing-to-learn": "No reusable evidence to save", disabled: "Automatic learning is off",
  "history-only": "Run history retained; no automatic lessons", "account-history-only": "Account data stays in chat history",
  unavailable: "Could not extract lessons", cancelled: "Learning interrupted", interrupted: "Learning interrupted",
};

/** One collapsed footer per finished run. Old chats fetch only when scrolled into view. */
export default function MemoryActivity({ runId }: { runId: string }) {
  const element = useRef<HTMLDetailsElement>(null);
  const [data, setData] = useState<Data | null>(null), [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined, started = false;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/memory`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Memory activity is unavailable.");
        const value: Data = await response.json(); if (controller.signal.aborted) return;
        setData(value); setError("");
        if (value.pending) timer = setTimeout(() => void refresh(), 2000);
      } catch (error) { if (!controller.signal.aborted) setError((error as Error).message); }
    };
    const observer = new IntersectionObserver(entries => {
      if (!started && entries.some(entry => entry.isIntersecting)) { started = true; void refresh(); observer.disconnect(); }
    }, { rootMargin: "200px" });
    if (element.current) observer.observe(element.current);
    return () => { observer.disconnect(); controller.abort(); clearTimeout(timer); };
  }, [runId]);
  const groups = new Map<string, Activity[]>();
  for (const item of data?.activity ?? []) groups.set(item.botId, [...(groups.get(item.botId) ?? []), item]);
  const saved = data?.activity.reduce((sum, item) => sum + item.writes.length + (item.learning?.procedureNotes?.length ?? 0), 0) ?? 0;
  const recalled = data?.activity.some(item => item.recall?.supplied?.length);
  const retired = data?.activity.reduce((sum, item) => sum + (item.learning?.retired ?? 0), 0);
  const issue = data?.activity.some(item => ["unavailable", "cancelled", "interrupted"].includes(item.learning?.status ?? ""));
  if (data && !saved && !recalled && !retired && !issue && !error && !data.pending) return null;
  const label = error ? "unavailable" : saved ? `${saved} saved` : retired ? `${retired} retired` : issue ? "learning incomplete"
    : recalled ? "context supplied" : "saving…";
  return <details ref={element} className="sp-memory-activity" data-placeholder={!data && !error || undefined} data-run-id={runId}>
    <summary>Memory · {label}{saved && data?.pending ? " · saving lessons…" : ""}</summary>
    {error && <p role="status">{error}</p>}
    {data && !data.activity.length && <p>No memory writes recorded for this run.</p>}
    {[...groups].map(([botId, items]) => <section key={botId} aria-label={`${items[0].botName} memory`}>
      <strong>{items[0].botName}</strong>
      {items.map(item => <div key={item.runId}>
        {!!item.writes.length && <ul>{item.writes.map(note => <li key={note.id}>
          <span className="sp-memory-entry-title">{note.key.replace(/^learned:/, "").replace(/:[a-f0-9]{12}$/, "")}</span>
          <small>{note.operation === "updated" ? "Updated" : "Saved"} · {note.scope === "global" ? "All projects" : "This project"}</small>
          <p>{note.value}</p>
        </li>)}</ul>}
        {!!item.learning?.procedureNotes?.length && <ul>{item.learning.procedureNotes.map(procedure => <li key={procedure.id}>
          <span className="sp-memory-entry-title">{procedure.title}</span>
          <small>Procedure · {procedure.status === "checked" ? "Source checks passed" : "Candidate for review"}</small>
          {procedure.steps && <ol>{procedure.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>}
          {procedure.checks && <p>Checks: {procedure.checks.join("; ")}</p>}
        </li>)}</ul>}
        {!!item.learning?.retiredNotes?.length && <p>Retired obsolete notes: {item.learning.retiredNotes.join(", ")}</p>}
        <p className="sp-modal-note">{item.learning ? statusText[item.learning.status] ?? item.learning.status : item.writes.length ? "Saved during the task" : "No new memories recorded"}</p>
      </div>)}
    </section>)}
    {!!data?.activity.some(item => item.recall?.supplied.length) && <details><summary>Memory supplied to this run</summary>
      {data.activity.filter(item => item.recall?.supplied.length).map(item => <p key={`${item.runId}:${item.botId}`}><strong>{item.botName}</strong>: {item.recall!.supplied.map(note => `${note.kind === "project" ? "Shared project: " : note.kind === "procedure" ? "Procedure: " : ""}${note.title}`).join("; ")}</p>)}
      <p className="sp-modal-note">Historical context supplied to the model, not confirmation that it used every note.</p>
    </details>}
    {!!saved && <p className="sp-modal-note">These are the writes made during this run. Current memories and learned procedures can be reviewed in the bot’s profile.</p>}
  </details>;
}
