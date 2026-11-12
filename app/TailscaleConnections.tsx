"use client";
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { TailscaleStatus } from "@/lib/models/tailscaleTypes";
import { remoteModelServers, remoteModelUrl, remoteConnectionFromForm, type RemoteConnectionDraft, type RemoteConnectionForm, type RemoteModelServer } from "@/lib/client/remoteModelConnection";
import styles from "./tailscale.module.css";

export default function TailscaleConnections({ connectionId, canAdd, onAdd, form, setForm, open, setOpen }: {
  connectionId: string; canAdd: boolean; onAdd: (draft: RemoteConnectionDraft) => void;
  form: RemoteConnectionForm; setForm: Dispatch<SetStateAction<RemoteConnectionForm>>; open: boolean; setOpen: (open: boolean) => void;
}) {
  const { peerId, server, url, name, key } = form;
  const [status, setStatus] = useState<TailscaleStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [testing, setTesting] = useState(false);
  const statusRequest = useRef<AbortController | null>(null);
  const testRequest = useRef<AbortController | null>(null);
  useEffect(() => () => { statusRequest.current?.abort(); testRequest.current?.abort(); }, []);

  const clearTest = () => { testRequest.current?.abort(); testRequest.current = null; setTesting(false); setResult(""); setError(""); };
  const refresh = useCallback(async () => {
    statusRequest.current?.abort();
    const controller = new AbortController(); statusRequest.current = controller; setLoading(true);
    try {
      const response = await fetch("/api/tailscale", { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("Could not read Tailscale status.");
      const data: TailscaleStatus = await response.json();
      if (!controller.signal.aborted) {
        setStatus(data);
        setForm(current => !current.peerId || data.peers.some(peer => peer.id === current.peerId) ? current : { ...current, peerId: "" });
      }
    } catch {
      if (!controller.signal.aborted) {
        setStatus({ state: "unavailable", message: "Could not read Tailscale status. You can still enter a server URL.", peers: [] });
        setForm(current => current.peerId ? { ...current, peerId: "" } : current);
      }
    } finally { if (!controller.signal.aborted) setLoading(false); }
  }, [setForm]);
  useEffect(() => {
    if (open) void refresh();
    return () => { statusRequest.current?.abort(); };
  }, [open, refresh]);
  const toggle = () => {
    setOpen(!open);
    if (open) { statusRequest.current?.abort(); setLoading(false); clearTest(); }
  };
  const choose = (id: string, kind: RemoteModelServer) => {
    clearTest();
    const peer = status?.peers.find(item => item.id === id);
    setForm(current => ({ ...current, peerId: id, server: kind, key: "", ...(peer ? {
      url: remoteModelUrl(peer.dnsName || peer.addresses[0], kind),
      name: `${remoteModelServers[kind].label} - ${peer.name}`.slice(0, 100),
    } : {}) }));
  };
  const draft = () => remoteConnectionFromForm(form);
  const test = async () => {
    clearTest();
    let endpoint: RemoteConnectionDraft;
    try { endpoint = draft(); } catch (err) { setError((err as Error).message); return; }
    const controller = new AbortController(); testRequest.current = controller; setTesting(true);
    try {
      const response = await fetch("/api/agent-settings/test", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...endpoint, id: connectionId, keyConfigured: false, contextTokens: null, reasoning: "auto" }), signal: controller.signal });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok || data.error) setError(typeof data.error === "string" ? data.error : "Could not connect to this model server.");
      else setResult(`Connected - ${data.models.length} models available. Save the connection to use them.`);
    } catch { if (!controller.signal.aborted) setError("Could not complete the connection test. Check the server URL and try again."); }
    finally { if (!controller.signal.aborted) setTesting(false); }
  };
  const add = () => {
    try { onAdd(draft()); clearTest(); setOpen(false); }
    catch (err) { setError((err as Error).message); }
  };
  return <section className={styles.panel} aria-label="Tailscale connection">
    <button type="button" className={styles.heading} aria-expanded={open} aria-controls="tailscale-connection-editor" onClick={toggle}>
      <span><strong>Tailscale</strong><small>Connect to models on another computer</small></span><span aria-hidden="true">{open ? "−" : "+"}</span>
    </button>
    {open && <div className={styles.body} id="tailscale-connection-editor">
      <div className={styles.status}><p role="status">{loading ? "Checking Tailscale…" : status?.message}</p><button type="button" disabled={loading} onClick={() => void refresh()}>Refresh devices</button></div>
      {status?.self && <p className="sp-modal-note">This device: {status.self.name}</p>}
      {status?.state !== "connected" && <p className="sp-modal-note">Install Tailscale on this computer and the model server, then sign in to your network using the Tailscale app. <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">Get Tailscale</a></p>}
      {Boolean(status?.peers.length) && <label className="sp-agent-field"><span>Device</span><select aria-label="Tailscale device" value={peerId} onChange={event => choose(event.target.value, server)}>
        <option value="">Enter a server URL manually</option>{status!.peers.map(peer => <option key={peer.id} value={peer.id}>{peer.name} · {peer.online === true ? "Tailscale online" : peer.online === false ? "Offline" : "Status unknown"}</option>)}
      </select></label>}
      {status?.state === "connected" && !status.peers.length && <p className="sp-modal-note">No other devices are visible. Check that the model server has joined your network, or enter its address below.</p>}
      {status?.peersTruncated && <p className="sp-modal-note">Showing the first 200 devices. Enter the address manually for another device.</p>}
      <label className="sp-agent-field"><span>Model server</span><select aria-label="Remote model server" value={server} onChange={event => choose(peerId, event.target.value as RemoteModelServer)}>{Object.entries(remoteModelServers).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}</select></label>
      <label className="sp-agent-field"><span>Server URL</span><input aria-label="Tailscale server URL" type="url" placeholder="http://spark.your-tailnet.ts.net:11434/v1" value={url} onChange={event => { clearTest(); setForm(current => ({ ...current, url: event.target.value, key: "" })); }} /></label>
      <p className="sp-modal-note">Use the device&apos;s Tailscale IP or MagicDNS name. The port is a suggestion; match the address and port of your running server. Device status does not confirm that the model service is reachable.</p>
      <div className="sp-field-pair">
        <label className="sp-agent-field"><span>Connection name</span><input aria-label="Tailscale connection name" maxLength={100} value={name} onChange={event => { clearTest(); setForm(current => ({ ...current, name: event.target.value })); }} placeholder="Remote model server" /></label>
        <label className="sp-agent-field"><span>API key (if the server requires it)</span><input aria-label="Tailscale API key" type="password" autoComplete="new-password" spellCheck={false} value={key} onChange={event => { clearTest(); setForm(current => ({ ...current, key: event.target.value })); }} /></label>
      </div>
      <div className={styles.actions}><button type="button" disabled={testing || !url.trim()} onClick={() => void test()}>{testing ? "Checking server…" : "Test remote server"}</button><button type="button" disabled={!canAdd || !url.trim() || testing} onClick={add}>Add connection</button></div>
      <p className="sp-modal-note">Save settings also saves the server entered here. Use Add connection to prepare another server before saving. Saved connections appear in the list below.</p>
      {!canAdd && <p className="sp-modal-note">Remove an unused connection before adding another (maximum 16).</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {result && <p className="sp-modal-note" role="status">{result}</p>}
      <details className="sp-help-details"><summary>Server setup and troubleshooting</summary><p>Tailscale must be connected on both devices. The model service must listen on its Tailscale address, or be exposed to your private network with Tailscale Serve; a service bound only to localhost is not reachable directly. Allow the service port in your tailnet rules and the server&apos;s firewall.</p><p>For a private HTTPS proxy, enter its full URL ending in the API base path (usually /v1). Use the server&apos;s API key here, not a Tailscale account key. <a href="https://tailscale.com/docs/features/tailscale-serve" target="_blank" rel="noreferrer">Tailscale Serve guide</a></p></details>
    </div>}
  </section>;
}
