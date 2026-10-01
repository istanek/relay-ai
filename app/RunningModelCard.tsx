"use client";
import type { ReactNode } from "react";
import type { OfflineModel } from "@/lib/offlineModels";
import { describeLocalWindow, type LocalWindowFacts } from "@/lib/localWindow";
import ServerContextWindow, { windowSummary, type WindowSaved } from "./ServerContextWindow";
import type { LocalServerView } from "./LocalModelsPage";

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
const tokens = (value: number) => value.toLocaleString("en-US");

/**
 * The one answer to "what is running now", above the installed list: the state and the model in
 * .sp-local-status, the page's only Reload and Stop, the server context window with what limits it,
 * and a line of measured or estimated facts. Three lines while nothing needs attention.
 */
export default function RunningModelCard({ server, models, busy, failure, facts, factsError, blocked, botName, selected, onReload, onStop, onWindowSaved }: {
  server: LocalServerView | null; models: OfflineModel[]; busy: string | null; failure: string | null;
  facts: LocalWindowFacts | null; factsError: string;
  /** Why Reload and Stop are unavailable now (a chat runs), or "". */
  blocked: string; botName: string; selected: boolean;
  onReload: (model: OfflineModel) => void; onStop: () => void; onWindowSaved: (saved: WindowSaved) => void;
}) {
  const loadingName = server?.loading || models.find(model => model.file === busy)?.name;
  const serving = Boolean(server?.ours && server.running && server.model);
  const foreign = Boolean((server?.occupied || server?.running) && !server?.ours && !server?.loading);
  // Until the first status arrives the card says so, rather than "Nothing loaded" for a model that is running.
  const state = !server && !busy ? "checking" : busy === "stop" ? "stopping" : loadingName ? "loading" : serving ? "running" : server?.ours ? "unresponsive" : foreign ? "busy" : "idle";
  const loaded = models.find(model => model.loaded) ?? (server?.model ? models.find(model => model.format !== "safetensors" && model.name === server.model) : undefined);
  const changing = Boolean(busy || server?.loading);
  const summary = facts ? windowSummary(facts) : null, view = facts ? describeLocalWindow(facts) : null;
  // A saved component is used only after the model loads again.
  const imagesWaiting = serving && loaded?.imageSupport?.status === "prepared" && server?.supportsImages !== true;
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
  if (view?.memoryBytes != null && facts?.memory) stats.push({ text: `Memory ≈ ${gib(view.memoryBytes)} of the ${gib(facts.memory.budget)} budget at ${tokens(view.launch.tokens)} tokens (estimate)`, warn: view.memoryAbove });
  if (serving && server?.slots && server.slots > 1) stats.push({ text: `${server.slots} parallel slots` });
  if (serving && server?.supportsImages) stats.push({ text: "Images on" });
  if (imagesWaiting) stats.push({ text: "Reload to turn on images", warn: true });
  const reason = blocked || (changing && reloadable ? "Wait for the current model change to finish." : "");
  return <section className={`sp-lm-now is-${state}`} aria-label="Running model">
    <div className="sp-lm-now-head">
      <span className="sp-lm-state"><i aria-hidden="true" />{label}</span>
      <p className="sp-local-status" role="status" title={serving && server?.pid ? `llama-server process ${server.pid}` : undefined}>{status}</p>
      {(reloadable || stoppable) && <div className="sp-lm-now-actions">
        {reloadable && <button type="button" className={summary?.reload || imagesWaiting ? "sp-lm-primary" : undefined} disabled={changing || Boolean(blocked)} title={reason || undefined} onClick={() => loaded && onReload(loaded)}>Reload</button>}
        {stoppable && <button type="button" disabled={busy === "stop" || busy === "delete" || Boolean(blocked)} title={blocked || undefined} onClick={onStop}>Stop</button>}
      </div>}
    </div>
    {(reloadable || stoppable) && blocked && <small className="sp-lm-reason">{blocked}</small>}
    {foreign && <p className="sp-modal-warn">Another server is using port {server!.port}{server!.model ? ` (${server!.model})` : ""}, started outside this app. Stop it in the app that started it before loading a local model.</p>}
    {failure && <p className="sp-modal-warn" role="alert">{failure}</p>}
    {facts ? <ServerContextWindow layout="inline" value={facts.setting ?? facts.legacy} agent={facts.agent} facts={facts} disabledReason={blocked} onSaved={onWindowSaved} />
      : <p className="sp-lm-window-summary">{factsError || "Checking the server context window…"}</p>}
    {stats.length > 0 && <p className="sp-lm-now-stats">{stats.map((item, index) => <span key={index} className={item.warn ? "is-warning" : undefined}>{item.text}</span>)}</p>}
  </section>;
}
