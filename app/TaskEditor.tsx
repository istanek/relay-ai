"use client";
import { useEffect, useRef, useState } from "react";
import type { EndpointModels } from "@/lib/types";
import type { ScheduledTask } from "@/lib/team/taskTypes";
import type { BotProfile } from "@/lib/team/botTypes";
import type { TaskReviewDraft } from "@/lib/team/taskReviewTypes";
import TaskPromptReview from "./TaskPromptReview";
import TaskCondition, { type ConditionKind } from "./TaskCondition";
import TaskLastReport from "./TaskLastReport";
import TaskSameChat from "./TaskSameChat";
import TaskCleanup from "./TaskCleanup";
import type { GoogleCleanup } from "@/lib/integrations/googleWorkspaceTypes";
const localDate = (time = Date.now() + 10 * 60000) => {
  const date = new Date(time);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

type Timing = TaskReviewDraft["schedule"];
type EditorProps = {
  task?: ScheduledTask & { trigger_folder?: string; trigger_page?: string; trigger_mail?: string; google_cleanup?: GoogleCleanup };
  live?: ScheduledTask; error?: string;
  bot: BotProfile; bots: BotProfile[]; endpoints: EndpointModels[];
  choice: { endpoint: string; model: string } | null; workspace?: string;
  onAction: (body: Record<string, unknown>) => Promise<boolean>; onCancel: () => void;
};

function useTaskDialog(onCancel: () => void, busy: boolean) {
  const dialog = useRef<HTMLDialogElement>(null), dirty = useRef(false);
  const [discard, setDiscard] = useState(false);
  const previous = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const opener = document.activeElement as HTMLElement | null;
    node.showModal();
    node.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
    const protect = (event: BeforeUnloadEvent) => {
      if (!dirty.current) return;
      event.preventDefault(); event.returnValue = true;
    };
    window.addEventListener("beforeunload", protect);
    return () => {
      window.removeEventListener("beforeunload", protect);
      node.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (discard) dialog.current?.querySelector<HTMLButtonElement>("[data-keep]")?.focus();
    else if (previous.current) {
      const field = previous.current.isConnected ? previous.current : dialog.current?.querySelector("input");
      field?.focus({ preventScroll: true });
    }
  }, [discard]);
  function cancel() {
    if (busy) return;
    if (!discard) previous.current = document.activeElement as HTMLElement | null;
    if (dirty.current) setDiscard(!discard);
    else onCancel();
  }
  // Escape is answered at the key and never becomes the dialog's cancel. The browser lets a page refuse a cancel only
  // once: the second Escape closed the dialog and left the editor mounted with nothing showing, its draft out of reach.
  // On the window, because focus can be on nothing while the dialog shows (Dictation takes it out of an empty textarea
  // on Escape). A held key counts once, and a dialog shown above this one keeps its own Escape. So does an input method:
  // on macOS the Escape that only cancels a composition arrives as "Escape" with isComposing or keyCode 229.
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      const owner = event.target instanceof Element && event.target.closest("dialog");
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || event.defaultPrevented || (owner && owner !== dialog.current)) return;
      event.preventDefault();
      if (!event.repeat) cancel();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  });
  return { dialog, discard, cancel, mark: () => { dirty.current = true; } };
}

function useCronPreview({ cron, timezone, kind }: Timing) {
  const [result, setResult] = useState<{ cron: string; zone: string; dates?: number[]; error?: string }>();
  useEffect(() => {
    if (kind !== "cron") return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" },
          signal: controller.signal, body: JSON.stringify({ action: "preview", cron, timezone }) });
        const data = await response.json(); if (!response.ok) throw new Error(data.error);
        if (!controller.signal.aborted) setResult({ cron, zone: timezone, dates: data.dates });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ cron, zone: timezone, error: (error as Error).message });
      }
    }, 250);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [cron, timezone, kind]);
  return result?.cron === cron && result.zone === timezone ? result : undefined;
}

