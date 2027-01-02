"use client";
import { useEffect, useId, useState } from "react";
import type { ToolApprovalRequest } from "@/lib/types";
import type { BrowserApprovalPreview } from "@/lib/integrations/browserTypes";
import { STAGE_LABELS } from "@/lib/tools/toolMetadata";
import { canAllowForTask, canStopAskingForApproval, commandDownloads } from "@/lib/tools/toolApprovalPolicy";
import BotAvatar from "./BotAvatar";
import type { UserQuestion } from "@/lib/agent/userQuestions";
import UserQuestionCard from "./UserQuestionCard";

function AutoDecision({ confirm, busy }: { confirm: () => void; busy: boolean }) {
  const [confirming, setConfirming] = useState(false);
  return <details onToggle={event => { if (!event.currentTarget.open) setConfirming(false); }}>
    <summary>Change approvals for all agents…</summary>
    <p>Auto lets every agent write files and run commands until you switch back to Ask.
      Risky actions, repairs and some actions after reading outside content still require approval.</p>
    {confirming ? <div role="group" aria-label="Confirm Auto for all agents">
      <strong>Approve this action and switch all agents to Auto?</strong>
      <button type="button" disabled={busy} onClick={() => setConfirming(false)}>Keep asking</button>
      <button type="button" disabled={busy} onClick={confirm}>Approve and enable Auto for all</button>
    </div> : <button type="button" disabled={busy} onClick={() => setConfirming(true)}>Switch to Auto…</button>}
  </details>;
}

