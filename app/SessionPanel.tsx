"use client";
import { useEffect, useRef, useState } from "react";
import type { BotIdentity } from "@/lib/team/botTypes";
import type { PlanStep, ReviewTarget } from "@/lib/types";
import type { TeamActivitySnapshot } from "@/lib/team/teamActivityTypes";
import { teamActivityPresentation, teamModelLabel } from "@/lib/client/teamActivityPresentation";
import { contextUsage, planProgress, sessionFiles, sessionTeam, writingRuns, type SessionChange } from "@/lib/client/sessionPanel";
import { ICONS } from "@/lib/client/icons";
import BotAvatar from "./BotAvatar";
import "./sessionPanel.css";

const READ_EVERY = 2500, PLAN_STEPS = 8, HIDDEN_KEY = "spark-chat.session-panel";
const mark = { completed: "✓", in_progress: "→", pending: "○" } as const;
type RunChanges = { runId: string; author?: string; changes: SessionChange[] };
/** The choice as last read or made in this window: the panel is mounted anew for each run and must not flash open. */
let rememberedHidden = false;

/**
 * The activity of a task and the files its runs changed, read while `enabled`: what the Team view and the file review
 * read (GET /api/runs/:id/activity, GET /api/file-changes). It asks again every few seconds while the task works, not
 * while the window is hidden, and once more when the task has ended.
 */
function useSessionReadings(runId: string | null, running: boolean, enabled: boolean) {
  const [activity, setActivity] = useState<TeamActivitySnapshot | null>(null), [stale, setStale] = useState(false);
  const [changes, setChanges] = useState<RunChanges[]>([]);
  useEffect(() => {
    if (!runId || !enabled) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    let live = running, reads = 0;
    const json = async (url: string) => {
      const response = await fetch(url, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) });
      if (!response.ok) throw new Error("Unavailable");
      return response.json();
    };
    const read = async () => {
      if (document.hidden) { timer = setTimeout(read, READ_EVERY); return; }
      try {
        const snapshot: TeamActivitySnapshot = await json(`/api/runs/${encodeURIComponent(runId)}/activity`);
        if (controller.signal.aborted) return;
        live = snapshot.running; setActivity(snapshot); setStale(false);
        // The files change less often than the statuses: every other read while the task works, and once it has ended.
        if (reads++ % 2 === 0 || !live) {
          const lists = await Promise.all(writingRuns(snapshot, runId).map(async run => ({ ...run,
            changes: ((await json(`/api/file-changes?runId=${encodeURIComponent(run.runId)}`)).changes ?? []) as SessionChange[] })));
          if (!controller.signal.aborted) setChanges(lists);
        }
      } catch { if (!controller.signal.aborted) setStale(true); }
      finally { if (!controller.signal.aborted && live) timer = setTimeout(read, READ_EVERY); }
    };
    void read();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [runId, running, enabled]);
  return { activity, stale, changes };
}

function SessionTeam({ runId, activity, stale, onOpenTeam }: {
  runId: string | null; activity: TeamActivitySnapshot | null; stale: boolean; onOpenTeam: () => void;
}) {
  if (!runId) return <p className="sp-session-muted">No task in this chat yet.</p>;
  if (!activity) return <p className="sp-session-muted">{stale ? "The activity could not be read." : "Reading the activity…"}</p>;
  const team = sessionTeam(teamActivityPresentation(activity));
  return <>
    <p className="sp-session-line" data-session-team><span>{team.summary ?? "No subagents in this task"}</span></p>
    {team.mates.map(mate => <p key={mate.id} className={`sp-session-line sp-session-mate ${mate.state}`} data-bot-id={mate.bot.id}>
      <BotAvatar bot={mate.bot} /><span>{mate.bot.name}{teamModelLabel(mate) && <em>{teamModelLabel(mate)}</em>}<small>{mate.status}</small></span>
    </p>)}
    {team.more > 0 && <p className="sp-session-muted">+{team.more} more in the team view</p>}
    {stale && <p className="sp-session-muted">Updates unavailable; this is the last reading.</p>}
    <button type="button" className="sp-session-open" onClick={onOpenTeam}>Open the team view<span aria-hidden="true">↗</span></button>
  </>;
}

function SessionFiles({ runId, changes, onReviewFile }: { runId: string | null; changes: RunChanges[]; onReviewFile: (target: ReviewTarget) => void }) {
  const { files, more } = sessionFiles(changes);
  const none = runId ? "No file written or edited in this task." : "Files a task writes or edits are listed here.";
  if (!files.length) return <p className="sp-session-muted">{none}</p>;
  return <>
    {files.map(file => <button key={`${file.root}\n${file.path}`} type="button" className="sp-session-line sp-session-link sp-session-file"
      onClick={() => onReviewFile({ kind: "file", path: file.path, root: file.root, runId: file.runId, changeId: file.changeId, view: "changes" })}>
      <span>{file.path}<small>{file.label}{file.author ? ` · ${file.author}` : ""}</small></span>
    </button>)}
    {more > 0 && <p className="sp-session-muted">+{more} more in Code &amp; files</p>}
  </>;
}