function TaskSchedule({ timing, update, preview }: {
  timing: Timing; update: (value: Partial<Timing>) => void; preview: ReturnType<typeof useCronPreview>;
}) {
  const { kind, start, interval, timezone, cron } = timing;
  const first = new Date(start).getTime(), calendar = kind === "cron";
  const dates = calendar ? preview?.dates : !Number.isFinite(first) ? [] : kind === "interval"
    ? interval >= 5 && interval <= 525600 ? [first, first + interval * 60000, first + interval * 120000] : [] : [first];
  const zone = calendar ? timezone.trim() : Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <section>
    <h3>When to run</h3>
    <div className="sp-task-fields">
      <label>Schedule<select aria-label="Schedule" value={kind} onChange={event => update({ kind: event.target.value as Timing["kind"] })}>
        <option value="once">Once</option><option value="interval">Repeat at an interval</option><option value="cron">Cron (calendar schedule)</option>
      </select></label>
      {!calendar && <label>Start time (local)<input type="datetime-local" required value={start}
        onChange={event => update({ start: event.target.value })} /></label>}
      {kind === "interval" && <label>Repeat every (minutes)<input type="number" min={5} max={525600} required value={interval || ""}
        onChange={event => update({ interval: Number(event.target.value) })} /></label>}
      {calendar && <>
        <label>Cron expression<input required maxLength={120} value={cron} onChange={event => update({ cron: event.target.value })}
          placeholder="0 9 * * 1-5" /></label>
        <label>Time zone<input required value={timezone} onChange={event => update({ timezone: event.target.value })}
          placeholder="Europe/Prague" list="task-timezones" /><datalist id="task-timezones">
          {["Europe/Prague", "UTC", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Tokyo"]
            .map(zone => <option key={zone} value={zone} />)}</datalist></label>
      </>}
    </div>
    {calendar && <>
      <p className="sp-modal-note">Minute · hour · day of month · month · day of week. Times adjust for daylight saving.</p>
      <div className="sp-task-actions">
        <button type="button" onClick={() => update({ cron: "0 9 * * 1-5" })}>Weekdays at 09:00</button>
        <button type="button" onClick={() => update({ cron: "0 * * * *" })}>Every hour</button>
        <button type="button" onClick={() => update({ cron: "0 9 * * *" })}>Daily at 09:00</button>
      </div>
      {preview?.error && <p role="alert" className="sp-modal-warn">{preview.error}</p>}
    </>}
    {!!dates?.length && <div className="sp-task-dates" aria-live="polite">
      <strong>Scheduled times · {zone}</strong>
      <ul aria-label="Next scheduled times">{dates.slice(0, 3).map(time => <li key={time}>{new Date(time).toLocaleString(undefined,
        { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone, timeZoneName: "short" })}</li>)}</ul>
    </div>}
    <p className="sp-modal-note">Keep Relay open and your computer awake. Missed times run once when Relay returns.</p>
  </section>;
}

function CommandPermission({ unattended, setUnattended, reassigned }: {
  unattended: boolean; setUnattended: (on: boolean) => void; reassigned: boolean;
}) {
  return <div className="sp-task-unattended">
    <label className="sp-bot-check">
      <input type="checkbox" checked={unattended} onChange={event => setUnattended(event.target.checked)} />
      Run commands without waiting for me, even after reading the web or an MCP server
    </label>
    {unattended ? <p role="note" className="sp-modal-warn">
      External content can include malicious instructions. Enable this only for trusted sources.
      Your usual approval mode applies, so Auto can run commands and installations without you.
      Commands that always require approval and chats containing Gmail, Drive or Calendar content still wait for you.
    </p> : <p className="sp-modal-note">
      After reading web pages, search results or MCP data, each command or installation needs your approval.
      The run stops if you don’t respond within 15 minutes.
      {!reassigned && " Previously allowed task commands can still run."}
    </p>}
  </div>;
}

export default function TaskEditor({ task, live, error, bot, bots, endpoints, choice, workspace, onAction, onCancel }: EditorProps) {
  const [name, setName] = useState(task?.name ?? ""), [prompt, setPrompt] = useState(task?.prompt ?? "");
  const [botId, setBotId] = useState(task?.bot_id ?? bot.id), owner = bots.find(item => item.id === botId) ?? bot;
  const [schedule, setSchedule] = useState<Timing>(() => ({
    start: localDate(task?.next_run), kind: task?.cron ? "cron" : task?.interval_minutes ? "interval" : "once",
    interval: task?.interval_minutes || 60, cron: task?.cron || "0 9 * * 1-5",
    timezone: task?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  }));
  const [model, setModel] = useState(task?.model || bot.model || choice?.model || "");
  const [endpoint, setEndpoint] = useState(task?.endpoint || bot.endpoint || choice?.endpoint || endpoints[0]?.id || "");
  const [busy, setBusy] = useState(false), modal = useTaskDialog(onCancel, busy);
  const [lastReport, setLastReport] = useState(Boolean(task?.last_report));
  const [permissions, setPermissions] = useState<Record<string, boolean>>(() => task ? { [task.bot_id]: !!task.unattended_commands } : {});
  const unattended = permissions[owner.id] === true, reassigned = !!task && owner.id !== task.bot_id;
  const [sameChat, setSameChat] = useState(Boolean(task?.same_chat));
  const [cleanup, setCleanup] = useState(task?.google_cleanup);
  const [condition, setCondition] = useState<ConditionKind>(task?.trigger_mail ? "mail" : task?.trigger_page ? "page" : task?.trigger_folder ? "folder" : "");
  const [watched, setWatched] = useState(task?.trigger_mail || task?.trigger_page || task?.trigger_folder || "");
  const { kind, interval, cron, timezone } = schedule, preview = useCronPreview(schedule);
  const watches = (wanted: ConditionKind) => kind !== "once" && condition === wanted ? watched : "";
  const unchanged = task && live && schedule.start === localDate(task.next_run);
  const next = unchanged ? live.next_run : new Date(schedule.start).getTime();
  const timing = unchanged ? { ...schedule, start: localDate(next) } : schedule;
  const folder = task?.workspace || workspace || "";
  const reviewDraft: TaskReviewDraft = { bot_id: owner.id, name, prompt, endpoint, model, workspace: folder, schedule: timing };
  const blocked = task && (!live || !!live.active_run || !!live.run_requested);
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
    setBotId(next.id); setEndpoint(connection); setCleanup(undefined);
    setModel(next.model || (choice?.endpoint === connection ? choice.model : endpoints.find(item => item.id === connection)?.models[0]) || "");
  };
  async function interrupt() {
    if (!live || busy) return;
    setBusy(true);
    try { await onAction({ id: live.id, action: live.active_run ? "stop" : "pause" }); }
    finally { setBusy(false); }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || blocked || modal.discard || (kind === "cron" && !preview?.dates?.length)) return;
    setBusy(true);
    try { await onAction({ action: task ? "update" : "create", id: task?.id, bot_id: owner.id, name, prompt, model, endpoint,
      next_run: next, interval_minutes: kind === "interval" ? interval : 0, google_cleanup: cleanup ?? null,
      cron: kind === "cron" ? cron : "", timezone, unattended_commands: unattended, trigger_folder: watches("folder"), trigger_page: watches("page"),
      trigger_mail: watches("mail"), last_report: kind !== "once" && lastReport, same_chat: kind !== "once" && sameChat }); }
    finally { setBusy(false); }
  }
  return <dialog ref={modal.dialog} className="sp-task-dialog" aria-labelledby="task-editor-title" closedby="none"
    onCancel={event => { event.preventDefault(); modal.cancel(); }}>
    <form className="sp-task-editor" onSubmit={submit} onChangeCapture={modal.mark}>
      <h2 id="task-editor-title">{task ? `Edit ${task.name}` : "New task"}</h2>
      <fieldset disabled={busy || modal.discard}>
        <section>
          <h3>What to do</h3>
          <div className="sp-task-fields">
            <label>Task name<input required maxLength={100} value={name} onChange={event => setName(event.target.value)}
              placeholder="Morning research brief" /></label>
            {bots.length > 1 && <label>Agent<select aria-label="Agent" value={owner.id} onChange={event => chooseBot(event.target.value)}>
              {bots.map(item => <option key={item.id} value={item.id}>{item.name} · {item.description}</option>)}</select></label>}
          </div>
          {reassigned && <p className="sp-modal-warn" role="status">
            Saving with {owner.name} removes any command approvals for the previous agent.
            {!unattended && " To allow unattended commands for this agent, enable them under Run conditions."}
          </p>}
          <label>Instructions<textarea aria-label="Instructions" required maxLength={20000} rows={4} value={prompt}
            onChange={event => setPrompt(event.target.value)} placeholder="Describe the work, expected result and constraints." /></label>
          <TaskPromptReview key={JSON.stringify(reviewDraft)} draft={reviewDraft} botName={owner.name}
            disabled={busy} onAccept={value => { modal.mark(); setPrompt(value); }} />
        </section>
        <TaskSchedule timing={timing} preview={preview} update={patch => { modal.mark(); setSchedule({ ...schedule, ...patch }); }} />
        <section>
          <h3>Run conditions</h3>
          <TaskConnection endpoints={endpoints} endpoint={endpoint} model={model} setEndpoint={setEndpoint} setModel={setModel} />
          {kind !== "once" && <TaskCondition kind={condition} value={watched} onKind={setCondition} onValue={setWatched} />}
          {kind !== "once" && <TaskSameChat on={sameChat} onChange={setSameChat} />}
          {kind !== "once" && <TaskLastReport on={lastReport} onChange={setLastReport} />}
          <CommandPermission unattended={unattended} reassigned={reassigned}
            setUnattended={on => setPermissions(current => ({ ...current, [owner.id]: on }))} />
        </section>
        <TaskCleanup botId={owner.id} tools={owner.tools} value={cleanup} update={setCleanup} />
      </fieldset>
      <TaskFooter {...{ task, live, error, busy, onCancel, modal, model, folder, unattended, owner, interrupt }}
        disabled={!model || !endpoint || (kind === "cron" && !preview?.dates?.length) || !!blocked} />
    </form>
  </dialog>;
}

