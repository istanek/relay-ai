"use client";
import { useId, type ReactNode } from "react";
import type { OfflineModel } from "@/lib/offlineModels";
import { describeLocalWindow, type LocalWindowFacts } from "@/lib/localWindow";
import ServerContextWindow, { windowSummary, type WindowSaved } from "./ServerContextWindow";
import type { LocalServerView, LocalSpeed } from "./LocalModelsPage";
import { speedBasis } from "@/lib/reasoningMenu";

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
const tokens = (value: number) => value.toLocaleString("en-US");
const elapsed = (ms: number) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
/** The saved window alone (with LLAMA_MAX_CTX as written, when it was raised): a model's maximum, memory, checkpoints and
 * server belong to that model, not to the next Load. */
const savedWindow = (facts: LocalWindowFacts): LocalWindowFacts => ({ setting: facts.setting, legacy: facts.legacy,
  ...(facts.legacyRequested !== undefined ? { legacyRequested: facts.legacyRequested } : {}), agent: facts.agent,
  model: null, trained: null, launched: null, reported: null, slots: null, memory: null, checkpointMinStep: null, ctxCheckpoints: null, checkpointBytes: null, kind: null });

/**
 * The one answer to "what is running now", above the installed list: the state and the model in
 * .sp-local-status, the page's only Reload and Stop, the server context window with what limits it,
 * and a line of measured or estimated facts. Three lines while nothing needs attention.
 */
