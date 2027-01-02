"use client";
import { useEffect, useRef, useState, type FormHTMLAttributes, type ReactNode } from "react";
import { DEFAULT_BOT, type BotJevChecks, type BotProfile } from "@/lib/team/botTypes";
import { TOOL_GROUPS } from "@/lib/tools/toolMetadata";
import { computerToolAllowed } from "@/lib/security/computerAccessPolicy";
import type { EndpointModels } from "@/lib/types";
import BotAvatar from "./BotAvatar";
import { DraftNavigation, DraftRegistry, useDraftRegistry } from "./SettingsDrafts";
import TelegramSettings from "./TelegramSettings";
import BotHistory from "./BotHistory";
import BotIconEditor from "./BotIconEditor";
import ComputerAccessSettings from "./ComputerAccessSettings";
type BotSettingsProps = {
  bot?: BotProfile; bots: BotProfile[]; endpoints: EndpointModels[]; onClose: () => void; onSaved: (bots: BotProfile[], saved: BotProfile) => void;
  memory?: ReactNode;
};

function useBotForm({ bot, memory, onClose, onSaved }: BotSettingsProps) {
  const [draft, setDraft] = useState<BotProfile>(bot ?? { ...DEFAULT_BOT, id: "", name: "", description: "", instructions: "", avatar: "🤖", teammates: ["spark"] });
  const initial = useRef(draft);
  const [leaving, setLeaving] = useState(false);
  const [destination, setDestination] = useState<(() => void) | null>(null);
  const { drafts, register, saveDrafts } = useDraftRegistry();
  const changed = JSON.stringify(draft) !== JSON.stringify(initial.current);
  const dirty = changed || drafts.length > 0;
  const tabs = [
    ["profile", "Profile"], ["instructions", "Instructions"], ...(memory ? [["memory", "Memory"]] : []),
    ["collaboration", "Collaboration"], ["model", "Model"], ["checks", "Answer checks"], ["access", "Tools & access"],
    ...(bot ? [["telegram", "Telegram"], ["history", "Versions"]] : [])
  ];
  const close = (go: () => void = onClose) => {
    if (!dirty) { go(); return; }
    setDestination(() => go);
    setLeaving(true);
  };
  const lastField = useRef<HTMLElement | null>(null);
  const keepEditing = () => {
    setLeaving(false);
    setDestination(null);
    requestAnimationFrame(() => lastField.current?.focus());
  };
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (leaving) keep.current?.focus(); }, [leaving]);
  const [tab, setTab] = useState<string>("profile"), [avatarOpen, setAvatarOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    formRef.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
    return () => { previous?.focus(); };
  }, []);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const set = <K extends keyof BotProfile>(key: K, value: BotProfile[K]) => setDraft(current => ({ ...current, [key]: value }));
  const toolGroups = TOOL_GROUPS.map(group => ({ ...group, tools: group.tools.filter(tool => computerToolAllowed(tool, draft.computerAccess)) })).filter(group => group.tools.length);
  const availableTools = toolGroups.flatMap(group => group.tools);
  const actions: FormHTMLAttributes<HTMLFormElement> = {
    onFocusCapture: event => {
      if (event.target.closest(".sp-bot-settings-body")) lastField.current = event.target as HTMLElement;
    },
    onKeyDown: event => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault(); event.stopPropagation();
        if (leaving) keepEditing(); else close();
      }
      if (event.key === "Tab") {
        const fields = [...(formRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]') ?? [])].filter(element => element.getClientRects().length);
        const first = fields[0], last = fields.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    },
    onInvalidCapture: event => {
      event.preventDefault();
      const input = event.target as HTMLInputElement, panel = input.closest<HTMLElement>('[data-bot-tab]');
      if (panel) setTab(panel.dataset.botTab!);
      setLeaving(false); setDestination(null);
      setError(input.validationMessage);
      requestAnimationFrame(() => input.focus());
    },
    onSubmit: async event => {
      event.preventDefault();
      if (busy) return;
      setBusy(true); setError("");
      try {
        if (!await saveDrafts(() => setTab("memory"))) {
          setError("Check your unsaved notes in Memory.");
          setLeaving(false); setDestination(null);
          return;
        }
        if (!changed && bot) { (destination ?? onClose)(); return; }
        const response = await fetch("/api/bots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(draft) });
        const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not save bot.");
        onSaved(data.bots, data.bot);
        if (destination && destination !== onClose) destination();
      } catch (error) { setError((error as Error).message); } finally { setBusy(false); }

    }
  };
  return {
    actions, formRef, draft, set, tab, setTab, tabs, avatarOpen, setAvatarOpen, toolGroups, availableTools,
    error, busy, changed, dirty, leaving, close, destination, keep, keepEditing, drafts, register
  };
}