function TaskConnection({ endpoints, endpoint, model, setEndpoint, setModel }: {
  endpoints: EndpointModels[]; endpoint: string; model: string; setEndpoint: (id: string) => void; setModel: (name: string) => void;
}) {
  return <div className="sp-task-fields">
    <label>Connection<select aria-label="Connection" required value={endpoint} onChange={event => {
      setEndpoint(event.target.value); setModel(endpoints.find(item => item.id === event.target.value)?.models[0] || "");
    }}>
      {endpoint && !endpoints.some(item => item.id === endpoint) && <option value={endpoint}>{endpoint} (unavailable)</option>}
      {endpoints.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
    </select></label>
    <label>Model<input required list="task-models" value={model} onChange={event => setModel(event.target.value)} />
      <datalist id="task-models">{(endpoints.find(item => item.id === endpoint)?.models || []).map(item => <option key={item} value={item} />)}</datalist>
    </label>
  </div>;
}

function TaskFooter({ task, live, error, busy, onCancel, modal, model, folder, unattended, owner, disabled, interrupt }: {
  task?: ScheduledTask; live?: ScheduledTask; error?: string; busy: boolean; onCancel: () => void; modal: ReturnType<typeof useTaskDialog>;
  model: string; folder: string; unattended: boolean; owner: BotProfile; disabled: boolean; interrupt: () => void;
}) {
  if (modal.discard) return <footer>
    <div className="sp-task-actions" role="group" aria-label="Discard changes">
      <strong role="alert">Discard unsaved changes?</strong>
      <button type="button" data-keep onClick={modal.cancel}>Keep editing</button>
      <button type="button" className="sp-task-danger" onClick={onCancel}>Discard changes</button>
    </div>
  </footer>;
  return <footer>
    <div className="sp-task-summary">
      <div><strong>{owner.name}</strong> · {model || "Choose a model"} · {unattended ? "Uses your approval mode" : "Asks after external content"}</div>
      <div>Workspace · {folder || "Current workspace"}</div>
      {task && live && <div>{live.enabled ? "Saving keeps this schedule enabled." : "Saving leaves this schedule off."}</div>}
    </div>
    {task && !live && <p role="alert">This task is no longer available. Copy your changes before closing.</p>}
    {!!(live?.active_run || live?.run_requested) && <p role="status">This task is active. Your draft will stay here until you can save.</p>}
    {error && <p role="alert" className="sp-modal-warn">{error}</p>}
    <div className="sp-task-actions">
      {!!(live?.active_run || live?.run_requested) && <button type="button" className="sp-task-danger" disabled={busy} onClick={interrupt}>
        {live?.active_run ? "Stop task" : "Cancel queued run and pause"}</button>}
      <button type="button" disabled={busy} onClick={modal.cancel}>Cancel</button>
      <button type="submit" disabled={busy || disabled}>{busy ? "Saving…" : task ? "Save changes" : "Create task"}</button>
    </div>
  </footer>;
}
