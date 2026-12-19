"use client";
import { useEffect, useId, useRef, useState } from "react";
import { modelCatalog } from "@/lib/models/modelCatalog";
import { starterPick } from "@/lib/client/starterPick";
import type { ModelRecommendation, ModelRecommendations as RecommendationsResponse } from "@/lib/models/modelRecommendationTypes";
const size = (n: number) => n >= 1024 ** 4 ? `${(n / 1024 ** 4).toFixed(1)} TiB` : `${(n / 1024 ** 3).toFixed(1)} GiB`;
const context = (n: number) => `${Math.round(n / 1024)}K`;
const UNVERIFIED = "Memory needed for the conversation context could not be estimated for this model. This does not mean loading failed; the model may need more memory than the estimate. Review download shows the full check.";
export default function ModelRecommendations({ disabled, onChoose, installedFiles, downloading, onShowInstalled, windowEpoch = 0 }: {
  disabled: boolean; onChoose: (model: ModelRecommendation) => void;
  /** Lower-case file names of installed GGUF models, and of files downloading now with their progress. */
  installedFiles?: Set<string>; downloading?: Map<string, number | null>; onShowInstalled?: () => void;
  /** Changes when the server context window changes: the memory checks are made again at the new window. */
  windowEpoch?: number;
}) {
  const [data, setData] = useState<RecommendationsResponse | null>(null), [error, setError] = useState(""), [loading, setLoading] = useState(true), [refresh, setRefresh] = useState(0);
  // Explanations open in place from their ⓘ (a title alone is out of reach of the keyboard and of screen readers).
  const [explained, setExplained] = useState<Record<string, boolean>>({}), id = useId();
  const toggle = (key: string) => setExplained(current => ({ ...current, [key]: !current[key] }));
  const forced = useRef(0);
  useEffect(() => {
    // Only the Refresh button re-reads hardware and Hugging Face; a new window only re-assesses.
    const reread = refresh > forced.current; forced.current = refresh;
    const controller = new AbortController(); setData(null); setError(""); setLoading(true);
    void (async () => {
      try {
        const response = await fetch(`/api/model-recommendations${reread ? "?refresh=1" : ""}`, { signal: controller.signal, cache: "no-store" });
        const result = await response.json(); if (!response.ok) throw new Error(result.error || "Could not check recommendations.");
        if (!controller.signal.aborted) setData(result);
      } catch (e) { if (!controller.signal.aborted) setError((e as Error).message); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [refresh, windowEpoch]);
  const hardware = data?.hardware, unified = hardware?.gpus.some(g => g.unified), notes = hardware?.notes ?? [];
  // Which model is marked, and with which words: lib/client/starterPick.ts.
  const pick = starterPick(data), preferred = pick?.id;
  const ranked = [...modelCatalog].sort((a,b) => Number(b.id === preferred) - Number(a.id === preferred));
  return <section className="sp-recommendations" aria-label="Recommended local models" aria-busy={loading}>
    <header className="sp-lm-section-head"><h3>Recommended for this computer</h3>
      <button type="button" className="sp-lm-quiet" disabled={loading} onClick={() => { setLoading(true); setRefresh(n => n + 1); }}><span aria-hidden="true">↻ </span>Refresh recommendations</button></header>
    {data && !pick?.confirmed && <p role="status" className="sp-modal-note">No confirmed fit. Check memory and disk space before downloading.</p>}
    {hardware ? <details className="sp-recommendation-hardware"><summary>Hardware · {size(hardware.ramAvailable)} RAM available</summary>
      <div className="sp-model-badges"><span>{hardware.gpus.map(g => g.name).join(" · ") || hardware.cpu}</span><span>{size(hardware.ramTotal)} RAM</span><span>{size(hardware.ramAvailable)} RAM available</span>{unified ? <span>Unified memory · counted once</span> : hardware.gpus.map((g, i) => <span key={i}>{g.total === null ? "GPU memory unknown" : `${size(g.total)} GPU memory`}</span>)}{hardware.diskFree !== null && <span>{size(hardware.diskFree)} disk free</span>}
        {notes.length > 0 && <button type="button" className="sp-lm-info" aria-label="Notes on these readings" aria-expanded={Boolean(explained.hardware)} aria-controls={`${id}-hardware`} onClick={() => toggle("hardware")}>i</button>}</div>
      {notes.length > 0 && <ul className="sp-lm-info-note" id={`${id}-hardware`} hidden={!explained.hardware}>{notes.map(note => <li key={note}>{note}</li>)}</ul>}
    </details> : <p className="sp-modal-note" role="status">{loading ? "Checking this computer and model availability…" : "Hardware information is unavailable."}</p>}
    {error && <p className="sp-modal-warn" role="alert">{error} You can still search Hugging Face.</p>}
    <div className="sp-recommendation-list">{ranked.map(entry => {
      const model = data?.models.find(m => m.id === entry.id), fit = model?.assessment, suggested = preferred === entry.id;
      const status = fit?.status || "unknown", unverified = fit?.status === "caution" && fit.kvBytes === null;
      const statusText = fit ? unverified ? "Context memory unverified" : fit.title : loading ? "Checking…" : "Check unavailable";
      const key = entry.file.toLowerCase(), installed = installedFiles?.has(key), transfer = downloading?.get(key), noteId = `${id}-${entry.id}`;
      return <article className="sp-recommendation" data-preferred={suggested || undefined} key={entry.id} aria-label={entry.name}>
        <div className="sp-recommendation-main">
          <div className="sp-recommendation-title"><h4>{entry.name}</h4>{suggested && <span className="sp-starter-badge">{pick?.label}</span>}</div>
          <p>{entry.description}</p>
          <div className="sp-model-badges">{fit?.kvBytes === null
            ? <button type="button" className={`sp-fit-badge ${status} has-info`} aria-expanded={Boolean(explained[entry.id])} aria-controls={noteId} onClick={() => toggle(entry.id)}>{statusText}</button>
            : <span className={`sp-fit-badge ${status}`}>{statusText}</span>}
            {fit && <span>{fit.estimatedBytes === null ? `at least ${size(fit.weightBytes + fit.overheadBytes)}` : size(fit.estimatedBytes)} memory at {context(fit.contextTokens)}</span>}</div>
          <details className="sp-help-details"><summary>Model details</summary>
            {entry.quantization} · up to {context(entry.nativeContext)} context · {entry.file}
          </details>
          {fit?.kvBytes === null && <p className="sp-lm-info-note" id={noteId} hidden={!explained[entry.id]}>{UNVERIFIED}</p>}
          {model?.error && <p className="sp-modal-warn" role="status">{model.error}</p>}
        </div>
        <div className="sp-recommendation-actions"><a href={`https://huggingface.co/${entry.repo}`} target="_blank" rel="noreferrer">Model card ↗</a>
          {installed ? <><span className="sp-lm-chip is-accent">Installed</span>{onShowInstalled && <button type="button" onClick={onShowInstalled}>Show in Installed</button>}</>
            // Not a live region: the transfer strip reports progress, and this figure changes on every poll.
            : transfer !== undefined ? <span className="sp-lm-chip is-accent">Downloading{transfer === null ? "…" : ` ${Math.round(transfer * 100)}%`}</span>
            : <button type="button" className={suggested ? "sp-lm-primary" : "sp-lm-quiet"} disabled={disabled || loading || !model?.manifest || !fit} onClick={() => { if (model) onChoose(model); }}>Review download{fit ? ` · ${size(fit.downloadBytes)}` : ""}</button>}</div>
      </article>;
    })}</div>
  </section>;
}