function BotAnswerChecks({ checks, onChange }: { checks?: BotJevChecks; onChange: (value: BotJevChecks) => void }) {
  const [config, setConfig] = useState<{ enabled: boolean; defaults: BotJevChecks } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/bots?jev", { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      setConfig(await response.json());
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  const value = checks ?? config?.defaults;
  if (!value) return <p role="status">{failed ? "Could not load Jev preferences. Reopen bot settings to try again." : "Loading answer checks…"}</p>;
  return <fieldset className="sp-bot-jev"><legend>Answer checks</legend>
    <p className="sp-modal-note">{config?.enabled === false
      ? "Jev is off in Settings → Answer checks. Save your choices here and turn on Use Jev there to apply them."
      : "Choose when this agent uses Jev. Leave all three unchecked to skip Jev for this agent."}</p>
    {([
      ["start", "Routing and request checks", "Check which agent should handle the request, whether it needs clarification and how to verify the plan."],
      ["assist", "Suggestions and content checks", "Suggest skills and tools, check outside content and help rank search results."],
      ["review", "Final answer review", "Compare the answer with the recorded evidence and flag unresolved concerns."],
    ] as const).map(([key, label, note]) =>
      <label className="sp-bot-check" key={key}>
        <input type="checkbox" aria-label={label} checked={value[key]} onChange={event => onChange({ ...value, [key]: event.target.checked })} />
        <span>{label}<small>{note}</small></span>
      </label>)}
  </fieldset>;
}