export default function ToolApproval({ conversationId, runId, botName, onStop, stopping }: {
  conversationId: string; runId: string; botName: string; onStop: () => void; stopping: boolean;
}) {
  const [question, setQuestion] = useState<UserQuestion>();
  const [request, setRequest] = useState<ToolApprovalRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The commands of a schedule card that the user unticked; they belong to one card and are forgotten with it.
  const [unticked, setUnticked] = useState<{ id: string; commands: string[] }>({ id: "", commands: [] });
  const allowId = useId();
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const params = new URLSearchParams({ conversationId, runId });
        const response = await fetch("/api/tool-approvals?" + params, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Could not check pending approvals.");
        const data: { approvals: ToolApprovalRequest[]; question?: UserQuestion } = await response.json();
        if (!controller.signal.aborted) setQuestion(data.question);
        if (!controller.signal.aborted) setRequest(data.approvals.find(item => item.runId === runId || item.parentRunId === runId) ?? null);
      } catch { /* The next poll recovers; Stop remains available in the composer. */ }
      finally { if (!controller.signal.aborted) timer = setTimeout(poll, 1000); }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [conversationId, runId]);
  const decide = async (approved: boolean, stopAsking = false, forTask = false, allowCommands: string[] = []) => {
    if (!request || busy || stopping) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/tool-approvals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: request.id, runId: request.runId, approved, ...(stopAsking ? { stopAsking: true } : {}), ...(forTask ? { forTask: true } : {}),
          ...(allowCommands.length ? { allowCommands } : {}) }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save this decision.");
      if (stopAsking) window.dispatchEvent(new Event("relay:approvals"));
      setRequest(current => current?.id === request.id ? null : current);
    } catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  };
  if (!request) return question ? <UserQuestionCard key={question.id} prompt={question} botName={botName}
    stopping={stopping} onAnswered={() => setQuestion(current => current?.id === question.id ? undefined : current)} /> : null;
  const handoff = request.tool === "handoff_to_bot" ? request.handoff : undefined;
  const schedule = request.tool === "schedule_task" ? request.schedule : undefined;
  const browser = request.tool === "browser" ? request.browser : undefined;
  const site = browser ? siteName(browser.site) : "";
  // "Stop asking me this" belongs where the question is asked. Not for a handoff, a schedule or a browser request:
  // those are consents to one action, not a standing mode. Not for a risky action either - that pauses in Auto mode
  // as well, so turning the mode off would not stop it and the button would be a lie. Computer repair bots also
  // require individual consent; the server supplies that reason even for an ordinary command.
  const canStopAsking = canStopAskingForApproval(request);
  // A command that waits only because a scheduled run read outside content can be allowed for its task: its later
  // runs then run this exact command without waiting. The server says which card that is (lib/tools/toolApprovalPolicy.ts).
  const canAllow = canAllowForTask(request);
  // What a bot asks to have allowed for the task it schedules. "Create task" allows none of it; the card's second
  // answer allows what is left ticked (lib/tools/toolApprovals.ts offeredCommands).
  const offered = schedule?.commands ?? [], skipped = unticked.id === request.id ? unticked.commands : [];
  const chosen = offered.map(item => item.command).filter(command => !skipped.includes(command));
  const tick = (command: string, on: boolean) => setUnticked({ id: request.id,
    commands: on ? skipped.filter(item => item !== command) : [...skipped, command] });
  const edit = schedule?.edit;
  const action = busy ? "Saving…" : handoff ? `Transfer to ${handoff.to.name}` : edit ? "Update task"
    : schedule ? "Create task" : browser ? "Allow once" : "";
  const approve = () => void decide(true);
  const title = handoff ? "Transfer this task?" : edit ? "Update this task?"
    : schedule ? (schedule.timing === "Once" ? "Schedule this task?" : "Schedule this recurring task?")
    : browser ? "Allow this browser request?" : request.risk || request.requiredReason ? "Approval required even in Auto mode" : "Approval required";
  const subtitle = handoff ? `${handoff.from.name} → ${handoff.to.name}` : schedule ? (schedule.requestedBy.id === schedule.bot.id ? `${schedule.bot.name}'s Tasks` : `${schedule.requestedBy.name} → ${schedule.bot.name}'s Tasks`) : browser ? `${STAGE_LABELS.browser} · external site` : STAGE_LABELS[request.tool] || request.tool;
  const actor = browser?.bot.name || schedule?.requestedBy.name || handoff?.from.name ||
    (request.parentRunId ? request.teammate ? "Teammate" : "Coding worker" : botName);
  const target = site || request.args.path || request.args.file_path || request.args.command;
  return <section key={request.id} className="sp-tool-approval" aria-label="Approval required">
    {/* Announced when it appears: a run waiting for you is not something to find by tabbing (audit 2026-10-21). */}
    <header role="alert"><strong>{title}</strong><span>{actor} · {subtitle}</span>
      {typeof target === "string" && target && <code dir="auto">{target}</code>}
    </header>
    <div className="rs-decision" tabIndex={0} role="region" aria-label="Review this action">
    {request.parentRunId && <p className="sp-modal-note">{request.teammate ? "A teammate working on this task" : "The coding worker"} is requesting this action. Your decision applies to its exact command and files.</p>}
    {handoff ? <><div className="sp-routing-bot"><BotAvatar bot={handoff.to} /><div><strong>{handoff.to.name}</strong><p>{handoff.reason}</p></div></div><p>Confirm to open this task with {handoff.to.name}, including its original request and history. Keeping {handoff.from.name} lets the current agent continue.</p></>
    : schedule ? <><div className="sp-routing-bot"><BotAvatar bot={schedule.bot} /><div><strong>{schedule.name}</strong>
      <p>{schedule.timing} · {edit ? "next run" : "first run"} {new Date(schedule.firstRun).toLocaleString()} · {schedule.model}
        {schedule.sameChat && (edit ? " · keeps its existing chat" : " · in this chat")}</p></div></div>
      {edit ? <>
        <p>Current task · {edit.name} · {edit.timing} · {new Date(edit.nextRun).toLocaleString()}</p>
        <p>Changes · {edit.changes.join(", ")}. History and command permissions stay with this task. {edit.paused && "This task stays paused."}</p>
        {edit.changes.some(change => change !== "name") && <p>Changing instructions or timing resets any Google cleanup exceptions.</p>}
        {edit.unattended && <p>This task can run commands unattended under its existing settings.</p>}
      </> : <p>Confirm to add this task to {schedule.bot.name}&apos;s Tasks. {schedule.sameChat ? "It runs in this chat, with what was said here before it"
        : `Each run opens a fresh chat with ${schedule.bot.name}`}; pause, edit or delete it there. Declining lets the agent continue without a schedule.</p>}
      <details open key={request.id}><summary>Task instructions</summary><div className="sp-approval-arguments"><pre>{schedule.prompt}</pre></div></details>
      {offered.length > 0 && <fieldset className="sp-approval-commands">
        <legend>Commands {schedule.requestedBy.name} asks to run without waiting</legend>
        <p className="sp-modal-note">Once a run of this task has read a web page, search results or an MCP result, its commands wait for
          you. The ones you allow here run without waiting, written exactly so. Create task alone allows none, and you can remove an
          allowed command under More on the task in Tasks.</p>
        {schedule.commandsAfter && <p role="note" className="sp-modal-warn">{schedule.requestedBy.name} asks for them in a chat that has
          read outside content ({schedule.commandsAfter}). Allow only commands you recognise.</p>}
        {offered.map(item => <label className="sp-bot-check" key={item.command}>
          <input type="checkbox" checked={!skipped.includes(item.command)} onChange={event => tick(item.command, event.target.checked)} />
          <span><code>{item.command}</code>{commandNote(item)}</span>
        </label>)}
      </fieldset>}</>
    : browser ? <><p>{browser.bot.name} {browserDone(browser)}. The page now wants to send {browserSends(browser)} to <strong>{site}</strong> (external site).</p>
      <p role="note"><strong>Why this pauses</strong> {browser.reason}</p>
      <small>Page: {browser.page} · Request: {browser.request.method} {browser.request.target}{(browser.request.count ?? 1) > 1 && ` · ${browser.request.count} requests${browser.request.differ ? " with different contents" : ", all the same"}`}</small>
      {browser.text !== undefined && <details open key={request.id}><summary>Text typed</summary><div className="sp-approval-arguments"><pre>{browser.text}</pre></div></details>}
      <p>Nothing has been sent yet. {(browser.request.count ?? 1) > 1 ? "One answer covers all of them: declining cancels them and the agent continues without them." : "Declining cancels this request and the agent continues without it."} The browser has no accounts or saved sign-ins.</p></>
    : <>
    {request.requiredReason && <p role="note"><strong>Why this pauses</strong> {request.requiredReason}</p>}
    {request.risk && <p role="note"><strong>Why this pauses</strong> {request.risk.reason} Matched <code>{request.risk.match}</code>.</p>}<small>Workspace: {request.workspace}</small>
    <details open key={request.id}><summary>Action details</summary><div className="sp-approval-arguments">
      {Object.entries(request.args).map(([key, value]) => <div key={key}><strong>{key.replaceAll("_", " ")}</strong><pre>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</pre></div>)}
    </div></details></>}
    {canStopAsking && <AutoDecision confirm={() => void decide(true, true)} busy={busy || stopping} />}
    {offered.length > 0 && <button type="button" disabled={busy || !chosen.length} onClick={() => void decide(true, false, false, chosen)}>
      {`Create task and allow ${chosen.length} command${chosen.length === 1 ? "" : "s"}`}</button>}
    </div>
    {/* The standing answer is on the card whenever the card has it, with what it does beside it: under the details,
        which scroll, and apart from the footer's one-time answers. It is neither the card's main button nor focused. */}
    {canAllow && <div className="rs-allow-task" role="group" aria-label="Allow this command for future runs of this task">
      <p id={allowId}>{allowNote(request)}</p>
      <button type="button" aria-describedby={allowId} disabled={busy} onClick={() => void decide(true, false, true)}>Approve and allow for this task</button>
    </div>}
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" disabled={busy || stopping} onClick={onStop}>{stopping ? "Stopping…" : "Stop task"}</button>
      <button type="button" disabled={busy || stopping} onClick={() => void decide(false)}>
        {handoff ? `Keep ${handoff.from.name}` : edit ? "Keep unchanged" : schedule ? "Don't schedule" : browser ? "Don't allow" : "Reject and stop"}</button>
      <button type="button" className="sp-approve-once" disabled={busy || stopping} onClick={approve}>{action ? action : "Approve once"}</button></footer>
  </section>;
}

