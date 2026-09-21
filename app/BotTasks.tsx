"use client";
import { useEffect, useState } from "react";
import { taskStatus, type Task } from "./TasksPanel";
export default function BotTasks({ botId, onOpen }: { botId: string; onOpen: (id?: string) => void }) {
  const [tasks, setTasks] = useState<Task[]>([]), [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController(); let busy = false;
    const refresh = async () => {
      if (busy) return; busy = true;
      try { const response = await fetch("/api/tasks", { signal: controller.signal }); if (!response.ok) throw new Error(); const data = await response.json(); if (!controller.signal.aborted) { setTasks(data.tasks); setError(false); } }
      catch { if (!controller.signal.aborted) setError(true); } finally { busy = false; }
    };
    void refresh(); const timer = setInterval(() => void refresh(), 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, []);
  return <div className="sp-bot-tasks" aria-label="Bot schedules"><strong>Schedules</strong>{tasks.filter(task => task.bot_id === botId).map(task => <button key={task.id} type="button" onClick={() => onOpen(task.id)} title={`${task.cron || (task.interval_minutes ? `Every ${task.interval_minutes} minutes` : "One time")} · ${task.timezone} · Click to edit`}><span className={`sp-task-dot ${taskStatus(task) === "Running" ? "running" : task.enabled ? "enabled" : ""}`} />{task.name}<small>{taskStatus(task)}</small></button>)}<button type="button" onClick={() => onOpen()}>+ Task</button>{error && <small role="status">Schedules unavailable</small>}</div>;
}
