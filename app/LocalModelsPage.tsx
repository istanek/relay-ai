"use client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { OfflineModel } from "@/lib/models/offlineModels";
import { requestedWindow, type LocalWindowFacts } from "@/lib/models/localWindow";
import ModelLibrary, { type LibrarySummary } from "./ModelLibrary";
import RunningModelCard from "./RunningModelCard";
import InstalledModels from "./InstalledModels";
import type { WindowSaved } from "./ServerContextWindow";
import type { ModelSpeed } from "@/lib/agent/diagnostics";
import VllmLocalModels from "./VllmLocalModels";

export type LocalView = "installed" | "get" | "advanced";
/** Where focus goes when a view opens: its tab (arrow keys), or the view itself when the control that opened it is hidden with the old view. */
export type ViewFocus = "tab" | "panel";
/** The local server status as Home polls it (app/api/local-models). */
export type LocalServerView = {
  runtime?: "llama" | "vllm";
  running: boolean; occupied?: boolean; ours: boolean; pid: number | null; port: number; model: string | null; baseUrl: string;
  loading: string | null; error: string | null; restoring?: boolean; supportsImages?: boolean; contextTokens?: number; slots?: number; launchedContext?: number;
};
/** The running model's measured speed at the Reasoning level its next run starts at, or across its runs while none ran at
 * it (app/api/local-models/speed, lib/agent/diagnostics.ts modelSpeed); null before its first measured run. */
export type LocalSpeed = ModelSpeed;
const VIEWS: [LocalView, string][] = [["installed", "Installed"], ["get", "Get models"], ["advanced", "Advanced"]];

/**
 * Settings > Local models: three views under one sticky row instead of one long column. Installed
 * (the default once something is installed) answers what runs now and switches models; Get models
 * downloads; Advanced holds the rare settings. Every view stays mounted, so switching is instant.
 */
