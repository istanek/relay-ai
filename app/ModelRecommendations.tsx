"use client";
import { useEffect, useState } from "react";
import { modelCatalog } from "@/lib/modelCatalog";
import type { ModelRecommendation, ModelRecommendations as RecommendationsResponse } from "@/lib/modelRecommendationTypes";
const size = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GiB`;
const context = (n: number) => `${Math.round(n / 1024)}K`;
export default function ModelRecommendations({ disabled, onChoose }: { disabled: boolean; onChoose: (model: ModelRecommendation) => void }) {
  const [data, setData] = useState<RecommendationsResponse | null>(null), [error, setError] = useState(""), [loading, setLoading] = useState(true), [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setData(null); setError(""); setLoading(true);
    void (async () => {
      try {
        const response = await fetch(`/api/model-recommendations${refresh ? "?refresh=1" : ""}`, { signal: controller.signal, cache: "no-store" });
        const result = await response.json(); if (!response.ok) throw new Error(result.error || "Could not check recommendations.");
        if (!controller.signal.aborted) setData(result);
      } catch (e) { if (!controller.signal.aborted) setError((e as Error).message); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [refresh]);
  const hardware = data?.hardware, unified = hardware?.gpus.some(g => g.unified);
  return <section className="sp-recommendations" aria-label="Recommended local models" aria-busy={loading}>
    <header><h3>This computer</h3><button type="button" disabled={loading} onClick={() => { setLoading(true); setRefresh(n => n + 1); }}>Refresh recommendations</button></header>
    {hardware ? <div className="sp-recommendation-hardware">
      <strong>{hardware.gpus.map(g => g.name).join(" · ") || hardware.cpu}</strong>
      <div className="sp-model-badges"><span>{size(hardware.ramTotal)} RAM</span><span>{size(hardware.ramAvailable)} RAM available</span>{unified ? <span>Unified memory · counted once</span> : hardware.gpus.map((g, i) => <span key={i}>{g.total === null ? "GPU memory unknown" : `${size(g.total)} GPU memory`}</span>)}{hardware.diskFree !== null && <span>{size(hardware.diskFree)} disk free</span>}</div>
      {!!hardware.notes.length && <details><summary>Hardware details</summary><ul>{hardware.notes.map(note => <li key={note}>{note}</li>)}</ul></details>}
    </div> : <p className="sp-modal-note" role="status">{loading ? "Checking this computer and model availability…" : "Hardware information is unavailable."}</p>}
    <h3>Recommended models for RTX Spark <span className="sp-model-count">2</span></h3>
    <p className="sp-modal-note">Two starting options, checked against this computer. We select the compact 4-bit build; review its memory check before downloading.</p>
    {error && <p className="sp-modal-warn" role="alert">{error} Search below is still available.</p>}
    <div className="sp-recommendation-list">{modelCatalog.map(entry => {
      const model = data?.models.find(m => m.id === entry.id), fit = model?.assessment, suggested = data?.suggestedId === entry.id;
      const status = fit?.status || "unknown";
      const statusText = fit ? fit.status === "caution" && fit.kvBytes === null ? "Context memory unverified" : fit.title : loading ? "Checking…" : "Check unavailable";
      return <article className="sp-recommendation" key={entry.id} aria-label={entry.name}>
        <div className="sp-recommendation-title"><h4>{entry.name}</h4>{suggested && <span className="sp-starter-badge">{fit?.status === "fits" ? "Recommended" : "Starter pick · verify fit"}</span>}</div>
        <p>{entry.description}</p>
        <div className="sp-model-badges"><span className={`sp-fit-badge ${status}`}>{statusText}</span><span>{entry.quantization}</span>{fit && <span>Checked at {context(fit.contextTokens)} context</span>}</div>
        {fit?.kvBytes === null && <p className="sp-modal-note">Memory needed for the conversation context could not be estimated for this model. This does not mean loading failed; the model may need more memory than the estimate below.</p>}
        {fit && <details className="sp-recommendation-explanation"><summary>Memory and model details</summary>
          <p>{size(fit.downloadBytes)} download · {fit.estimatedBytes === null ? `at least ${size(fit.weightBytes + fit.overheadBytes)} memory, excluding context cache` : `${size(fit.estimatedBytes)} estimated memory`}</p>
          <p>Model context limit: {context(entry.nativeContext)}. The check uses your current app setting, not the model's maximum.</p>
          <ul>{fit.reasons.map(reason => <li key={reason}>{reason}</li>)}{fit.suggestions.map(suggestion => <li key={suggestion}>{suggestion}</li>)}</ul>
          {suggested && fit.status !== "fits" && <p>This is a provisional starting choice with room beyond the weights. Full context memory and runtime support still need verification.</p>}
        </details>}
        {model?.error && <p className="sp-modal-warn" role="status">{model.error}</p>}
        <div className="sp-recommendation-actions"><a href={`https://huggingface.co/${entry.repo}`} target="_blank" rel="noreferrer">Model card</a><button type="button" disabled={disabled || loading || !model?.manifest || !fit} onClick={() => { if (model) onChoose(model); }}>Review download{fit ? ` · ${size(fit.downloadBytes)}` : ""}</button></div>
      </article>;
    })}</div>
    <p className="sp-modal-note">These downloads are set up for text chat. Image input needs additional setup. Use a recent llama.cpp version that supports the model. No files download until you confirm below.</p>
  </section>;
}
