"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRun, EndpointModels } from "@/lib/types";
import type { ScheduledTask } from "@/lib/team/taskTypes";
import type { BotProfile } from "@/lib/team/botTypes";
import type { AutonomyState } from "@/lib/team/autonomy";
import { runReviewSummary } from "@/lib/review/reviewPresentation";
import AutonomyBar from "./AutonomyBar";
import TaskEditor from "./TaskEditor";
import type { GoogleCleanup } from "@/lib/integrations/googleWorkspaceTypes";
import TaskAllowedCommands, { type AllowedCommand } from "./TaskAllowedCommands";
/** trigger_folder, trigger_page, trigger_mail: the folder, the web page or the Gmail search the task watches ('' for
 * none). trigger_checked: when it was last looked at. trigger_error: why the last look at a page, or the last question
 * to Gmail, failed (the tasks route). */
export type Task = ScheduledTask & { history: AgentRun[]; waiting?: boolean; trigger_folder?: string; trigger_page?: string; trigger_checked?: number;
  trigger_error?: string; trigger_mail?: string;
  google_cleanup?: GoogleCleanup;
  /** The commands the user allowed the task to run without waiting after outside content, and why they are on hold. */
  allowed_commands?: AllowedCommand[]; commands_hold?: { path: string; at: number } | null };
export function taskStatus(task: Task) {
  // An occurrence that ended and may go on by itself keeps the task until its model's server is ready (lib/team/scheduledTasks.ts).
  const ended = task.active_run ? task.history.some(run => run.id === task.active_run && run.status !== "running") : false;
  if (!task.active_run && !task.run_requested && !task.enabled) {
    return task.last_run && !task.cron && !task.interval_minutes && task.history[0]?.status === "completed" ? "Completed" : "Paused";
  }
  return task.active_run ? task.waiting ? "Waiting for approval" : ended ? "Waiting to continue" : "Running"
    : task.run_requested ? "Queued" : "Scheduled";
}
const ALL_BOTS_KEY = "spark-chat.tasks.allBots";
export default function TasksPanel({ endpoints, choice, workspace, bot, bots, initialTaskId, onClose, onOpenConversation }: {
  endpoints: EndpointModels[]; choice: { endpoint: string; model: string } | null; workspace?: string; bot: BotProfile; bots: BotProfile[];
  initialTaskId?: string;
  onClose: () => void; onOpenConversation: (id: string) => void;
}) {
  const [tasks, setTasks] = useState<Task[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Task | "new" | null>(null), [loadError, setLoadError] = useState("");
  const [loaded, setLoaded] = useState(false), [autonomy, setAutonomy] = useState<AutonomyState | null>(null);
  // The panel lists the selected bot's tasks; this shows everyone's, and is remembered like the selected bot is.
  const [allBots, setAllBots] = useState(false);
  useEffect(() => { try { setAllBots(localStorage.getItem(ALL_BOTS_KEY) === "1"); } catch { /* Optional UI preference. */ } }, []);
  const showAllBots = (show: boolean) => { setAllBots(show); try { localStorage.setItem(ALL_BOTS_KEY, show ? "1" : "0"); } catch { /* As above. */ } };
  const elsewhere = tasks.filter(task => task.bot_id !== bot.id).length;
  const revision = useRef(0), opened = useRef(false);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const version = ++revision.current;
    try {
      const response = await fetch("/api/tasks", { signal }); const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load tasks.");
      if (version === revision.current && !signal?.aborted) { setTasks(data.tasks); setAutonomy(data.autonomy ?? null); setLoadError(""); setLoaded(true); }
    } catch (error) { if (!signal?.aborted && version === revision.current) setLoadError(String(error)); }
  }, []);
  useEffect(() => {
    const controller = new AbortController(); void refresh(controller.signal);
    const timer = setInterval(() => void refresh(controller.signal), 3000);
    // react-hooks/exhaustive-deps assumes a ref holds a DOM node and warns that the node will have changed.
    // This one is a revision counter, and bumping whatever it holds *at cleanup time* is the whole point:
    // a reply from the request this effect started must not be applied after the component moved on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => { controller.abort(); clearInterval(timer); revision.current++; };
  }, [refresh]);
  useEffect(() => {
    if (!initialTaskId || opened.current || editing) return;
    const task = tasks.find(item => item.id === initialTaskId && item.bot_id === bot.id);
    if (task) { opened.current = true; setEditing(task); }
  }, [tasks, initialTaskId, bot.id, editing]);
  async function action(body: Record<string, unknown>) {
    setBusy(true); setError(""); ++revision.current;
    try {
      const response = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not save task.");
      ++revision.current; setTasks(data.tasks); setAutonomy(data.autonomy ?? null); setLoaded(true);
      if (["create", "update", "delete"].includes(String(body.action))) setEditing(null);
      return true;
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); return false; }
    finally { setBusy(false); }
  }
  const rows = tasks.filter(task => allBots || task.bot_id === bot.id).sort((a, b) => Number(!!b.waiting) - Number(!!a.waiting));
  const otherWaiting = tasks.filter(task => task.waiting && task.bot_id !== bot.id).length;
  const edit = (value: Task | "new" | null) => { opened.current = true; setError(""); setEditing(value); };
  return <section className="sp-tasks" aria-label="Autonomous tasks">
    <header>
      <h1>Tasks</h1>
      <button type="button" onClick={onClose}>Back to chat</button>
      <button type="button" className="sp-task-new" onClick={() => edit("new")} disabled={busy}>New task</button>
    </header>
    <AutonomyBar state={autonomy} busy={busy} onAction={name => void action({ action: name })} />
    <div className="sp-task-filter">
      <h2>{allBots ? "All agents" : bot.name} · {rows.length}</h2>
      {bots.length > 1 && <label className="sp-bot-check sp-task-scope">
        <input type="checkbox" checked={allBots} onChange={event => showAllBots(event.target.checked)} />
        Show all agents{!allBots && elsewhere > 0 && ` (+${elsewhere})`}</label>}
      {!allBots && otherWaiting > 0 && <button type="button" className="sp-task-urgent" onClick={() => showAllBots(true)}>
        Show {otherWaiting} awaiting approval with other agents</button>}
    </div>
    {!editing && (error || loadError) && <p role="alert" className="sp-modal-warn">{error || loadError}</p>}
    {!loaded && !loadError && <p role="status">Loading tasks…</p>}
    {loaded && !rows.length && <div className="sp-task-empty">
      <h2>No scheduled tasks {allBots ? "yet" : `for ${bot.name}`}</h2>
      <p>Use New task to schedule a single run, a recurring check or a calendar reminder.</p>
    </div>}
    <div className="sp-task-list">
      {!!rows.length && <div className="sp-task-columns" aria-hidden="true">
        <span>Task / Agent</span><span>Status</span><span>Next run</span><span>Last result</span>
      </div>}
      {rows.map(task => <TaskRow key={task.id} task={task} owner={bots.find(item => item.id === task.bot_id)?.name ?? task.bot_id}
        busy={busy} action={action} onOpen={onOpenConversation} onEdit={() => edit(task)} />)}
    </div>
    <details className="sp-task-help"><summary>How schedules run</summary>
      <p>Keep Relay open and your computer awake. Missed times run once when Relay returns.
        Tasks run one at a time with your approval settings and run limits.</p>
      <p>A one-time task pauses after a failed run. Recurring tasks pause after three consecutive failures.</p>
    </details>
    {editing && <TaskEditor key={editing === "new" ? "new" : editing.id} task={editing === "new" ? undefined : editing}
      live={editing === "new" ? undefined : tasks.find(item => item.id === editing.id)} error={error || loadError}
      bot={bot} bots={bots} endpoints={endpoints} choice={choice} workspace={workspace} onAction={action} onCancel={() => edit(null)} />}
  </section>;
}