export default function RunningModelCard({ server, models, busy, failure, facts, factsError, blocked, botName, selected, connected, speed, onReload, onStop, onWindowSaved, onWindowFailed }: {
  server: LocalServerView | null; models: OfflineModel[]; busy: string | null; failure: string | null;
  facts: LocalWindowFacts | null; factsError: string;
  /** Why Reload and Stop are unavailable now (a chat runs), or "". */
  blocked: string; botName: string; selected: boolean;
  /** Whether the Local · llama.cpp connection exists yet (null: not known); the window is saved on it. */
  connected: boolean | null;
  /** The serving model's measured speed: undefined while not known, null before its first measured run. */
  speed?: LocalSpeed | null;
  onReload: (model: OfflineModel) => void; onStop: () => void; onWindowSaved: (saved: WindowSaved) => void; onWindowFailed: () => void;
}) {
  const reasonId = useId();
  const loadingName = server?.loading || models.find(model => model.file === busy)?.name;
  const serving = Boolean(server?.ours && server.running && server.model);
  const foreign = Boolean((server?.occupied || server?.running) && !server?.ours && !server?.loading);
  // Until the first status arrives the card says so, rather than "Nothing loaded" for a model that is running.
  const state = !server && !busy ? "checking" : busy === "stop" ? "stopping" : loadingName ? "loading" : serving ? "running" : server?.ours ? "unresponsive" : foreign ? "busy" : "idle";
  const loaded = models.find(model => model.loaded) ?? (server?.model ? models.find(model => model.format !== "safetensors" && model.name === server.model) : undefined);
  const changing = Boolean(busy || server?.loading);
  // The facts describe the running or loading model, else the last one loaded. A card about no model, or about
  // another one (a load that has not started its server yet), shows only the saved window; with nothing running, for the next Load.
  const about = state === "running" || state === "stopping" ? server?.model ?? null : state === "loading" ? loadingName ?? null : state === "unresponsive" ? facts?.model ?? null : null;
  const shown = facts && facts.model !== null && facts.model !== about ? savedWindow(facts) : facts;
  const summary = shown ? windowSummary(shown) : null, view = shown ? describeLocalWindow(shown) : null;
  // A saved component is used only after the model loads again. Only a server that reports no image input asks for that:
  // one that does not report it (older or custom builds) would otherwise ask again after every Reload.
  const imagesWaiting = serving && loaded?.imageSupport?.status === "prepared" && server?.supportsImages === false;
  const reloadable = (state === "running" || state === "unresponsive") && Boolean(loaded);
  const stoppable = Boolean(server?.ours || server?.loading) && state !== "stopping";
  const label = { checking: "Checking", running: "Running", loading: server?.restoring ? "Restoring" : "Loading", stopping: "Stopping", unresponsive: "Not responding", busy: "Port busy", idle: "No model running" }[state];
  let status: ReactNode;
  if (state === "checking") status = "Checking the local server…";
  else if (state === "stopping") status = "Stopping local model…";
  else if (state === "loading") status = <>{server?.restoring ? "Restoring" : "Loading"} <strong>{loadingName}</strong>…</>;
  else if (state === "running") status = <>Serving <strong>{server!.model}</strong> on port {server!.port}{server!.contextTokens ? ` · ${tokens(server!.contextTokens)}-token window` : ""}{selected ? ` · selected for ${botName}` : ""} · starts with the app</>;
  else if (state === "unresponsive") status = "Local model is not responding";
  else if (state === "busy") status = `Port ${server!.port} is busy`;
  else status = models.length ? "Nothing loaded · choose Load on an installed model" : "Nothing loaded · get a model to start";
  const stats: { text: string; warn?: boolean }[] = [];
  if (view?.memoryBytes != null && shown?.memory) stats.push({ text: `Memory ≈ ${gib(view.memoryBytes)} of the ${gib(shown.memory.budget)} budget at ${tokens(view.launch.tokens)} tokens (estimate)`, warn: view.memoryAbove || view.memoryFull });
  // Measured, as Settings > Diagnostics shows it: medians of the model's recent runs, at the level they ran at.
  const measured = speed ? [speed.decodeTps !== null && `${speed.decodeTps.toLocaleString("en-US")} tok/s`, speed.ttftMs !== null && `first token ${elapsed(speed.ttftMs)}`].filter(Boolean) : [];
  if (serving && speed && measured.length) stats.push({ text: `${measured.join(" · ")} · ${speedBasis(speed)}` });
  else if (serving && speed === null) stats.push({ text: "Speed is measured from the first chat" });
  if (serving && server?.slots && server.slots > 1) stats.push({ text: `${server.slots} parallel slots` });
  if (serving && server?.supportsImages) stats.push({ text: "Images on" });
  if (imagesWaiting) stats.push({ text: "Reload to turn on images", warn: true });
  const reason = blocked || (changing && reloadable ? "Wait for the current model change to finish." : "");
  // One line says why the card's controls wait (Reload, Stop and the window alike); each points to it.
  const describedBy = blocked ? reasonId : undefined;
  return <section className={`sp-lm-now is-${state}`} aria-label="Running model">
    <div className="sp-lm-now-head">
      <span className="sp-lm-state"><i aria-hidden="true" />{label}</span>
      <p className="sp-local-status" role="status" title={serving && server?.pid ? `llama-server process ${server.pid}` : undefined}>{status}</p>
      {(reloadable || stoppable) && <div className="sp-lm-now-actions">
        {reloadable && <button type="button" className={summary?.reload || imagesWaiting ? "sp-lm-primary" : undefined} disabled={changing || Boolean(blocked)} title={reason || undefined} aria-describedby={describedBy} onClick={() => loaded && onReload(loaded)}>Reload</button>}
        {stoppable && <button type="button" disabled={busy === "stop" || busy === "delete" || Boolean(blocked)} title={blocked || undefined} aria-describedby={describedBy} onClick={onStop}>Stop</button>}
      </div>}
    </div>
    {blocked && <small className="sp-lm-reason" id={reasonId}>{blocked}</small>}
    {foreign && <p className="sp-modal-warn">Another server is using port {server!.port}{server!.model ? ` (${server!.model})` : ""}, started outside this app. Stop it in the app that started it before loading a local model.</p>}
    {failure && <p className="sp-modal-warn" role="alert">{failure}</p>}
    {facts && shown ? <ServerContextWindow layout="inline" value={facts.setting ?? facts.legacy} agent={facts.agent} facts={shown} idle={state === "idle" || state === "busy"} disabledReason={blocked} describedBy={describedBy}
      creates={connected === false} onSaved={onWindowSaved} onFailed={onWindowFailed} />
      : <p className="sp-lm-window-summary">{factsError || "Checking the server context window…"}</p>}
    {stats.length > 0 && <p className="sp-lm-now-stats">{stats.map((item, index) => <span key={index} className={item.warn ? "is-warning" : undefined}>{item.text}</span>)}</p>}
  </section>;
}
