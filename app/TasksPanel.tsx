"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRun, EndpointModels } from "@/lib/types";
import type { ScheduledTask } from "@/lib/team/taskTypes";
import type { BotProfile } from "@/lib/team/botTypes";
import type { AutonomyState } from "@/lib/team/autonomy";
import { runReviewSummary } from "@/lib/review/reviewPresentation";
import AutonomyBar from "./AutonomyBar";
import BotAvatar from "./BotAvatar";
import TaskEditor from "./TaskEditor";
import TaskAllowedCommands, { type AllowedCommand } from "./TaskAllowedCommands";
/** trigger_folder, trigger_page, trigger_mail: the folder, the web page or the Gmail search the task watches ('' for
 * none). trigger_checked: when it was last looked at. trigger_error: why the last look at a page, or the last question
 * to Gmail, failed (the tasks route). */
export type Task = ScheduledTask & { history: AgentRun[]; waiting?: boolean; trigger_folder?: string; trigger_page?: string; trigger_checked?: number;
  trigger_error?: string; trigger_mail?: string;
  /** The commands the user allowed the task to run without waiting after outside content, and why they are on hold. */
  allowed_commands?: AllowedCommand[]; commands_hold?: { path: string; at: number } | null };
export function taskStatus(task: Task) {
  // An occurrence that ended and may go on by itself keeps the task until its model's server is ready (lib/team/scheduledTasks.ts).
  const ended = task.active_run ? task.history.some(run => run.id === task.active_run && run.status !== "running") : false;
  return task.active_run ? task.waiting ? "Waiting for approval" : ended ? "Waiting to continue" : "Running" : task.run_requested ? "Queued" : task.enabled ? "Scheduled" : task.last_run && !task.cron && !task.interval_minutes && task.history[0]?.status === "completed" ? "Completed" : "Paused";
}
const ALL_BOTS_KEY = "spark-chat.tasks.allBots";
export default function TasksPanel({ endpoints, choice, workspace, bot, bots, initialTaskId, onClose, onOpenConversation }: {
  endpoints: EndpointModels[]; choice: { endpoint: string; model: string } | null; workspace?: string; bot: BotProfile; bots: BotProfile[];
  initialTaskId?: string;
  onClose: () => void; onOpenConversation: (id: string) => void;
}) {
  const [tasks, setTasks] = useState<Task[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Task | "new" | null>(null), [loadError, setLoadError] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null), [autonomy, setAutonomy] = useState<AutonomyState | null>(null);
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
      if (version === revision.current && !signal?.aborted) { setTasks(data.tasks); setAutonomy(data.autonomy ?? null); setLoadError(""); }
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
    if (!initialTaskId || opened.current) return;
    const task = tasks.find(item => item.id === initialTaskId && item.bot_id === bot.id);
    if (task) { opened.current = true; setEditing(task); }
  }, [tasks, initialTaskId, bot.id]);
  async function action(body: Record<string, unknown>) {
    setBusy(true); setError(""); ++revision.current;
    try {
      const response = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not save task.");
      ++revision.current; setTasks(data.tasks); setAutonomy(data.autonomy ?? null); setDeleting(null);
      if (["create", "update", "delete"].includes(String(body.action))) setEditing(null);
      return true;
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); return false; }
    finally { setBusy(false); }
  }
  return <section className="sp-tasks" aria-label="Autonomous tasks">
    <header><div><h1><BotAvatar bot={bot} /> {bot.name} · Tasks</h1><p>One-time work, recurring tasks and cron jobs.</p></div><button type="button" onClick={onClose}>Back to chat</button></header>
    <p className="sp-modal-note">Keep the app open and your computer awake. Missed times run once when the app returns. Tasks run one at a time, using your existing approval and run limits. A one-time task pauses after a failed run; a recurring one after three failures in a row, so you can review it.</p>
    <AutonomyBar state={autonomy} busy={busy} onAction={name => void action({ action: name })} />
    {(error || loadError) && <p role="alert" className="sp-modal-warn">{error || loadError}</p>}
    {editing ? typeof editing === "object" && (tasks.find(item => item.id === editing.id)?.active_run || tasks.find(item => item.id === editing.id)?.run_requested) ? <p className="sp-modal-note">Stop or cancel this task below before editing. <button type="button" onClick={() => setEditing(null)}>Close editor</button></p> : <TaskEditor key={editing === "new" ? "new" : editing.id} task={editing === "new" ? undefined : editing} bot={bot} bots={bots} endpoints={endpoints} choice={choice} workspace={workspace} onSave={action} onCancel={() => setEditing(null)} /> : <button type="button" className="sp-task-new" onClick={() => { setError(""); setEditing("new"); }}>New task</button>}
    {bots.length > 1 && <label className="sp-bot-check sp-task-scope">
      <input type="checkbox" checked={allBots} onChange={event => showAllBots(event.target.checked)} />
      Show the tasks of all bots{!allBots && elsewhere > 0 && <small>{elsewhere} more with other bots</small>}</label>}
    <div className="sp-task-list">{tasks.filter(task => allBots || task.bot_id === bot.id).map(task => {
      const active = task.history.find(run => run.id === task.active_run && run.status === "running");
      const owner = allBots ? bots.find(item => item.id === task.bot_id)?.name ?? task.bot_id : "";
      return <article key={task.id} className="sp-task-card">
        <header><h2>{task.name}</h2><span role="status">{owner && `${owner} · `}{taskStatus(task)}</span></header>
        <p className="sp-task-prompt">{task.prompt}</p>
        <p className="sp-modal-note">{task.cron ? `${task.cron} · ${task.timezone}` : task.interval_minutes ? `Every ${task.interval_minutes} minutes` : "One time"}{Boolean(task.enabled) && ` · Next: ${new Date(task.next_run).toLocaleString(undefined, task.cron ? { timeZone: task.timezone, timeZoneName: "short" } : undefined)}`} · {task.model}{Boolean(task.unattended_commands) && " · Runs commands without waiting"}{Boolean(task.last_report) && " · Told its last report"}
          {Boolean(task.same_chat) && " · Continues in one chat"}
          {Boolean(task.goal_reached) && ` · Its bot reported the goal reached on ${new Date(task.goal_reached).toLocaleString()}`}</p>
        {(task.trigger_folder || task.trigger_page) && <p className="sp-modal-note">
          Runs only when the {task.trigger_page ? `page ${task.trigger_page}` : `folder ${task.trigger_folder}`} changed
          {task.trigger_checked ? ` · last checked ${new Date(task.trigger_checked).toLocaleString()}` : ""}
          {task.trigger_error ? ` · the page could not be read: ${task.trigger_error}` : ""}</p>}
        {task.trigger_mail && <p className="sp-modal-note">
          Runs only when new mail matches {task.trigger_mail}
          {task.trigger_checked ? ` · last checked ${new Date(task.trigger_checked).toLocaleString()}` : ""}
          {task.trigger_error ? ` · Gmail could not be asked: ${task.trigger_error}` : ""}</p>}
        <small className="sp-task-workspace">{task.workspace}</small>{task.last_error && <p role="status" className="sp-modal-warn">{task.last_error}</p>}
        <div className="sp-task-actions">
          {active ? <><button disabled={busy} type="button" onClick={() => onOpenConversation(active.conversation_id)}>{task.waiting ? "Review approval" : "Open running chat"}</button><button disabled={busy} type="button" onClick={() => void action({ action: "stop", id: task.id })}>Stop task</button></> : <button disabled={busy || Boolean(task.run_requested)} type="button" onClick={() => void action({ action: "run", id: task.id })}>Run now</button>}
          {Boolean(task.run_requested) && <button disabled={busy} type="button" onClick={() => void action({ action: "pause", id: task.id })}>Cancel queued run and pause</button>}
          <button disabled={busy || Boolean(active && !task.enabled)} type="button" onClick={() => void action({ action: task.enabled ? "pause" : "resume", id: task.id })}>{task.enabled ? "Pause schedule" : "Resume schedule"}</button>
          <button disabled={busy || Boolean(active || task.run_requested)} type="button" onClick={() => { setError(""); setEditing(task); }}>Edit task</button>
          {!active && <button disabled={busy} type="button" onClick={() => setDeleting(task.id)}>Delete task</button>}
        </div>
        {deleting === task.id && <p>Delete this schedule? Saved chats remain. <button disabled={busy} type="button" onClick={() => void action({ action: "delete", id: task.id })}>Confirm delete</button> <button type="button" onClick={() => setDeleting(null)}>Cancel</button></p>}
        <TaskAllowedCommands commands={task.allowed_commands ?? []} hold={task.commands_hold ?? null} busy={busy}
          onForget={command => void action({ action: "command_forget", id: task.id, command_id: command })}
          onRelease={() => void action({ action: "commands_release", id: task.id })} />
        {!!task.history.length && <details><summary>Recent runs ({task.history.length})</summary><ul>{task.history.map(run => { const review = runReviewSummary(run); return <li key={run.id}><button type="button" onClick={() => onOpenConversation(run.conversation_id)}>{new Date(run.started).toLocaleString()} · {run.status.replaceAll("_", " ")}{review ? ` · ${review.label}` : ""}</button></li>; })}</ul></details>}
      </article>;
    })}</div>
  </section>;
}
