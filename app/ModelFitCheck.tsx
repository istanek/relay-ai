"use client";
import { useEffect, useRef, useState } from "react";
import type { ModelFit } from "@/lib/modelFitTypes";
const size = (bytes: number | null) => bytes === null ? "Unknown" : `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
export default function ModelFitCheck({ repo, revision, format, file, fit, onResult, onVariant }: {
  repo: string; revision: string; format: "gguf" | "safetensors"; file: string;
  fit: ModelFit | null;
  onResult: (result: ModelFit | null) => void; onVariant: (file: string) => void;
}) {
  const [error, setError] = useState(""), [refresh, setRefresh] = useState(0), [busy, setBusy] = useState(true);
  const callback = useRef(onResult); callback.current = onResult;
  useEffect(() => {
    const controller = new AbortController(); setBusy(true); setError(""); callback.current(null);
    fetch("/api/model-library", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "check-fit", repo, revision, format, file, refresh: refresh > 0 }), signal: controller.signal })
      .then(async response => { const data = await response.json(); if (!response.ok || !data.assessment) throw new Error(data.error || "Could not check this model."); if (!controller.signal.aborted) callback.current(data.assessment); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [repo, revision, format, file, refresh]);
  return <section className={`sp-model-fit ${fit?.status || "unknown"}`} aria-label="Hardware compatibility">
    <header><strong>{busy ? "Checking this computer and model…" : fit?.title || "Compatibility check unavailable"}</strong><button type="button" disabled={busy} onClick={() => { callback.current(null); setBusy(true); setRefresh(n => n + 1); }}>Refresh check</button></header>
    {error && <p role="alert">{error} Retry the check before downloading.</p>}
    {fit && <>
      <p className="sp-modal-note">Computer running this app: {fit.hardware.cpu} · {size(fit.hardware.ramTotal)} RAM ({size(fit.hardware.ramAvailable)} currently available)</p>
      {fit.hardware.gpus.map((gpu, index) => <p key={index}>{gpu.name}: {gpu.unified ? "shared system memory" : `${size(gpu.total)} VRAM, ${size(gpu.free)} currently free`}</p>)}
      <dl><div><dt>Total download (all parts)</dt><dd>{size(fit.downloadBytes)}</dd></div><div><dt>Weight files</dt><dd>{size(fit.weightBytes)}</dd></div>
        <div><dt>{fit.kvBytes === null ? "Minimum + runtime reserve (cache unknown)" : `Estimated memory at ${fit.contextTokens.toLocaleString()} tokens`}</dt><dd>{size(fit.estimatedBytes ?? fit.weightBytes + fit.overheadBytes)}</dd></div>
        <div><dt>{fit.memoryLabel}</dt><dd>{size(fit.memoryBudget)}</dd></div><div><dt>Free disk space</dt><dd>{size(fit.hardware.diskFree)}</dd></div></dl>
      <ul>{[...fit.reasons, ...fit.hardware.notes].map((text, i) => <li key={i}>{text}</li>)}</ul>
      {!!fit.suggestions.length && <><strong>Suggested next steps</strong><ul>{fit.suggestions.map((text, i) => <li key={i}>{text}</li>)}</ul></>}
      {!!fit.alternatives.length && <details><summary>Smaller variants in this repository</summary><p>These have smaller weight files. Select one to check its complete memory requirements.</p>{fit.alternatives.map(item => <button type="button" key={item.file} onClick={() => onVariant(item.file)}>{item.file} · {size(item.bytes)}</button>)}</details>}
      <p className="sp-modal-note">Only hardware readings and model metadata were inspected; no model was loaded. Check again after changing context settings. A download for another computer needs that computer's own assessment.</p>
    </>}
  </section>;
}
