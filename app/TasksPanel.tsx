"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRun, EndpointModels } from "@/lib/types";
import type { ScheduledTask } from "@/lib/taskTypes";

type Task = ScheduledTask & { history: AgentRun[]; waiting?: boolean };
const localDate = () => {
  const value = new Date(Date.now() + 10 * 60000);
  return new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
export default function TasksPanel({ endpoints, choice, workspace, onClose, onOpenConversation }: {
  endpoints: EndpointModels[]; choice: { endpoint: string; model: string } | null; workspace?: string;
  onClose: () => void; onOpenConversation: (id: string) => void;
}) {
  const [tasks, setTasks] = useState<Task[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [name, setName] = useState(""), [prompt, setPrompt] = useState(""), [date, setDate] = useState(localDate);
  const [interval, setIntervalMinutes] = useState(0), [model, setModel] = useState(choice?.model || ""), [endpoint, setEndpoint] = useState(choice?.endpoint || endpoints[0]?.id || "");
  const [deleting, setDeleting] = useState<string | null>(null);
  const revision = useRef(0);
  // Discovery can finish after this panel opens. Fill untouched choices once
  // data arrives, without replacing a model the user has already entered.
  useEffect(() => {
    setEndpoint(current => current || choice?.endpoint || endpoints[0]?.id || "");
    setModel(current => current || (choice?.endpoint === endpoint ? choice.model : endpoints.find(item => item.id === endpoint)?.models[0]) || "");
  }, [choice?.endpoint, choice?.model, endpoints, endpoint]);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const version = ++revision.current;
    try {
      const response = await fetch("/api/tasks", { signal }); const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load tasks.");
      if (version === revision.current && !signal?.aborted) { setTasks(data.tasks); setLoadError(""); }
    } catch (error) { if (!signal?.aborted && version === revision.current) setLoadError(String(error)); }
  }, []);
  useEffect(() => {
    const controller = new AbortController(); void refresh(controller.signal);
    const timer = setInterval(() => void refresh(controller.signal), 3000);
    return () => { controller.abort(); clearInterval(timer); revision.current++; };
  }, [refresh]);
  async function action(body: Record<string, unknown>) {
    setBusy(true); setError(""); ++revision.current;
    try {
      const response = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not save task.");
      ++revision.current; setTasks(data.tasks); setDeleting(null);
      if (body.action === "create") { setName(""); setPrompt(""); setDate(localDate()); }
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  return <section className="sp-tasks" aria-label="Autonomous tasks">
    <header><div><h1>Tasks</h1><p>Give the agent work to do later, once or on a schedule.</p></div><button type="button" onClick={onClose}>Back to chat</button></header>
    <p className="sp-modal-note">Keep the app open and your computer awake. Missed times run once when the app returns. Tasks run one at a time, using your existing approval and run limits. Failed or interrupted tasks pause for review.</p>
    {(error || loadError) && <p role="alert" className="sp-modal-warn">{error || loadError}</p>}
    <details className="sp-task-create" open={tasks.length === 0 ? true : undefined}>
      <summary>New task</summary>
      <form onSubmit={event => { event.preventDefault(); void action({ action: "create", name, prompt, model, endpoint, next_run: new Date(date).getTime(), interval_minutes: interval }); }}>
        <label>Task name<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} placeholder="Morning research brief" /></label>
        <label>Instructions<textarea required maxLength={20000} rows={4} value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="What should the agent do? Include the result you want and any constraints." /></label>
        <div className="sp-task-fields">
          <label>Start time (local)<input type="datetime-local" required value={date} onChange={event => setDate(event.target.value)} /></label>
          <label>Repeat<select value={interval} onChange={event => setIntervalMinutes(Number(event.target.value))}><option value={0}>Once</option><option value={15}>Every 15 minutes</option><option value={60}>Every hour</option><option value={1440}>Every 24 hours</option><option value={10080}>Every 7 days</option></select></label>
          <label>Connection<select required value={endpoint} onChange={event => { setEndpoint(event.target.value); setModel(endpoints.find(item => item.id === event.target.value)?.models[0] || ""); }}>{endpoints.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}</select></label>
          <label>Model<input required list="task-models" value={model} onChange={event => setModel(event.target.value)} /><datalist id="task-models">{(endpoints.find(item => item.id === endpoint)?.models || []).map(item => <option key={item} value={item} />)}</datalist></label>
        </div>
        <p className="sp-modal-note">Workspace: {workspace || "Current workspace"}. This folder and model are saved with the task. Scheduled runs and workers use your configured model service and its usual usage charges.</p>
        <button type="submit" disabled={busy || !name.trim() || !prompt.trim() || !model.trim() || !endpoint}>Create task</button>
      </form>
    </details>
    <div className="sp-task-list">{tasks.map(task => {
      const active = task.history.find(run => run.id === task.active_run && run.status === "running");
      const status = active ? task.waiting ? "Waiting for approval" : "Running" : task.run_requested ? "Queued" : task.enabled ? "Scheduled" : task.last_run && !task.interval_minutes && task.history[0]?.status === "completed" ? "Completed" : "Paused";
      return <article key={task.id} className="sp-task-card">
        <header><h2>{task.name}</h2><span role="status">{status}</span></header>
        <p className="sp-task-prompt">{task.prompt}</p>
        <p className="sp-modal-note">{task.interval_minutes ? `Every ${task.interval_minutes} minutes` : "One time"}{Boolean(task.enabled) && ` · Next: ${new Date(task.next_run).toLocaleString()}`} · {task.model}</p>
        <small className="sp-task-workspace">{task.workspace}</small>
        {task.last_error && <p role="status" className="sp-modal-warn">{task.last_error}</p>}
        <div className="sp-task-actions">
          {active ? <><button disabled={busy} type="button" onClick={() => onOpenConversation(active.conversation_id)}>{task.waiting ? "Review approval" : "Open running chat"}</button><button disabled={busy} type="button" onClick={() => void action({ action: "stop", id: task.id })}>Stop task</button></> : <button disabled={busy || Boolean(task.run_requested)} type="button" onClick={() => void action({ action: "run", id: task.id })}>Run now</button>}
          {task.run_requested && !task.enabled ? <button disabled={busy} type="button" onClick={() => void action({ action: "pause", id: task.id })}>Cancel queued run</button> : Boolean(task.enabled || task.interval_minutes || !task.last_run) && <button disabled={busy || Boolean(active && !task.enabled)} type="button" onClick={() => void action({ action: task.enabled ? "pause" : "resume", id: task.id })}>{task.enabled ? "Pause schedule" : "Resume schedule"}</button>}
          {!active && <button disabled={busy} type="button" onClick={() => setDeleting(task.id)}>Delete task</button>}
        </div>
        {deleting === task.id && <p>Delete this schedule? Saved chats remain. <button disabled={busy} type="button" onClick={() => void action({ action: "delete", id: task.id })}>Confirm delete</button> <button type="button" onClick={() => setDeleting(null)}>Cancel</button></p>}
        {!!task.history.length && <details><summary>Recent runs ({task.history.length})</summary><ul>{task.history.map(run => <li key={run.id}><button type="button" onClick={() => onOpenConversation(run.conversation_id)}>{new Date(run.started).toLocaleString()} · {run.status.replaceAll("_", " ")}</button></li>)}</ul></details>}
      </article>;
    })}</div>
  </section>;
}
