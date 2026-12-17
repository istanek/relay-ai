"use client";
import { useEffect, useState } from "react";
import type { EndpointModels } from "@/lib/types";
import type { ScheduledTask } from "@/lib/team/taskTypes";
import type { BotProfile } from "@/lib/team/botTypes";
import type { TaskReviewDraft } from "@/lib/team/taskReviewTypes";
import TaskPromptReview from "./TaskPromptReview";
import TaskCondition, { type ConditionKind } from "./TaskCondition";
import TaskLastReport from "./TaskLastReport";
import TaskSameChat from "./TaskSameChat";
const localDate = (time = Date.now() + 10 * 60000) => {
  const date = new Date(time);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
/**
 * bot: the bot selected in the app, which a new task belongs to unless another is chosen here. bots: the roster the
 * Bot field offers. Until 2026-12-10 a task could only be made for the selected bot, and the panel did not say so: it
 * read as if only one bot could have tasks.
 */
export default function TaskEditor({ task, bot, bots, endpoints, choice, workspace, onSave, onCancel }: {
  task?: ScheduledTask & { trigger_folder?: string; trigger_page?: string; trigger_mail?: string };
  bot: BotProfile; bots: BotProfile[]; endpoints: EndpointModels[];
  choice: { endpoint: string; model: string } | null;
  workspace?: string;
  onSave: (body: Record<string, unknown>) => Promise<boolean>; onCancel: () => void;
}) {
  const [name, setName] = useState(task?.name ?? ""), [prompt, setPrompt] = useState(task?.prompt ?? "");
  const [botId, setBotId] = useState(task?.bot_id ?? bot.id), owner = bots.find(item => item.id === botId) ?? bot;
  const [date, setDate] = useState(() => localDate(task?.next_run));
  const [kind, setKind] = useState(task?.cron ? "cron" : task?.interval_minutes ? "interval" : "once");
  const [interval, setIntervalMinutes] = useState(task?.interval_minutes || 60);
  const [cron, setCron] = useState(task?.cron || "0 9 * * 1-5");
  const [timezone, setTimezone] = useState(task?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [model, setModel] = useState(task?.model || bot.model || choice?.model || ""), [endpoint, setEndpoint] = useState(task?.endpoint || bot.endpoint || choice?.endpoint || endpoints[0]?.id || "");
  const [busy, setBusy] = useState(false), [preview, setPreview] = useState<number[]>([]), [previewError, setPreviewError] = useState("");
  const [unattended, setUnattended] = useState(Boolean(task?.unattended_commands)), [lastReport, setLastReport] = useState(Boolean(task?.last_report));
  const [sameChat, setSameChat] = useState(Boolean(task?.same_chat));
  const [condition, setCondition] = useState<ConditionKind>(task?.trigger_mail ? "mail" : task?.trigger_page ? "page" : task?.trigger_folder ? "folder" : "");
  const [watched, setWatched] = useState(task?.trigger_mail || task?.trigger_page || task?.trigger_folder || "");
  const watches = (wanted: ConditionKind) => kind !== "once" && condition === wanted ? watched : "";
  const reviewDraft: TaskReviewDraft = { bot_id: owner.id, name, prompt, endpoint, model, workspace: task?.workspace || workspace || "",
    schedule: { kind: kind as TaskReviewDraft["schedule"]["kind"], start: date, interval, cron, timezone } };
  useEffect(() => {
    setEndpoint(current => current || owner.endpoint || choice?.endpoint || endpoints[0]?.id || "");
    setModel(current => current || owner.model
      || (choice?.endpoint === endpoint ? choice.model : endpoints.find(item => item.id === endpoint)?.models[0]) || "");
  }, [owner.endpoint, owner.model, choice, endpoints, endpoint]);
  // Another bot brings its own connection and model, as a task made with that bot selected would have them.
  const chooseBot = (id: string) => {
    const next = bots.find(item => item.id === id);
    if (!next) return;
    const connection = next.endpoint || choice?.endpoint || endpoints[0]?.id || "";
    setBotId(next.id); setEndpoint(connection);
    setModel(next.model || (choice?.endpoint === connection ? choice.model : endpoints.find(item => item.id === connection)?.models[0]) || "");
  };
  useEffect(() => {
    setPreview([]); setPreviewError("");
    if (kind !== "cron") return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal, body: JSON.stringify({ action: "preview", cron, timezone }) });
        const data = await response.json(); if (!response.ok) throw new Error(data.error);
        if (!controller.signal.aborted) setPreview(data.dates);
      } catch (error) { if (!controller.signal.aborted) setPreviewError((error as Error).message); }
    }, 250);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [cron, timezone, kind]);
  return <form className="sp-task-editor" onSubmit={async event => {
    event.preventDefault(); setBusy(true);
    try { await onSave({ action: task ? "update" : "create", id: task?.id, bot_id: owner.id, name, prompt, model, endpoint,
      next_run: task && date === localDate(task.next_run) ? task.next_run : new Date(date).getTime(), interval_minutes: kind === "interval" ? interval : 0,
      cron: kind === "cron" ? cron : "", timezone, unattended_commands: unattended, trigger_folder: watches("folder"), trigger_page: watches("page"),
      trigger_mail: watches("mail"), last_report: kind !== "once" && lastReport, same_chat: kind !== "once" && sameChat }); }
    finally { setBusy(false); }
  }}>
    <h2>{task ? `Edit ${task.name}` : "New task"}</h2>
    {bots.length > 1 && <label>Bot<select aria-label="Bot" value={owner.id} onChange={event => chooseBot(event.target.value)}>
      {bots.map(item => <option key={item.id} value={item.id}>{item.name} · {item.description}</option>)}</select></label>}
    <label>Task name<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} placeholder="Morning research brief" /></label>
    <label>Instructions<textarea aria-label="Instructions" required maxLength={20000} rows={4} value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="What should the bot do? Include the result you want and any constraints." /></label>
    <TaskPromptReview key={JSON.stringify(reviewDraft)} draft={reviewDraft} botName={owner.name} disabled={busy} onAccept={setPrompt} />
    <div className="sp-task-fields"><label>Schedule<select aria-label="Schedule" value={kind} onChange={event => setKind(event.target.value)}><option value="once">Once</option><option value="interval">Repeat at an interval</option><option value="cron">Cron (calendar schedule)</option></select></label>
      {kind !== "cron" && <label>Start time (local)<input type="datetime-local" required value={date} onChange={event => setDate(event.target.value)} /></label>}
      {kind === "interval" && <label>Repeat every (minutes)<input type="number" min={5} max={525600} required value={interval} onChange={event => setIntervalMinutes(Number(event.target.value))} /></label>}
      {kind === "cron" && <><label>Cron expression<input required maxLength={120} value={cron} onChange={event => setCron(event.target.value)} placeholder="0 9 * * 1-5" /></label><label>Time zone<input required value={timezone} onChange={event => setTimezone(event.target.value)} placeholder="Europe/Prague" list="task-timezones" /><datalist id="task-timezones">{["Europe/Prague", "UTC", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Tokyo"].map(zone => <option key={zone} value={zone} />)}</datalist></label></>}
    </div>
    {kind === "cron" && <div className="sp-cron-preview"><p className="sp-modal-note">Minute · hour · day of month · month · day of week. Times follow the selected time zone and daylight saving time.</p><div className="sp-task-actions"><button type="button" onClick={() => setCron("0 9 * * 1-5")}>Weekdays at 09:00</button><button type="button" onClick={() => setCron("0 * * * *")}>Every hour</button><button type="button" onClick={() => setCron("0 9 * * *")}>Daily at 09:00</button></div>
      {previewError && <p role="alert" className="sp-modal-warn">{previewError}</p>}
      {!!preview.length && <p aria-label="Next scheduled times">Next: {preview.map(time => new Date(time).toLocaleString(undefined, { timeZone: timezone, timeZoneName: "short" })).join(" · ")}</p>}
    </div>}
    <div className="sp-task-fields"><label>Connection<select aria-label="Connection" required value={endpoint} onChange={event => { setEndpoint(event.target.value); setModel(endpoints.find(item => item.id === event.target.value)?.models[0] || ""); }}>{endpoint && !endpoints.some(item => item.id === endpoint) && <option value={endpoint}>{endpoint} (unavailable)</option>}{endpoints.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}</select></label><label>Model<input required list="task-models" value={model} onChange={event => setModel(event.target.value)} /><datalist id="task-models">{(endpoints.find(item => item.id === endpoint)?.models || []).map(item => <option key={item} value={item} />)}</datalist></label></div>
    {kind !== "once" && <TaskCondition kind={condition} value={watched} onKind={setCondition} onValue={setWatched} />}
    {kind !== "once" && <TaskSameChat on={sameChat} onChange={setSameChat} />}
    {kind !== "once" && <TaskLastReport on={lastReport} onChange={setLastReport} />}
    <div className="sp-task-unattended">
      <label className="sp-bot-check">
        <input type="checkbox" checked={unattended} onChange={event => setUnattended(event.target.checked)} />
        Run commands without waiting for me, even after reading the web or an MCP server
      </label>
      <p className="sp-modal-note">
        Off: once a run of this task has read a web page, search results or an MCP result, each command or installation
        waits 15 minutes for your approval and then the run stops. On: they follow your approval mode, as in a chat you
        start yourself, so in Auto they run.
      </p>
      {unattended && <p role="note" className="sp-modal-warn">
        What the task reads can contain instructions written by someone else, and nobody is watching a scheduled run. Turn
        this on only for a task whose sources you trust. Commands that always ask, and a chat that holds Gmail, Drive or
        Calendar content, still wait for you.
      </p>}
    </div>
    <p className="sp-modal-note">Workspace: {task?.workspace || workspace || "Current workspace"}. This folder and model are saved with the task. {task && "Saving keeps its paused or scheduled state."}</p>
    <div className="sp-task-actions"><button type="submit" disabled={busy || !model || !endpoint || (kind === "cron" && !preview.length)}>{busy ? "Saving…" : task ? "Save changes" : "Create task"}</button><button type="button" disabled={busy} onClick={onCancel}>Cancel</button></div>
  </form>;
}