/**
 * What the chat is working with, beside the chat while the task panel is closed: who answers and where, how full the
 * model's window is, the team of the current task, its plan and the files it wrote. It starts nothing and decides nothing.
 * The parent gives it a key per run, so a new task starts from an empty panel. Hidden, it is a narrow strip with the
 * button that brings it back, and reads nothing; the choice is kept on this computer.
 */
export default function SessionPanel({ bot, model, connection, folder, pinned, context, plan, runId, running, active,
  onBrowse, onOpenTeam, onReviewFile }: {
  bot: BotIdentity; model: string; connection: string; folder: string; pinned: string;
  context: { estimatedTokens: number; limit: number } | null; plan: PlanStep[]; runId: string | null; running: boolean; active: boolean;
  onBrowse: () => void; onOpenTeam: () => void; onReviewFile: (target: ReviewTarget) => void;
}) {
  const [hidden, setHidden] = useState(rememberedHidden);
  useEffect(() => {
    try { rememberedHidden = localStorage.getItem(HIDDEN_KEY) === "hidden"; } catch { /* Optional UI preference. */ }
    setHidden(rememberedHidden);
  }, []);
  // Hiding and showing replace the button that was pressed; focus goes to the one that takes its place.
  const toggle = useRef<HTMLButtonElement>(null);
  const hide = (value: boolean) => {
    rememberedHidden = value; setHidden(value); requestAnimationFrame(() => toggle.current?.focus());
    try { localStorage.setItem(HIDDEN_KEY, value ? "hidden" : "shown"); } catch { /* Optional UI preference. */ }
  };
  const { activity, stale, changes } = useSessionReadings(runId, running, active && !hidden);
  const usage = contextUsage(context), progress = planProgress(plan);
  const folderName = folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
  if (hidden) return <aside className="sp-session-rail" aria-label="Session">
    <button ref={toggle} type="button" aria-label="Show session panel" onClick={() => hide(false)}>
      <span aria-hidden="true">‹</span></button>
  </aside>;
  return <aside className="sp-session" aria-label="Session">
    <header><h2>Session</h2>
      <button ref={toggle} type="button" aria-label="Hide session panel" onClick={() => hide(true)}>
        <span aria-hidden="true">›</span></button></header>
    <section aria-label="Environment">
      <h3>Environment</h3>
      <p className="sp-session-line"><BotAvatar bot={bot} /><span>{bot.name}</span></p>
      <p className="sp-session-line"><i aria-hidden="true">◈</i>
        <span>{model || "No model chosen"}{model && connection && <small>{connection}</small>}</span></p>
      <button type="button" className="sp-session-line sp-session-link" aria-label="Show the files of the working folder" onClick={onBrowse}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS.folder} /></svg>
        <span>{folderName || "No working folder"}{folder && <small>{folder}</small>}</span>
      </button>
      {pinned && <p className="sp-session-note">This chat stays in the folder it started in. New chats use {pinned}.</p>}
    </section>
    <section aria-label="Context">
      <h3>Context</h3>
      {usage ? <>
        <p className="sp-session-line"><span>{usage.label}</span><b>{usage.percent}%</b></p>
        <div className="sp-session-meter" role="img" aria-label={`${usage.percent}% of the model's window used`}>
          <i style={{ width: `${usage.percent}%` }} /></div>
      </> : <p className="sp-session-muted">Measured with the next request.</p>}
    </section>
    <section aria-label="Team"><h3>Team</h3><SessionTeam runId={runId} activity={activity} stale={stale} onOpenTeam={onOpenTeam} /></section>
    {progress && <section aria-label="Plan">
      <h3>Plan</h3>
      <p className="sp-session-line"><span>{progress.label}</span></p>
      <ol className="sp-session-plan">{plan.slice(0, PLAN_STEPS).map((step, index) => <li key={index} data-status={step.status}>
        <i aria-hidden="true">{mark[step.status]}</i>{step.step}</li>)}</ol>
      {plan.length > PLAN_STEPS && <p className="sp-session-muted">+{plan.length - PLAN_STEPS} more steps in the chat</p>}
    </section>}
    <section aria-label="Files"><h3>Files</h3><SessionFiles runId={runId} changes={changes} onReviewFile={onReviewFile} /></section>
  </aside>;
}