/** What an offered command stays bound to, and that one which downloads brings something else on every run. */
function commandNote(item: { command: string; files: { path: string; sha256: string | null }[] }): string {
  const files = item.files.filter(file => file.sha256 !== null).map(file => file.path);
  return `${files.length ? ` · waits again when ${files.join(", ")} ${files.length > 1 ? "change" : "changes"}` : ""}`
    + `${commandDownloads(item.command) ? " · downloads, so it brings something else on every run" : ""}`;
}

/** What "Approve and allow for this task" does, which files the allowance stays bound to, and what it cannot promise. */
function allowNote(request: ToolApprovalRequest): string {
  const files = request.taskAllow?.files.filter(file => file.sha256 !== null).map(file => file.path) ?? [];
  return `Allowing it for the task lets later runs of ${request.taskAllow?.taskName ?? "this task"} run this exact command without waiting after they`
    + ` read outside content.${files.length ? ` It waits again when ${files.join(", ")} ${files.length > 1 ? "change" : "changes"}.` : ""}`
    + `${commandDownloads(String(request.args.command)) ? " This command downloads, and what it brings can differ on every run." : ""}`
    + " You can remove it under More on the task in Tasks.";
}

/** The site as people read it: the host name, with the scheme only when it is not https. */
function siteName(origin: string): string {
  try { const url = new URL(origin); return url.protocol === "https:" ? url.host : `${url.protocol}//${url.host}`; } catch { return origin; }
}

/** What the agent did: "clicked 'Place order'", "typed into 'Quantity' and pressed Enter", "pressed Enter on 'Search'". */
function browserDone(browser: BrowserApprovalPreview): string {
  const name = `'${browser.element.name || browser.element.role}'`;
  if (browser.action === "click") return `clicked ${name}`;
  if (browser.action === "fill") return `typed into ${name}${browser.key ? ` and pressed ${browser.key}` : ""}`;
  if (browser.action === "select") return `chose an option in ${name}`;
  if (browser.action === "focus") return `moved the focus to ${name}`;
  return `pressed ${browser.key ?? "a key"}${browser.element.name ? ` on ${name}` : ""}`;
}

/** What the page sends: "a form (POST)", "a form (POST) in a frame", "a POST request", "2 POST requests". */
function browserSends(browser: BrowserApprovalPreview): string {
  const method = browser.request.method.toUpperCase(), count = browser.request.count ?? 1;
  if (count > 1) return browser.request.via === "form" || browser.request.via === "frame" ? `${count} forms (${method})${browser.request.via === "frame" ? " in a frame" : ""}` : `${count} ${method} requests`;
  if (browser.request.via === "form") return `a form (${method})`;
  if (browser.request.via === "frame") return `a form (${method}) in a frame`;
  return `a ${method} request`;
}
