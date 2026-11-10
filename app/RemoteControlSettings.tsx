"use client";
import { useEffect, useState, type RefObject } from "react";
import type { RemoteControlConfig, RemoteProfile } from "@/lib/remoteControlSettings";
import "./remoteControl.css";

type Config = Omit<RemoteControlConfig, "tokenHash"> & { tokenConfigured: boolean };
type Data = { config: Config; runtime: { listening: boolean; port: number | null; error: string }; bots: { id: string; name: string }[]; connections: { id: string; label: string; model: string }[] };
export default function RemoteControlSettings({ onDirtyChange, saveRef }: { onDirtyChange: (dirty: boolean) => void; saveRef: RefObject<(() => Promise<boolean>) | null> }) {
  const [data, setData] = useState<Data | null>(null), [draft, setDraft] = useState<Config | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [token, setToken] = useState("");
  const dirty = Boolean(data && draft && JSON.stringify(data.config) !== JSON.stringify(draft));
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/remote-control", { signal: controller.signal }).then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error); setData(d); setDraft(d.config); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, []);
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false); }, [dirty, onDirtyChange]);
  async function action(body: Record<string, unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/remote-control", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error);
      setData(result); setDraft(result.config); if (result.token) setToken(result.token); return true;
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save remote settings."); return false; }
    finally { setBusy(false); }
  }
  useEffect(() => { saveRef.current = () => action({ action: "save", config: draft }); return () => { saveRef.current = null; }; });
  if (!data || !draft) return <p role={error ? "alert" : "status"}>{error || "Loading remote control…"}</p>;
  const profile = (id: string, patch: Partial<RemoteProfile>) => setDraft({ ...draft, profiles: draft.profiles.map(p => p.id === id ? { ...p, ...patch } : p) });
  const select = (value: string, change: (value: string) => void, label: string) => <label className="sp-agent-field"><span>{label}</span><select value={value} onChange={e => change(e.target.value)}><option value="">Choose a connection</option>{data.connections.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>;
  return <div className="sp-agent-fields sp-remote-control">
    <p className="sp-modal-note">Let an external assistant submit tasks, select approved models, read results and stop its tasks. Your Relay host must stay running. Set up the Grok connector after saving these permissions.</p>
    <p role="status">{data.runtime.listening ? `Listening on this computer, port ${data.runtime.port}` : "Remote listener is off"}</p>
    {data.runtime.error && <p role="alert" className="sp-modal-warn">{data.runtime.error}</p>}
    {error && <p role="alert" className="sp-modal-warn">{error}</p>}
    <fieldset disabled={busy} className="sp-agent-fields">
      <label><input type="checkbox" checked={draft.enabled} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} /> Enable remote control</label>
      <label className="sp-agent-field"><span>Local port</span><input type="number" min={1024} max={65535} value={draft.port} onChange={e => setDraft({ ...draft, port: Number(e.target.value) })} /></label>
      <label className="sp-agent-field"><span>Public HTTPS MCP address (optional)</span><input type="url" placeholder="https://relay.example.com/mcp" value={draft.publicUrl} onChange={e => setDraft({ ...draft, publicUrl: e.target.value })} /></label>
      <p className="sp-modal-note">The listener binds only to this computer. A separately configured authenticated HTTPS tunnel or reverse proxy is needed to reach it from Grok Bot. Saving an address does not create that connection.</p>
      <div><button type="button" disabled={dirty} onClick={() => void action({ action: "rotate_token", revision: data.config.revision })}>{draft.tokenConfigured ? "Replace access token" : "Create access token"}</button><p className="sp-modal-note">Save pending edits first. Replacing the token immediately disconnects the old credential from new requests.</p></div>
      {token && <div><label className="sp-agent-field"><span>New token — shown only here</span><input type="password" readOnly autoComplete="off" value={token} /></label><button type="button" onClick={() => void navigator.clipboard.writeText(token).catch(() => setError("Could not copy the token."))}>Copy token</button><button type="button" onClick={() => setToken("")}>Hide token</button><p className="sp-modal-note">Save it in the connector's private credential file. Do not paste it into an agent chat.</p></div>}
      <h3>Allowed model profiles</h3>
      {draft.profiles.map(p => <fieldset key={p.id} className="sp-agent-fields"><legend>{p.name || "Model profile"}</legend>
        <label className="sp-agent-field"><span>Profile name</span><input value={p.name} onChange={e => profile(p.id, { name: e.target.value })} /></label>
        {select(p.endpoint, endpoint => profile(p.id, { endpoint }), "Default connection")}
        <label className="sp-agent-field"><span>Default model ID</span><input value={p.model} onChange={e => profile(p.id, { model: e.target.value })} /></label>
        <label><input type="checkbox" checked={p.localOnly} onChange={e => profile(p.id, { localOnly: e.target.checked })} /> Local models only</label>
        <details><summary>Models for individual agents</summary>{data.bots.map(bot => {
          const choice = p.bots[bot.id];
          return <div key={bot.id}><label><input type="checkbox" checked={Boolean(choice)} onChange={e => { const choices = { ...p.bots }; if (e.target.checked) choices[bot.id] = { endpoint: p.endpoint, model: p.model }; else delete choices[bot.id]; profile(p.id, { bots: choices }); }} /> {bot.name}: use another model</label>
            {choice && <>{select(choice.endpoint, endpoint => profile(p.id, { bots: { ...p.bots, [bot.id]: { ...choice, endpoint } } }), `${bot.name} connection`)}<label className="sp-agent-field"><span>{bot.name} model ID</span><input value={choice.model} onChange={e => profile(p.id, { bots: { ...p.bots, [bot.id]: { ...choice, model: e.target.value } } })} /></label></>}
          </div>;
        })}</details>
        <button type="button" onClick={() => setDraft({ ...draft, profiles: draft.profiles.filter(v => v.id !== p.id), projects: draft.projects.map(v => ({ ...v, profiles: v.profiles.filter(id => id !== p.id) })) })}>Remove profile</button>
      </fieldset>)}
      <button type="button" disabled={draft.profiles.length >= 12} onClick={() => setDraft({ ...draft, profiles: [...draft.profiles, { id: `profile-${Date.now()}`, name: "Local team", localOnly: true, endpoint: data.connections[0]?.id || "", model: data.connections[0]?.model || "", bots: {} }] })}>Add model profile</button>
      <p className="sp-modal-note">Local-only profiles accept loopback and private-IP model servers. Load the chosen model on its server first. Other profiles can explicitly assign cloud models. There is no automatic cloud fallback. Jev helpers are disabled for remote tasks.</p>
      <h3>Allowed projects</h3>
      {draft.projects.map(project => {
        const update = (patch: Partial<typeof project>) => setDraft({ ...draft, projects: draft.projects.map(p => p.id === project.id ? { ...p, ...patch } : p) });
        return <fieldset key={project.id} className="sp-agent-fields"><legend>{project.name || "Project"}</legend>
          <label className="sp-agent-field"><span>Project name</span><input value={project.name} onChange={e => update({ name: e.target.value })} /></label>
          <label className="sp-agent-field"><span>Existing project folder</span><input value={project.workspace} onChange={e => update({ workspace: e.target.value })} /></label>
          <label className="sp-agent-field"><span>Task owner</span><select value={project.botId} onChange={e => update({ botId: e.target.value })}>{data.bots.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</select></label>
          <div role="group" aria-label={`${project.name} allowed profiles`}>{draft.profiles.map(p => <label key={p.id}><input type="checkbox" checked={project.profiles.includes(p.id)} onChange={e => update({ profiles: e.target.checked ? [...project.profiles, p.id] : project.profiles.filter(id => id !== p.id) })} /> {p.name}</label>)}</div>
          <button type="button" onClick={() => setDraft({ ...draft, projects: draft.projects.filter(p => p.id !== project.id) })}>Remove project</button>
        </fieldset>;
      })}
      <button type="button" disabled={draft.projects.length >= 12} onClick={() => setDraft({ ...draft, projects: [...draft.projects, { id: `project-${Date.now()}`, name: "Project", workspace: "", botId: data.bots[0]?.id || "spark", profiles: draft.profiles.map(p => p.id) }] })}>Add project</button>
      <p className="sp-modal-note">Tasks use the project's folder and existing bot/tool permissions. Model profiles stay pinned to each task, including Continue. Tool approvals are reviewed in Relay on the host; this connector cannot approve them.</p>
      <div><button type="button" className="is-primary" disabled={!dirty} onClick={() => void action({ action: "save", config: draft })}>{busy ? "Saving…" : "Save remote settings"}</button><button type="button" onClick={() => void action({ action: "disable", revision: data.config.revision })}>Disable remote control</button><button type="button" disabled={busy} onClick={() => { setDraft(data.config); setError(""); }}>Discard edits</button><button type="button" disabled={busy} onClick={() => {
        setBusy(true); fetch("/api/remote-control").then(async response => { const result = await response.json(); if (!response.ok) throw new Error(result.error); setData(result); setDraft(result.config); setError(""); })
          .catch(e => setError(e instanceof Error ? e.message : "Could not reload remote settings.")).finally(() => setBusy(false));
      }}>Reload saved settings (discard edits)</button></div>
    </fieldset>
  </div>;
}
