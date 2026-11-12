"use client";
import { useEffect, useRef, useState } from "react";
import type { ModelFit } from "@/lib/models/modelFitTypes";
const size = (bytes: number | null) => bytes === null ? "Unknown" : bytes >= 1024 ** 4 ? `${(bytes / 1024 ** 4).toFixed(1)} TiB` : `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
const context = (tokens: number) => `${Math.round(tokens / 1024)}K`;
export default function ModelFitCheck({ repo, revision, format, file, fit, onResult, onError, onVariant }: {
  repo: string; revision: string; format: "gguf" | "safetensors"; file: string;
  fit: ModelFit | null;
  onResult: (result: ModelFit | null) => void; onError: (error: string) => void; onVariant: (file: string) => void;
}) {
  const [error, setError] = useState(""), [refresh, setRefresh] = useState(0), [busy, setBusy] = useState(true);
  const callback = useRef(onResult); callback.current = onResult;
  const errorCallback = useRef(onError); errorCallback.current = onError;
  useEffect(() => {
    const controller = new AbortController(); setBusy(true); setError(""); callback.current(null); errorCallback.current("");
    const timeout = setTimeout(() => {
      controller.abort();
      const message = "The compatibility check timed out. Refresh the check to try again.";
      setBusy(false); setError(message); errorCallback.current(message);
    }, 60000);
    fetch("/api/model-library", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "check-fit", repo, revision, format, file, refresh: refresh > 0 }), signal: controller.signal })
      .then(async response => { const data = await response.json(); if (!response.ok || !data.assessment) throw new Error(data.error || "Could not check this model."); if (!controller.signal.aborted) callback.current(data.assessment); })
      .catch(error => { if (!controller.signal.aborted) { setError(error.message); errorCallback.current(error.message); } })
      .finally(() => { clearTimeout(timeout); if (!controller.signal.aborted) setBusy(false); });
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [repo, revision, format, file, refresh]);
  // The four figures the decision rests on; the hardware itself is listed once, with the recommendations.
  return <section className={`sp-model-fit ${fit?.status || "unknown"}`} aria-label="Hardware compatibility">
    <header><strong>{busy ? "Checking this computer and model…" : fit?.title || "Compatibility check unavailable"}</strong>
      {/* Its explanation is one of the reasons listed below, in view for every reader rather than in a title. */}
      {!busy && fit?.kvBytes === null && <span className="sp-lm-chip is-warn">Context memory unverified</span>}
      <button type="button" disabled={busy} onClick={() => { callback.current(null); setBusy(true); setRefresh(n => n + 1); }}>Refresh check</button></header>
    {error && <p role="alert">{error} Retry the check before downloading.</p>}
    {fit && <>
      <dl className="sp-fit-tiles">
        <div><dt>Total download</dt><dd>{size(fit.downloadBytes)}</dd><dd className="sp-fit-note">{fit.imageComponent ? `weights + image ${size(fit.imageComponent.bytes)}` : `${size(fit.weightBytes)} of weights`}</dd></div>
        <div><dt>{fit.kvBytes === null ? "Minimum memory" : `Memory at ${context(fit.contextTokens)}`}</dt><dd>{fit.kvBytes === null ? "≥ " : ""}{size(fit.estimatedBytes ?? fit.weightBytes + fit.overheadBytes)}</dd>
          <dd className="sp-fit-note">{fit.kvBytes === null ? "context cache not estimated" : `with ${size(fit.kvBytes)} context cache`}</dd></div>
        <div><dt>Memory budget</dt><dd>{size(fit.memoryBudget)}</dd><dd className="sp-fit-note">{fit.memoryLabel}</dd></div>
        <div><dt>Free disk</dt><dd>{size(fit.hardware.diskFree)}</dd><dd className="sp-fit-note">{fit.diskEnough === false ? "not enough" : fit.diskEnough ? "enough" : "not checked"}</dd></div>
      </dl>
      <ul>{[...fit.reasons, ...fit.hardware.notes].map((text, i) => <li key={i}>{text}</li>)}</ul>
      {!!fit.suggestions.length && <div className="sp-fit-next"><strong>Suggested next steps</strong><ul>{fit.suggestions.map((text, i) => <li key={i}>{text}</li>)}</ul></div>}
      {!!fit.alternatives.length && <div className="sp-fit-variants"><span>Smaller variants in this repository</span>{fit.alternatives.map(item => <button type="button" key={item.file} onClick={() => onVariant(item.file)}>{item.file} · {size(item.bytes)}</button>)}</div>}
      <p className="sp-modal-note">From hardware readings and model metadata; no model was loaded. A download for another computer needs that computer&apos;s own check.</p>
    </>}
  </section>;
}