export type LocalModelsPageProps = Parameters<typeof LlamaLocalModelsPage>[0];
export default function LocalModelsPage(props: LocalModelsPageProps) {
  if (!props.server) return <p role="status">Checking the local model runtime…</p>;
  return props.server.runtime === "vllm" ? <VllmLocalModels {...props} /> : <LlamaLocalModelsPage {...props} />;
}
function LlamaLocalModelsPage({ view, onView, models, scanned, server, busy, failure, scanError, refreshing, running, botName, selected, onLoad, onStop, onRefresh, onDelete, onWindowSaved, active = true }: {
  /** null until the user picks a view: Installed when anything is installed or running, else Get models. */
  view: LocalView | null; onView: (view: LocalView) => void;
  /** Whether Local models is the section shown. Settings keeps it mounted behind the others, and it reads the window facts again each time it is shown. */
  active?: boolean;
  models: OfflineModel[]; scanned: boolean; server: LocalServerView | null; busy: string | null; failure: string | null; scanError: string | null; refreshing: boolean;
  /** A chat runs: the server refuses loads, stops and window changes until it finishes. */
  running: boolean; botName: string; selected: boolean;
  onLoad: (model: OfflineModel) => void; onStop: () => void; onRefresh: () => void; onDelete: (model: OfflineModel) => void;
  onWindowSaved: (saved: WindowSaved) => void;
}) {
  const [facts, setFacts] = useState<LocalWindowFacts | null>(null), [factsError, setFactsError] = useState(""), [factsRevision, setFactsRevision] = useState(0);
  const [connected, setConnected] = useState<boolean | null>(null);
  const [measured, setMeasured] = useState<{ model: string; speed: LocalSpeed | null } | null>(null);
  const [summary, setSummary] = useState<LibrarySummary>({ active: false, progress: null, external: 0 }), [help, setHelp] = useState(false);
  // Shown again, the running model's card starts over, as it did while the page was mounted anew on every return: its
  // "Saved · used the next time a model loads" belongs to the visit that saved, and would stand where a later read's
  // note belongs (the connection was removed meanwhile).
  const [visit, setVisit] = useState({ count: 0, active });
  if (visit.active !== active) setVisit({ count: visit.count + (active ? 1 : 0), active });
  const [autoRestore, setAutoRestore] = useState<boolean | null>(null), [startupSaving, setStartupSaving] = useState(false), [startupError, setStartupError] = useState("");
  const startupRequest = useRef<AbortController | null>(null);
  // A decision model answers Jev and cannot chat: it has a section of its own below the chat models.
  const chat = models.filter(model => !model.decision), decision = models.filter(model => model.decision);
  // Read when the section is shown, and again each time it is shown until a read has succeeded. Only this switch
  // changes the preference, so what was read is not read again; a read that failed left the switch disabled, with its
  // message, until Settings was closed, where main read again on the next return.
  const startupUnread = autoRestore === null;
  useEffect(() => {
    if (!active || !startupUnread) return;
    const controller = new AbortController(); setStartupError("");
    fetch("/api/local-models?preferences=1", { cache: "no-store", signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok || typeof data.autoRestore !== "boolean") throw new Error(data.error || "Could not read the startup preference.");
      if (!controller.signal.aborted) setAutoRestore(data.autoRestore);
    }).catch(error => { if (!controller.signal.aborted) setStartupError((error as Error).message); });
    return () => controller.abort();
  }, [active, startupUnread]);
  // A save of the switch ends with the page, not with a look at another section.
  useEffect(() => () => startupRequest.current?.abort(), []);
  const saveStartup = async (enabled: boolean) => {
    if (startupRequest.current) return;
    const controller = new AbortController(); startupRequest.current = controller;
    setStartupSaving(true); setStartupError("");
    try {
      const response = await fetch("/api/local-models", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "startup", autoRestore: enabled }), signal: controller.signal });
      const data = await response.json();
      if (!response.ok || typeof data.autoRestore !== "boolean") throw new Error(data.error || "Could not save the startup preference.");
      if (!controller.signal.aborted) setAutoRestore(data.autoRestore);
    } catch (error) { if (!controller.signal.aborted) setStartupError((error as Error).message); }
    finally { if (startupRequest.current === controller) startupRequest.current = null; if (!controller.signal.aborted) setStartupSaving(false); }
  };
  /** Presses of the Get models tab while that view is shown (app/ModelLibrary.tsx). */
  const [getPressed, setGetPressed] = useState(0);
  const tabs = useRef<Partial<Record<LocalView, HTMLButtonElement | null>>>({});
  const current: LocalView = view ?? (!scanned || models.length || server?.ours || server?.loading ? "installed" : "get");
  const changing = Boolean(busy || server?.loading);
  const blocked = running ? "Available when the running chat finishes." : "";
  // While nothing runs on the port, a load takes no model away from a chat, and the chat may be waiting for one.
  const loadable = Boolean(server && !server.ours && !server.occupied && !server.running);
  // The card then has only the window to wait for, and says "choose Load" above it.
  const cardBlocked = blocked && loadable ? "The server context window can be changed when the running chat finishes." : blocked;
  // What the window rows depend on: read again when the server starts, stops or changes its window, and each time the
  // section is shown again, because the Local · llama.cpp card under Connections changes the window and the connection
  // can be removed there. Hidden, the page does not read; the read fills only these facts, never a field being typed.
  const serverKey = JSON.stringify([server?.ours, server?.running, server?.model, server?.loading, server?.launchedContext, server?.contextTokens]);
  const factsRead = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!active) return;
    const controller = factsRead.current = new AbortController();
    fetch("/api/local-models/window", { cache: "no-store", signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok || !data.window) throw new Error(data.error || "Could not read the server context window.");
      setFacts(data.window); setFactsError(""); setConnected(typeof data.connection === "boolean" ? data.connection : null);
    }).catch(caught => { if (!controller.signal.aborted) setFactsError((caught as Error).message); });
    return () => controller.abort();
  }, [serverKey, factsRevision, active]);
  // Measured from the model's runs, which go on while Settings is open: read when a model starts serving and again
  // each time the section is shown, where main mounted the page anew. Hidden, the page does not read. The speed is
  // kept with the model it was measured for: the serving model's line stays while it is read again, and another
  // model's is not shown.
  const servingModel = server?.ours && server.running && !server.loading ? server.model : null;
  useEffect(() => {
    if (!active || !servingModel) return;
    const controller = new AbortController();
    fetch(`/api/local-models/speed?${new URLSearchParams({ model: servingModel })}`, { cache: "no-store", signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (data && !controller.signal.aborted) setMeasured({ model: servingModel, speed: data.speed ?? null }); }).catch(() => {});
    return () => controller.abort();
  }, [servingModel, active]);
  const speed = measured && measured.model === servingModel ? measured.speed : undefined;
  const windowSaved = (saved: WindowSaved) => {
    // A read still under way was asked before this save: its answer is older than what the save returns.
    factsRead.current?.abort();
    // A save that could not read the facts back still saved: read them again rather than show the old window.
    if (saved.window) setFacts(saved.window); else setFactsRevision(value => value + 1);
    setConnected(true); onWindowSaved(saved);
  };
  const root = useRef<HTMLDivElement>(null);
  const show = (next: LocalView, focus?: ViewFocus) => {
    if (next !== current) {
      // Another view starts at its top, under the row of views, not at the scroll offset of the last one.
      const body = root.current?.closest(".sp-settings-body");
      if (body && body.scrollTop > 0) body.scrollTop = 0;
    }
    onView(next);
    if (focus === "tab") tabs.current[next]?.focus();
    // The control that opened another view is hidden with its own: focus moves into the view it opened, not to the page.
    else if (focus === "panel") requestAnimationFrame(() => document.getElementById(`sp-lm-panel-${next}`)?.focus({ preventScroll: true }));
  };
  const press = (id: LocalView) => {
    if (id === "get" && current === id) setGetPressed(count => count + 1);
    show(id);
  };
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? VIEWS.length - 1 : null;
    if (next === null) return;
    event.preventDefault(); show(VIEWS[(next + VIEWS.length) % VIEWS.length][0], "tab");
  };
  const openFound = () => { show("get"); requestAnimationFrame(() => document.getElementById("sp-lm-found-title")?.focus()); };
  return <div className="sp-lm" ref={root}>
    <div className="sp-lm-nav">
      <div className="sp-lm-tabs" role="tablist" aria-label="Local models views">{VIEWS.map(([id, label], index) =>
        <button type="button" role="tab" key={id} id={`sp-lm-tab-${id}`} ref={node => { tabs.current[id] = node; }} aria-selected={current === id} aria-controls={`sp-lm-panel-${id}`}
          tabIndex={current === id ? 0 : -1} onClick={() => press(id)} onKeyDown={event => onKey(event, index)}>
          {label}{id === "installed" && scanned && <> <span className="sp-lm-count">{models.length}</span></>}
          {id === "get" && summary.active && <> <span className="sp-lm-tab-progress"><i aria-hidden="true" />{summary.progress === null ? "…" : `${Math.round(summary.progress * 100)}%`}</span></>}
        </button>)}</div>
      <button type="button" className="sp-lm-quiet" aria-expanded={help} aria-controls="sp-lm-help" onClick={() => setHelp(value => !value)}><span aria-hidden="true">? </span>How it works</button>
    </div>
    <div className="sp-lm-help" id="sp-lm-help" role="note" aria-label="How local models work" hidden={!help}><ul>
      <li>One model runs at a time. Load starts it and selects it for {botName}; another Load switches to that model.</li>
      <li>Loading starts llama-server on port {server?.port ?? "8080"}. The Local · llama.cpp connection talks to it.</li>
      <li>When startup loading is enabled, the last loaded model starts again with the app. Stop clears that remembered model. Otherwise, use Load when you need it.</li>
      <li>The server context window is how much text the model reads at once. A change applies at the next Load or Reload.</li>
      <li>GGUF models run in this app. Safetensors need a separate server, such as vLLM.</li>
    </ul></div>
    {current !== "get" && <label className="sp-check-field"><input type="checkbox" checked={autoRestore === true} disabled={autoRestore === null || startupSaving} onChange={event => void saveStartup(event.target.checked)} /><span>Load the last local model when Relay AI starts</span></label>}
    {startupError && <p className="sp-modal-warn" role="alert">{startupError}</p>}
    <section className="sp-lm-panel" role="tabpanel" id="sp-lm-panel-installed" aria-labelledby="sp-lm-tab-installed" tabIndex={-1} hidden={current !== "installed"}>
      <RunningModelCard key={visit.count} server={server} models={models} busy={busy} failure={failure} facts={facts} factsError={factsError} blocked={cardBlocked} botName={botName} selected={selected} connected={connected} speed={speed}
        onReload={onLoad} onStop={onStop} onWindowSaved={windowSaved} onWindowFailed={() => setFactsRevision(value => value + 1)} />
      <div className="sp-lm-section-head">
        <h3>Installed {scanned && <span className="sp-lm-count">{chat.length}</span>}</h3>
        <p>One model runs at a time. Load switches to it.</p>
        <div className="sp-lm-head-actions">
          <button type="button" className="sp-lm-quiet" aria-label="Refresh local models" disabled={refreshing || changing} onClick={onRefresh}><span aria-hidden="true">↻ </span>{refreshing ? "Refreshing…" : "Refresh"}</button>
          <button type="button" className="sp-lm-link" onClick={() => show("get", "panel")}>+ Get models</button>
        </div>
      </div>
      {scanError && <p className="sp-modal-warn" role="alert">{scanError}</p>}
      {models.length ? chat.length > 0 && <InstalledModels models={chat} serverImages={server?.supportsImages} busy={busy}
        serverLoading={server?.loading ?? null} changing={changing} blocked={blocked} loadable={loadable} libraryDisabled={changing || running} facts={facts}
        onLoad={onLoad} onDelete={onDelete} onPrepared={onRefresh} />
        : scanned && !scanError && <div className="sp-lm-empty"><strong>No models installed yet</strong><p>Download a recommended model or any GGUF from Hugging Face. Nothing downloads until you review it.</p>
          <div><button type="button" className="sp-lm-primary" onClick={() => show("get", "panel")}>Get models</button>
            {summary.external > 0 && <button type="button" className="sp-lm-link" onClick={openFound}>or copy {summary.external === 1 ? "the GGUF file" : `${summary.external} GGUF files`} already on this computer</button>}</div></div>}
      {decision.length > 0 && <>
        <div className="sp-lm-section-head sp-lm-decision-head">
          <h3>Decision model <span className="sp-lm-count">{decision.length}</span></h3>
          <p>Answers Jev&apos;s questions and cannot chat. It runs beside the chat model, for Jev only.</p>
        </div>
        <InstalledModels models={decision} group="decision" busy={busy} serverLoading={server?.loading ?? null} changing={changing} blocked={blocked}
          libraryDisabled={changing || running} facts={facts} onLoad={onLoad} onDelete={onDelete} onPrepared={onRefresh} />
      </>}
    </section>
    {current === "get" && <p className="sp-modal-note">
      Download saves the files. Load starts the model and selects it for {botName} and as the shared default.
    </p>}
    <ModelLibrary view={current} shown={active} getPressed={getPressed} onView={show}
      disabled={changing || running} onDownloaded={onRefresh} installed={models} onLoad={onLoad}
      loadBlocked={changing ? "Wait for the current model change to finish." : loadable ? "" : blocked} onSummary={setSummary} windowTokens={facts ? requestedWindow(facts).tokens : null} />
  </div>;
}
