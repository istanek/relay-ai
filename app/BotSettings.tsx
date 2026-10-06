"use client";
import { useState, type ReactNode } from "react";
import { DEFAULT_BOT, type BotProfile } from "@/lib/botTypes";
import { TOOL_GROUPS } from "@/lib/toolMetadata";
import type { EndpointModels } from "@/lib/types";
import BotAvatar from "./BotAvatar";
import BotIconEditor from "./BotIconEditor";
export default function BotSettings({ bot, bots, endpoints, memory, onClose, onSaved }: {
  bot?: BotProfile; bots: BotProfile[]; endpoints: EndpointModels[]; onClose: () => void; onSaved: (bots: BotProfile[], saved: BotProfile) => void;
  memory?: ReactNode;
}) {
  const [draft, setDraft] = useState<BotProfile>(bot ?? { ...DEFAULT_BOT, id: "", name: "", description: "", instructions: "", avatar: "🤖", teammates: ["spark"] });
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const set = <K extends keyof BotProfile>(key: K, value: BotProfile[K]) => setDraft(current => ({ ...current, [key]: value }));
  return <div className="sp-modal" role="dialog" aria-modal="true" aria-label={bot ? "Bot settings" : "New bot"}>
    <form className="sp-modal-card sp-bot-settings" onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError("");
      try {
        const response = await fetch("/api/bots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(draft) });
        const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not save bot.");
        onSaved(data.bots, data.bot);
      } catch (error) { setError((error as Error).message); } finally { setBusy(false); }
    }}>
      <header><h2><BotAvatar bot={draft} /> {bot ? `${bot.name} settings` : "Create a bot"}</h2><button type="button" disabled={busy} aria-label="Close bot settings" onClick={onClose}>×</button></header>
      <div className="sp-bot-settings-body">
      <label>Name<input required maxLength={40} value={draft.name} onChange={event => set("name", event.target.value)} /></label>
      <div className="sp-task-fields"><label>Avatar (emoji or initials)<input required maxLength={16} value={draft.avatar} onChange={event => set("avatar", event.target.value)} /></label><label>Color<input type="color" value={draft.color} onChange={event => set("color", event.target.value)} /></label></div>
      <label>Specialty<input required maxLength={240} value={draft.description} onChange={event => set("description", event.target.value)} placeholder="What should teammates ask this bot to do?" /></label>
      <BotIconEditor bot={draft} disabled={busy} onChange={image => set("avatarImage", image)} />
      <label>Personality and instructions<textarea aria-label="Personality and instructions" required rows={4} maxLength={4000} value={draft.instructions} onChange={event => set("instructions", event.target.value)} /></label>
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
      <fieldset><legend>Collaboration</legend><label className="sp-bot-check"><input type="checkbox" checked={draft.handoffs} onChange={event => set("handoffs", event.target.checked)} />Allow this bot to hand the conversation to a teammate</label>
        <p className="sp-modal-note">Choose who this bot can hand off to or ask for a second opinion. Teammates use their own models. Parallel workers return read-only findings; the coordinator compares them and decides the next step.</p>
        {bots.filter(item => item.id !== draft.id).map(item => <label key={item.id} className="sp-bot-check"><input type="checkbox" checked={draft.teammates.includes(item.id)} onChange={event => set("teammates", event.target.checked ? [...draft.teammates, item.id] : draft.teammates.filter(id => id !== item.id))} /><BotAvatar bot={item} />{item.name}<small>{item.description}</small></label>)}
      </fieldset>
      <fieldset><legend>Tools</legend>
        <label className="sp-bot-check"><input type="checkbox" checked={draft.tools !== undefined} onChange={event => set("tools", event.target.checked ? TOOL_GROUPS.flatMap(group => group.tools) : undefined)} />Limit this bot to selected tool groups</label>
        <p className="sp-modal-note">{draft.tools === undefined ? "This bot sees every tool the app offers. A smaller set shortens every request and keeps the bot on its specialty." : `${draft.tools.length} of ${TOOL_GROUPS.reduce((count, group) => count + group.tools.length, 0)} tools. Worker limits, account grants and service settings still apply.`}</p>
        {draft.tools !== undefined && TOOL_GROUPS.map(group => {
          const selected = draft.tools ?? [], whole = group.tools.every(tool => selected.includes(tool)), partial = !whole && group.tools.some(tool => selected.includes(tool));
          return <label key={group.id} className="sp-bot-check" title={group.note}><input type="checkbox" checked={whole} ref={element => { if (element) element.indeterminate = partial; }} onChange={event => set("tools", event.target.checked ? [...new Set([...selected, ...group.tools])] : selected.filter(tool => !group.tools.includes(tool)))} />{group.label} <small>· {group.tools.length}</small></label>;
        })}
      </fieldset>
      {/* The approval mode was named here without being changeable here, next to "changes apply to new runs", which
          together read as "you cannot change it now". It is one setting for every bot, and this says where it lives. */}
      <p className="sp-modal-note">What is on this page applies to new runs; a run already working keeps the bot it started with. The workspace, your personal profile and approvals are shared by every bot — approvals are in Settings &rarr; Agent, or on the approval card itself. Each bot keeps its own task history and learned notes, and an existing schedule keeps its saved model.</p>
      {memory && <details className="sp-bot-memory"><summary>Memory &amp; history for {draft.name}</summary>{memory}</details>}
      </div>
      {error && <p role="alert" className="sp-modal-warn">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={onClose}>Cancel</button><button type="submit" disabled={busy}>{busy ? "Saving…" : "Save bot"}</button></footer>
    </form>
  </div>;
}