type RowProps = {
  task: Task; owner: string; busy: boolean; action: (body: Record<string, unknown>) => Promise<boolean>;
  onOpen: (id: string) => void; onEdit: () => void;
};
function TaskRow({ task, owner, busy, action, onOpen, onEdit }: RowProps) {
  const [expanded, setExpanded] = useState(false), [deleting, setDeleting] = useState(false);
  const active = task.history.find(run => run.id === task.active_run);
  const result = task.history.find(run => run.status !== "running");
  const failed = !!(task.last_error || task.trigger_error);
  const send = (name: string) => void action({ action: name, id: task.id });
  const status = taskStatus(task);
  const toggle = () => { setExpanded(!expanded); setDeleting(false); };
  const time = task.enabled && new Date(task.next_run);
  const schedule = task.cron ? task.timezone : task.interval_minutes ? `Every ${task.interval_minutes} min` : "Once";
  const state = task.waiting ? "approval" : failed ? "failed" : task.active_run ? "running" : "idle";
  return <article className="sp-task-card" data-state={state}>
    <div className="sp-task-columns">
      <div><h3><button type="button" onClick={toggle} aria-expanded={expanded}>{task.name}</button></h3><small>{owner}</small></div>
      <div role="status" className="sp-task-status">{status}
        {!!task.commands_hold && <small>Commands on hold</small>}
        {!!task.unattended_commands && <small>Uses approval mode</small>}
      </div>
      <div>{time ? <time dateTime={time.toISOString()}>{time.toLocaleString(undefined,
        { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: task.cron ? task.timezone : undefined })}</time> : "No next run"}
        <small>{schedule}</small></div>
      <div className="sp-task-result">{failed ? task.trigger_error ? "Check failed" : "Run failed" : result?.status.replaceAll("_", " ") || "No runs yet"}
        {result && !task.trigger_error && <small>{new Date(result.started).toLocaleDateString()}</small>}</div>
      <div className="sp-task-actions">
        {active ? <button disabled={busy} type="button" onClick={() => onOpen(active.conversation_id)}>
          {task.waiting ? "Review approval" : active.status === "running" ? "Open running chat" : "Open chat"}</button>
          : task.run_requested ? <button disabled={busy} type="button" onClick={() => send("pause")}>Cancel queued run and pause</button>
          : <button disabled={busy || !!task.active_run} type="button" onClick={() => send("run")}>Run now</button>}
        <button type="button" aria-expanded={expanded} onClick={toggle} aria-label={`${expanded ? "Less" : "More"} · ${task.name}`}>
          {expanded ? "Less" : "More"}</button>
      </div>
    </div>
    {expanded && <div className="sp-task-details">
      <div className="sp-task-actions">
        {task.active_run && <button disabled={busy} type="button" onClick={() => send("stop")}>Stop task</button>}
        {!task.run_requested && <button disabled={busy || !!(task.active_run && !task.enabled)} type="button"
          onClick={() => send(task.enabled ? "pause" : "resume")}>{task.enabled ? "Pause schedule" : "Resume schedule"}</button>}
        <button disabled={busy || !!(task.active_run || task.run_requested)} type="button" onClick={onEdit}>Edit task</button>
        {!task.active_run && <button disabled={busy} className="sp-task-danger" type="button" onClick={() => setDeleting(true)}>Delete task</button>}
      </div>
      {deleting && !task.active_run && <div className="sp-task-actions" role="group" aria-label="Delete schedule">
        Delete this schedule? Its run chats leave Recent chats and stay available in Search.
        <button disabled={busy} type="button" className="sp-task-danger" onClick={() => send("delete")}>Confirm delete</button>
        <button type="button" onClick={() => setDeleting(false)}>Cancel</button>
      </div>}
      <TaskDetails task={task} />
      {task.google_cleanup && <p className="sp-modal-note">Automatic cleanup · {Object.keys(task.google_cleanup.rules).join(", ")}.
        {" "}Review limits in Edit task.</p>}
      <TaskAllowedCommands commands={task.allowed_commands ?? []} hold={task.commands_hold ?? null} busy={busy}
        onForget={command => void action({ action: "command_forget", id: task.id, command_id: command })}
        onRelease={() => send("commands_release")} />
      {!!task.history.length && <details><summary>Recent runs ({task.history.length})</summary><ul>{task.history.map(run => {
        const review = runReviewSummary(run);
        return <li key={run.id}><button type="button" onClick={() => onOpen(run.conversation_id)}>
          {new Date(run.started).toLocaleString()} · {run.status.replaceAll("_", " ")}{review ? ` · ${review.label}` : ""}</button></li>;
      })}</ul></details>}
    </div>}
  </article>;
}