export default function BotSettings(props: BotSettingsProps) {
  const { bot, bots, onClose, onSaved, endpoints, memory } = props;
  const {
    actions, formRef, draft, set, tab, setTab, tabs, avatarOpen, setAvatarOpen, toolGroups, availableTools,
    error, busy, changed, dirty, leaving, close, destination, keep, keepEditing, drafts, register
  } = useBotForm(props);
  return <div className="sp-modal" role="dialog" aria-modal="true" aria-label={bot ? "Bot settings" : "New bot"}>
    <form ref={formRef} className="sp-modal-card sp-bot-settings" aria-busy={busy} {...actions}>
      <header><h2>{bot ? `${bot.name} settings` : "Create a bot"}</h2>
        <button type="button" disabled={busy} aria-label="Close bot settings" onClick={() => close()}>×</button></header>
      <div className="sp-editor-tabs" role="tablist" aria-label="Bot settings sections">
        {tabs.map(([id, label], index) => <button key={id} type="button" role="tab" disabled={busy}
          id={`bot-tab-${id}`} aria-controls={`bot-panel-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
          onClick={() => setTab(id)} onKeyDown={event => {
        const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : null;
        if (next !== null) { event.preventDefault(); setTab(tabs[next][0]); document.getElementById(`bot-tab-${tabs[next][0]}`)?.focus(); }
      }}>{label}</button>)}</div>
      <div className="sp-bot-settings-body" inert={busy}>
      <section role="tabpanel" id="bot-panel-profile" aria-labelledby="bot-tab-profile" data-bot-tab="profile" hidden={tab !== "profile"}>
      <div className="sp-avatar-overview"><BotAvatar bot={draft} /><div><strong>{draft.name || "New bot"}</strong><p>Your bot's identity</p></div><button type="button" aria-expanded={avatarOpen} onClick={() => setAvatarOpen(value => !value)}>Change avatar</button></div>
      <label>Name<input required maxLength={40} value={draft.name} onChange={event => set("name", event.target.value)} /></label>
      <div className="sp-task-fields"><label>Avatar (emoji or initials)<input required maxLength={16} value={draft.avatar} onChange={event => set("avatar", event.target.value)} /></label><label>Color<input type="color" value={draft.color} onChange={event => set("color", event.target.value)} /></label></div>
      <label>Specialty<input required maxLength={240} value={draft.description} onChange={event => set("description", event.target.value)} placeholder="What should teammates ask this bot to do?" /></label>
      {avatarOpen && <BotIconEditor bot={draft} disabled={busy} onChange={image => set("avatarImage", image)} />}
      </section>
      <section role="tabpanel" id="bot-panel-instructions" aria-labelledby="bot-tab-instructions" data-bot-tab="instructions" hidden={tab !== "instructions"}>
      <label>Personality and instructions<textarea aria-label="Personality and instructions" required rows={4} maxLength={4000} value={draft.instructions} onChange={event => set("instructions", event.target.value)} /></label>
      </section>
      {memory && <section role="tabpanel" id="bot-panel-memory" aria-labelledby="bot-tab-memory" data-bot-tab="memory" hidden={tab !== "memory"}>
        <DraftRegistry.Provider value={register}>
          <DraftNavigation.Provider value={close}>{memory}</DraftNavigation.Provider>
        </DraftRegistry.Provider>
      </section>}
      <section role="tabpanel" id="bot-panel-model" aria-labelledby="bot-tab-model" data-bot-tab="model" hidden={tab !== "model"}>
      <p className="sp-modal-note">Choose a connection and model for this bot, or keep the app default. Changes apply to new runs.</p>
      <div className="sp-task-fields">
        {/* Choosing a connection used to fill in that connection's first model, which reads as the app having
            picked one at random. It now clears the field: the next control is where the model is chosen. */}
        <label>Connection<select aria-label="Connection" value={draft.endpoint} onChange={event => { set("endpoint", event.target.value); set("model", ""); }}><option value="">Use app default</option>{draft.endpoint && !endpoints.some(item => item.id === draft.endpoint) && <option value={draft.endpoint}>{draft.endpoint} (unavailable)</option>}{endpoints.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        {/* A list of what the connection actually offers, not a text box with suggestions behind it: a typed name
            that the provider does not have was accepted and only failed at the first request. A model saved
            earlier and since withdrawn stays selectable, and says so, the same way an unavailable connection does. */}
        <label>Model<select aria-label="Model" required={Boolean(draft.endpoint)} disabled={!draft.endpoint} value={draft.model} onChange={event => set("model", event.target.value)}>
          <option value="">{draft.endpoint ? "Choose a model" : "App default"}</option>
          {draft.model && !endpoints.find(item => item.id === draft.endpoint)?.models.includes(draft.model) && <option value={draft.model}>{draft.model} (not listed now)</option>}
          {endpoints.find(item => item.id === draft.endpoint)?.models.map(model => <option key={model} value={model}>{model}</option>)}
        </select></label>
      </div>
      </section>
      <section role="tabpanel" id="bot-panel-checks" aria-labelledby="bot-tab-checks" data-bot-tab="checks" hidden={tab !== "checks"}>
        {tab === "checks" && <BotAnswerChecks checks={draft.jevChecks} onChange={value => set("jevChecks", value)} />}
      </section>
      <section role="tabpanel" id="bot-panel-collaboration" aria-labelledby="bot-tab-collaboration" data-bot-tab="collaboration" hidden={tab !== "collaboration"}>
      <fieldset><legend>Collaboration</legend>{draft.computerAccess ? <p className="sp-modal-note">Troubleshooting runs stay with this bot. Switch bots explicitly for other work.</p> : <><label className="sp-bot-check"><input type="checkbox" checked={draft.handoffs} onChange={event => set("handoffs", event.target.checked)} />Allow this bot to hand the conversation to a teammate</label>
        <p className="sp-modal-note">Choose who this bot can hand off to or ask for a second opinion. Teammates use their own models. Parallel workers return read-only findings; the coordinator compares them and decides the next step.</p>
        {bots.filter(item => item.id !== draft.id).map(item => <label key={item.id} className="sp-bot-check"><input type="checkbox" checked={draft.teammates.includes(item.id)} onChange={event => set("teammates", event.target.checked ? [...draft.teammates, item.id] : draft.teammates.filter(id => id !== item.id))} /><BotAvatar bot={item} />{item.name}<small>{item.description}</small></label>)}</>}
      </fieldset>
      </section>
      <section role="tabpanel" id="bot-panel-access" aria-labelledby="bot-tab-access" data-bot-tab="access" hidden={tab !== "access"}>
      <ComputerAccessSettings value={draft.computerAccess} protectedBot={Boolean(bot?.computerAccess)} disabled={busy} onChange={value => set("computerAccess", value)} />
      <fieldset><legend>Tools</legend>
        <label className="sp-bot-check"><input type="checkbox" checked={draft.tools !== undefined} onChange={event => set("tools", event.target.checked ? availableTools : undefined)} />Limit this bot to selected tool groups</label>
        <p className="sp-modal-note">{draft.tools === undefined ? (draft.computerAccess ? "This bot sees every tool permitted by its computer access settings." : "This bot sees every tool the app offers. A smaller set shortens every request and keeps the bot on its specialty.") : `${draft.tools.filter(tool => availableTools.includes(tool)).length} of ${availableTools.length} available tools. Worker limits, account grants and service settings still apply.`}{draft.computerAccess && " Groups shown here respect the computer access restrictions."}</p>
        {draft.tools !== undefined && toolGroups.map(group => {
          const selected = draft.tools ?? [], whole = group.tools.every(tool => selected.includes(tool)), partial = !whole && group.tools.some(tool => selected.includes(tool));
          return <label key={group.id} className="sp-bot-check"><input type="checkbox" checked={whole} ref={element => { if (element) element.indeterminate = partial; }} onChange={event => set("tools", event.target.checked ? [...new Set([...selected, ...group.tools])] : selected.filter(tool => !group.tools.includes(tool)))} />{group.label} <small>· {group.tools.length}</small></label>;
        })}
      </fieldset>
      <p className="sp-modal-note">Bot and model settings apply to new runs. Your workspace and personal profile are shared; computer access is configured per bot. General approvals are below the message field, and troubleshooting commands always require confirmation. Each bot keeps its own task history and learned notes; an existing schedule keeps its saved model.</p>
      </section>
      {bot && <section role="tabpanel" id="bot-panel-telegram" aria-labelledby="bot-tab-telegram" data-bot-tab="telegram" hidden={tab !== "telegram"}>
        <TelegramSettings key={bot.id} active={tab === "telegram"} agentId={bot.id} name={bot.name} />
      </section>}
      {bot && <section role="tabpanel" id="bot-panel-history" aria-labelledby="bot-tab-history" data-bot-tab="history" hidden={tab !== "history"}>
        {dirty && <p className="sp-modal-note">Save or discard your edits before restoring a version.</p>}
        {tab === "history" && <BotHistory botId={bot.id} disabled={busy || dirty} onRestored={onSaved} />}</section>}
      </div>
      {error && <p role="alert" className="sp-modal-warn">{error}</p>}
      <footer>
        {leaving ? <div className="sp-settings-leave" role="group" aria-label="Unsaved changes">
          <span role="alert">Save changes to {[changed ? "the bot" : "", ...drafts.map(d => d.label)].filter(Boolean).join(", ")}?</span>
          <div className="sp-footer-actions">
            <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
            <button type="button" onClick={destination ?? onClose} disabled={busy}>Discard changes</button>
            <button type="button" ref={keep} disabled={busy} onClick={keepEditing}>Keep editing</button>
          </div>
        </div> : <>
          <button type="button" disabled={busy} onClick={() => close()}>Cancel</button>
          <button type="submit" disabled={busy}>{busy ? "Saving…" : drafts.length ? "Save changes" : "Save bot"}</button>
        </>}
      </footer>
    </form>
  </div>;
}
