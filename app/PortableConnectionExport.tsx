"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { EndpointModels } from "@/lib/types";

type SavedConnection = { id: string; label: string; baseUrl: string; type: string; model: string; hasKey: boolean };
type ExportJob = { id: string; state: "copying" | "complete" | "failed" | "cancelled"; layout?: "archive" | "files"; completedBytes: number; totalBytes: number; completedFiles?: number; totalFiles?: number; outputPath?: string; error?: string };
type AppExportStatus = { available: boolean; architecture: string; appVersion?: string; reason?: string; job?: ExportJob };
const size = (bytes: number) => `${(Math.max(0, bytes) / 1024 / 1024).toFixed(1)} MB`;

/** The server encrypts the saved key; the renderer receives only the encrypted export. */
export default function PortableConnectionExport({ knownEndpoints = [] }: { knownEndpoints?: EndpointModels[] }) {
  const [open, setOpen] = useState(false);
  const [connections, setConnections] = useState<SavedConnection[]>([]);
  const [endpointId, setEndpointId] = useState("");
  const [model, setModel] = useState("");
  const [modelQuery, setModelQuery] = useState("");
  const [manualModel, setManualModel] = useState(false);
  const [modelRevision, setModelRevision] = useState(0);
  const [catalog, setCatalog] = useState<{ endpointId: string; models: string[]; loading: boolean; error: string }>({ endpointId: "", models: [], loading: false, error: "" });
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<"pick" | "start" | "connection" | "cancel" | null>(null);
  const [appExport, setAppExport] = useState<AppExportStatus | null>(null);
  const [destination, setDestination] = useState<{ token: string; path: string } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const controller = useRef<AbortController | null>(null);
  const operation = useRef<AbortController | null>(null);
  const revision = useRef(0);
  const knownCatalogs = useRef(knownEndpoints);
  useEffect(() => { knownCatalogs.current = knownEndpoints; }, [knownEndpoints]);
  const invalidateRequests = useCallback(() => { operation.current?.abort(); operation.current = null; revision.current++; }, []);
  const job = appExport?.job;
  const copying = job?.state === "copying";
  const fileProgress = job && Number.isSafeInteger(job.completedFiles) && Number.isSafeInteger(job.totalFiles)
    && job.completedFiles! >= 0 && job.totalFiles! > 0 && job.completedFiles! <= job.totalFiles!
    ? { completed: job.completedFiles!, total: job.totalFiles! } : null;
  const progressText = job ? `${fileProgress ? `${fileProgress.completed.toLocaleString()} of ${fileProgress.total.toLocaleString()} files · ` : ""}${size(job.completedBytes)} of ${size(job.totalBytes)}` : "";
  const useFileProgress = Boolean(fileProgress && job?.layout !== "archive");
  useEffect(() => {
    if (!open) return;
    const request = new AbortController(), current = ++revision.current;
    setAppExport(null);
    fetch("/api/portable-app-export", { cache: "no-store", signal: request.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not check app export availability.");
      if (!request.signal.aborted && revision.current === current) setAppExport(data as AppExportStatus);
    }).catch(caught => {
      if (!request.signal.aborted && revision.current === current) setAppExport({ available: false, architecture: "", reason: caught instanceof Error ? caught.message : "Could not check app export availability." });
    });
    return () => { request.abort(); invalidateRequests(); };
  }, [open, invalidateRequests]);
  useEffect(() => {
    if (!open || !copying || busy) return;
    const request = new AbortController(), current = revision.current;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch("/api/portable-app-export", { cache: "no-store", signal: request.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not read export progress.");
        if (request.signal.aborted || revision.current !== current) return;
        setAppExport(data as AppExportStatus);
        if (data.job?.state === "copying") timer = setTimeout(() => void poll(), 750);
      } catch (caught) {
        if (!request.signal.aborted && revision.current === current) { setError(caught instanceof Error ? caught.message : "Could not read export progress."); timer = setTimeout(() => void poll(), 2000); }
      }
    };
    timer = setTimeout(() => void poll(), 500);
    return () => { request.abort(); clearTimeout(timer); };
  }, [open, copying, job?.id, busy]);
  useEffect(() => {
    if (!open) return;
    const request = new AbortController(); controller.current = request;
    setLoading(true); setError("");
    fetch("/api/portable-export", { cache: "no-store", signal: request.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load saved connections.");
      const saved = data.connections as SavedConnection[];
      if (!Array.isArray(saved)) throw new Error("Could not load saved connections.");
      if (request.signal.aborted) return;
      const selected = saved.find(item => /nvidia/i.test(item.label) || /(^|\.)nvidia\.com$/i.test(new URL(item.baseUrl).hostname)) || saved[0];
      setConnections(saved); setEndpointId(selected?.id || ""); setModel(selected?.model || ""); setModelQuery(""); setManualModel(false);
    }).catch(caught => { if (!request.signal.aborted) setError(caught instanceof Error ? caught.message : "Could not load saved connections."); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => { request.abort(); controller.current = null; };
  }, [open]);
  useEffect(() => () => controller.current?.abort(), []);
  const selected = connections.find(item => item.id === endpointId);
  useEffect(() => {
    if (!open || !selected) return;
    const request = new AbortController();
    const id = selected.id;
    const known = knownCatalogs.current.find(item => item.id === id && item.type === selected.type
      && item.baseUrl.replace(/\/+$/, "") === selected.baseUrl && !item.error);
    const previousModels = (previous: typeof catalog) => previous.endpointId === id && previous.models.length
      ? previous.models : known?.models || [];
    setCatalog(previous => ({ endpointId: id, models: previousModels(previous), loading: true, error: "" }));
    fetch(`/api/portable-export?endpointId=${encodeURIComponent(id)}`, { cache: "no-store", signal: request.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load available models. Retry or enter the model ID manually.");
      if (data.endpointId !== id || !Array.isArray(data.models) || !data.models.every((item: unknown) => typeof item === "string")) throw new Error("Could not read available models.");
      if (!request.signal.aborted) setCatalog(previous => ({ endpointId: id,
        models: data.error && !data.models.length ? previousModels(previous) : data.models,
        loading: false, error: typeof data.error === "string" ? data.error : "" }));
    }).catch(caught => {
      if (!request.signal.aborted) setCatalog(previous => ({ endpointId: id, models: previousModels(previous), loading: false,
        error: caught instanceof Error ? caught.message : "Could not load available models. Retry or enter the model ID manually." }));
    });
    return () => request.abort();
  }, [open, selected, modelRevision]);
  const models = catalog.endpointId === endpointId ? catalog.models : [];
  const query = modelQuery.trim().toLowerCase();
  const matchingModels = query ? models.filter(item => item.toLowerCase().includes(query)) : models;
  const modelsLoading = Boolean(selected && (catalog.endpointId !== endpointId || catalog.loading));
  const singleModel = !manualModel && !modelsLoading && models.length === 1 && (!model || model === models[0]);
  const exportModel = singleModel ? models[0] : model;
  const modelError = catalog.endpointId === endpointId ? catalog.error : "";
  const valid = Boolean(selected?.hasKey && exportModel.trim() && (!modelsLoading || manualModel) && password.length >= 10 && password === confirmation && new TextEncoder().encode(password).length <= 1024);
  const appAction = async (action: "pick" | "start" | "cancel") => {
    if (busy || loading || (copying && action !== "cancel")) return;
    if (action === "start" && (!valid || !destination || !appExport?.available)) return;
    if (action === "cancel" && !job) return;
    const request = new AbortController(), current = ++revision.current;
    operation.current = request; setBusy(action); setError(""); setNotice("");
    const body = action === "pick" ? { action } : action === "cancel" ? { action, jobId: job!.id }
      : { action, destinationToken: destination!.token, endpointId, model: exportModel.trim(), password };
    if (action === "start") { setPassword(""); setConfirmation(""); setDestination(null); }
    try {
      const response = await fetch("/api/portable-app-export", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: request.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not export Fixer.");
      if (request.signal.aborted || revision.current !== current) return;
      if (action === "pick") {
        if (!data.cancelled) {
          if (typeof data.token !== "string" || typeof data.path !== "string") throw new Error("Could not read the selected folder.");
          setDestination({ token: data.token, path: data.path });
        }
      } else setAppExport(data as AppExportStatus);
    } catch (caught) {
      if (!request.signal.aborted && revision.current === current) {
        // The native job may have started even when its POST response was lost.
        // Recover its progress before offering another export with a new token.
        let recovered = false;
        if (action === "start") {
          try {
            const response = await fetch("/api/portable-app-export", { cache: "no-store", signal: request.signal });
            const data = await response.json() as AppExportStatus;
            if (response.ok && !request.signal.aborted && revision.current === current) {
              setAppExport(data);
              recovered = Boolean(data.job && data.job.id !== job?.id && ["copying", "complete"].includes(data.job.state));
            }
          } catch { /* The original failure stays visible if status is unavailable too. */ }
        }
        if (!request.signal.aborted && revision.current === current && !recovered) setError(caught instanceof Error ? caught.message : "Could not export Fixer.");
      }
    } finally {
      if (operation.current === request) operation.current = null;
      if (!request.signal.aborted && revision.current === current) setBusy(null);
    }
  };
  const download = async () => {
    if (busy || copying || loading || (modelsLoading && !manualModel)) return;
    setError(""); setNotice("");
    if (!selected || !exportModel.trim()) { setError("Choose a saved connection and enter the model ID."); return; }
    if (password.length < 10 || password !== confirmation) { setError("Use a password of at least 10 characters and enter it identically twice."); return; }
    if (new TextEncoder().encode(password).length > 1024) { setError("Use a shorter export password (maximum 1,024 UTF-8 bytes)."); return; }
    const request = new AbortController(), current = revision.current; operation.current = request;
    setBusy("connection");
    try {
      const response = await fetch("/api/portable-export", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpointId, model: exportModel.trim(), password }), signal: request.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not export this connection.");
      if (request.signal.aborted || revision.current !== current) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" }));
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = "spark-portable-connection.json";
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice("Encrypted connection downloaded. In Portable Fixer, open Settings and import this file with the same password.");
    } catch (caught) { if (!request.signal.aborted && revision.current === current) setError(caught instanceof Error ? caught.message : "Could not export this connection."); }
    finally { if (operation.current === request) operation.current = null; if (!request.signal.aborted && revision.current === current) { setBusy(null); setPassword(""); setConfirmation(""); } }
  };
  return <details className="sp-advanced" open={open} onToggle={event => { const expanded = event.currentTarget.open; setOpen(expanded); if (!expanded) { setPassword(""); setConfirmation(""); setBusy(null); } }}>
    <summary>Portable Fixer</summary>
    <p className="sp-modal-note">Export Fixer to a folder or USB drive with a saved connection and its encrypted API key. Save connection changes above first.</p>
    <p className="sp-modal-note">Chats and computer permissions stay on this computer. The export password unlocks Fixer on each launch.</p>
    {appExport === null ? <p className="sp-modal-note" role="status">Checking app export availability.</p>
      : appExport.available ? <p className="sp-modal-note">Windows {appExport.architecture.toLowerCase() === "arm64" ? "ARM64" : appExport.architecture}{appExport.appVersion ? ` · ${appExport.appVersion}` : ""}</p>
        : <p className="sp-modal-note" role="status">{appExport.reason || "App export is available from the packaged Relay AI app."} You can still export the connection below.</p>}
    {loading ? <p role="status">Loading saved connections.</p> : <fieldset disabled={Boolean(busy || copying)} className="sp-agent-fields" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <label className="sp-agent-field"><span>Saved connection</span><select aria-label="Saved connection" value={endpointId} onChange={event => {
        const next = connections.find(item => item.id === event.target.value); setEndpointId(next?.id || ""); setModel(next?.model || ""); setModelQuery(""); setManualModel(false); setNotice("");
      }}><option value="">Choose connection</option>{connections.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      {selected && <p className="sp-modal-note">{selected.baseUrl} · {selected.hasKey ? "Saved API key will be included, encrypted." : "No API key is available for this connection."}</p>}
      {manualModel ? <label className="sp-agent-field"><span>Portable model ID</span><input value={model} maxLength={300} autoComplete="off" onChange={event => { setModel(event.target.value); setNotice(""); }} /></label>
        : singleModel ? <label className="sp-agent-field"><span>Portable model</span><input aria-label="Portable model" value={exportModel} readOnly /></label>
        : <><label className="sp-agent-field"><span>Search models</span><input type="search" aria-label="Search models" value={modelQuery} disabled={!selected} maxLength={300} autoComplete="off" placeholder="Filter by model name" onChange={event => setModelQuery(event.target.value)} /></label>
        {query ? <div className="sp-agent-field"><span>Portable model</span>
          <div className="sp-portable-model-results" role="group" aria-label="Matching models">
            {matchingModels.map(item => <button className="sp-portable-model-result" key={item} type="button" aria-pressed={model === item} onClick={() => { setModel(item); setModelQuery(""); setNotice(""); }}>{item}</button>)}
            {!matchingModels.length && <p role="status">{modelsLoading ? "Loading available models…" : models.length ? "No models match your search." : "The model list is unavailable. Refresh it or enter a model ID manually."}</p>}
          </div>
          {model && <small>Selected: {model}</small>}
        </div> : <label className="sp-agent-field"><span>Portable model</span><select aria-label="Portable model" value={model} disabled={!selected || modelsLoading || (!models.length && !model)} onChange={event => { setModel(event.target.value); setNotice(""); }}>
          <option value="">{modelsLoading ? "Loading available models…" : !models.length ? "Model list unavailable" : "Choose a model"}</option>
          {!query && model && !models.includes(model) && <option value={model}>{model}{modelsLoading ? " (saved)" : " (not listed)"}</option>}
          {matchingModels.map(item => <option key={item} value={item}>{item}</option>)}
        </select></label>}
        {!modelsLoading && models.length > 0 && query && <p className="sp-modal-note" role="status">{matchingModels.length ? `${matchingModels.length} of ${models.length} models match.` : "No models match your search."}{model && !matchingModels.includes(model) ? " Your selected model is kept." : ""}</p>}
        </>}
      {modelsLoading && <p className="sp-modal-note" role="status">Loading available models…</p>}
      {!modelsLoading && selected && (modelError || !models.length) && <p className="sp-modal-note" role="status">{modelError || "This connection did not list any models."}{models.length > 0 ? " Showing the previously loaded models for this connection; availability has not been rechecked." : ""} You can refresh the list or enter a model ID manually.</p>}
      <div><button type="button" disabled={!selected || modelsLoading} onClick={() => setModelRevision(value => value + 1)}>Refresh models</button>{" "}
        <button type="button" disabled={!selected} onClick={() => { if (singleModel) setModel(exportModel); setManualModel(value => !value); }}>{manualModel ? "Choose from available models" : "Enter model ID manually"}</button></div>
      <label className="sp-agent-field"><span>Export password</span><input type="password" value={password} minLength={10} maxLength={1024} autoComplete="new-password" onChange={event => setPassword(event.target.value)} /></label>
      <label className="sp-agent-field"><span>Confirm export password</span><input type="password" value={confirmation} minLength={10} maxLength={1024} autoComplete="new-password" onChange={event => setConfirmation(event.target.value)} /></label>
      <p className="sp-modal-note">At least 10 characters. Keep the password separately from the export.</p>
      {appExport?.available && <div>
        <label className="sp-agent-field"><span>Export folder</span><input value={destination?.path || ""} placeholder="Choose a folder or USB drive" readOnly /></label>
        <button type="button" onClick={() => void appAction("pick")}>{busy === "pick" ? "Choosing folder…" : "Choose folder…"}</button>
      </div>}
      <div style={{ display: "flex", gap: ".75rem", flexWrap: "wrap" }}>
        <button type="button" style={{ background: "var(--sp-ink)", color: "var(--sp-surface)" }} disabled={!valid || !appExport?.available || !destination} onClick={() => void appAction("start")}>{busy === "start" ? "Preparing Fixer…" : "Export Fixer app"}</button>
        <button type="button" disabled={!valid} onClick={() => void download()}>{busy === "connection" ? "Encrypting connection…" : "Export connection only"}</button>
      </div>
    </fieldset>}
    {copying && <div>
      <p className="sp-modal-note" role="status">Copying Fixer · {progressText}</p>
      <progress aria-label="Fixer export progress" aria-valuetext={progressText} max={useFileProgress ? fileProgress!.total : Math.max(1, job.totalBytes)} value={useFileProgress ? fileProgress!.completed : Math.max(0, job.completedBytes)} style={{ width: "100%" }} />
      <button type="button" disabled={busy === "cancel"} onClick={() => void appAction("cancel")}>{busy === "cancel" ? "Cancelling…" : "Cancel export"}</button>
    </div>}
    {job?.state === "complete" && <p className="sp-modal-note" role="status">Fixer exported to <code style={{ overflowWrap: "anywhere" }}>{job.outputPath}</code>. Open Start Fixer.cmd in that folder to start.</p>}
    {job?.state === "cancelled" && <p className="sp-modal-note" role="status">Export cancelled.</p>}
    {(job?.state === "failed" || (job?.state === "cancelled" && job.error)) && <p className="sp-preference-error" role="alert">{job.error || "Could not export Fixer. Choose a folder and try again."}{job.outputPath && <> <code style={{ overflowWrap: "anywhere" }}>{job.outputPath}</code></>}</p>}
    {error && <p className="sp-preference-error" role="alert">{error}</p>}
    {notice && <p className="sp-modal-note" role="status">{notice}</p>}
  </details>;
}