function TaskDetails({ task }: { task: Task }) {
  return <>
    {task.last_error && <p role="status" className="sp-modal-warn">{task.last_error}</p>}
    {task.trigger_error && <p role="status" className="sp-modal-warn">{task.trigger_error}</p>}
    <strong>{task.name}</strong>
    <p>{task.cron ? `${task.cron} · ${task.timezone} · ` : ""}{task.model}
      {!!task.unattended_commands && " · Commands follow your approval mode after external content"}
      {!!task.last_report && " · Receives its last report"}{!!task.same_chat && " · Continues in one chat"}
      {!!task.goal_reached && ` · Agent reported the goal reached on ${new Date(task.goal_reached).toLocaleString()}`}</p>
    {(task.trigger_folder || task.trigger_page || task.trigger_mail) && <p>
      {task.trigger_mail ? `Runs only when new mail matches ${task.trigger_mail}`
        : `Runs only when the ${task.trigger_page ? "page" : "folder"} ${task.trigger_page || task.trigger_folder} changes`}
      {task.trigger_checked ? ` · last checked ${new Date(task.trigger_checked).toLocaleString()}` : ""}</p>}
    <p className="sp-task-workspace">{task.workspace}</p>
    <p className="sp-task-prompt">{task.prompt}</p>
  </>;
}
