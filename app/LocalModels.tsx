"use client";

import { useEffect, useRef, useState } from "react";
import type { OfflineModel } from "@/lib/offlineModels";
import type { DownloadJob } from "@/lib/modelLibrary";
import type { ModelFit } from "@/lib/modelFitTypes";
import styles from "./LocalModels.module.css";

const size = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;

/** The installed row's short image state; the group below holds the explanation and the actions. */
export function imageChip(model: OfflineModel, supportsImages?: boolean): { label: string; tone: "accent" | "warn" | "muted"; actionable: boolean } | null {
  if (model.format !== "gguf") return null;
  const support = model.imageSupport;
  if (model.loaded && supportsImages === true) return { label: "Images on", tone: "accent", actionable: false };
  // Only a server that reports no image input is known to run without the component; one that does not report it cannot say.
  if (support?.status === "prepared") return { label: model.loaded && supportsImages === false ? "Images: Reload to use" : "Images ready", tone: "accent", actionable: false };
  if (support?.status === "invalid") return { label: "Images need attention", tone: "warn", actionable: true };
  if (support?.canPrepare) return { label: "Text only · add images", tone: "muted", actionable: true };
  if (support) return { label: "Text only", tone: "muted", actionable: false };
  return { label: "Images not checked", tone: "muted", actionable: true };
}

/** Component preparation never changes the loaded model or starts inference. */
export default function LocalModelImageSupport({ model, disabled = false, supportsImages, onPrepared, onProgress }: {
  model: OfflineModel; disabled?: boolean; supportsImages?: boolean; onPrepared: () => void;
  /** The share prepared so far while a component downloads, else null: the collapsed row shows it. */
  onProgress?: (progress: number | null) => void;
}) {
  const [busy, setBusy] = useState(false), [job, setJob] = useState<DownloadJob | null>(null);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [assessment, setAssessment] = useState<ModelFit | null>(null), [accepted, setAccepted] = useState(false);
  const callback = useRef(onPrepared); callback.current = onPrepared;
  const progress = useRef(onProgress); progress.current = onProgress;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const share = job?.status === "downloading" ? job.downloaded / Math.max(job.total, 1) : null;
  useEffect(() => { progress.current?.(share); }, [share]);
  useEffect(() => {
    if (job?.status !== "downloading") return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await fetch("/api/model-library", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not check image preparation.");
        const latest = (data.downloads as DownloadJob[] | undefined)?.find(item => item.id === job.id);
        if (!latest) throw new Error("Preparation is no longer listed. Refresh local models to check the saved files.");
        if (controller.signal.aborted) return;
        setJob(latest);
        if (latest.status === "completed") {
          setError(""); setNotice("Image component saved. Use Load or Reload to check image support."); callback.current();
        } else if (latest.status !== "downloading") {
          setError(latest.error || (latest.status === "cancelled" ? "Image preparation cancelled." : "Image preparation did not finish."));
        }
      } catch (caught) { if (!controller.signal.aborted) setError((caught as Error).message); }
      finally { if (!controller.signal.aborted) timer = setTimeout(refresh, 1500); }
    };
    void refresh(); return () => { controller.abort(); clearTimeout(timer); };
  }, [job?.id, job?.status]);

  if (model.format !== "gguf") return null;
  const support = model.imageSupport, preparing = job?.status === "downloading";
  const enabled = model.loaded && supportsImages === true;
  const ready = support?.status === "prepared";
  const label = enabled ? "Images enabled" : ready ? "Image component ready" : support?.status === "invalid" ? "Image component needs attention" : support?.status === "unavailable" ? "Image support unavailable" : "Image support not checked";
  const note = enabled ? "The running server reports image support." : ready
    ? !model.loaded ? "Load this model to check image support."
      : supportsImages === false ? "Reload to use the saved component. Image support is checked with the running server."
      : "This server does not report image support. Reload it if it started before the component was saved."
    : support?.reason || "No compatible image component has been verified for this model.";

  const prepare = async () => {
    if (disabled || busy || preparing || !support?.canPrepare) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/model-library", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "prepare-image-support", file: model.file, acknowledgeRisk: accepted }) });
      const data = await response.json(); if (!mounted.current) return;
      if (!response.ok || !data.job) {
        if (data.assessment) { setAssessment(data.assessment); setAccepted(false); }
        throw new Error(data.error || "Could not prepare image support.");
      }
      setAssessment(null); setAccepted(false); setJob(data.job);
      if (data.job.status === "completed") { setNotice("Image component saved. Use Load or Reload to check image support."); callback.current(); }
    } catch (caught) { if (mounted.current) setError((caught as Error).message); }
    finally { if (mounted.current) setBusy(false); }
  };
  const cancel = async () => {
    if (!job || busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/model-library", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "cancel", id: job.id }) });
      if (!response.ok) { const data = await response.json(); throw new Error(data.error || "Could not cancel image preparation."); }
    } catch (caught) { if (mounted.current) setError((caught as Error).message); }
    finally { if (mounted.current) setBusy(false); }
  };
  const recheck = async () => {
    if (disabled || busy || preparing) return;
    setBusy(true); setError(""); setAccepted(false);
    try {
      const response = await fetch("/api/model-library", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "check-image-support", file: model.file }) });
      const data = await response.json();
      if (!response.ok || !data.assessment) throw new Error(data.error || "Could not check image support.");
      if (mounted.current) setAssessment(data.assessment);
    } catch (caught) { if (mounted.current) setError((caught as Error).message); }
    finally { if (mounted.current) setBusy(false); }
  };
  return <div className={styles.support} role="group" aria-label={`Image support for ${model.name}`}>
    <span className={styles.label} data-ready={enabled || ready ? "true" : undefined}>{label}{ready && support.bytes ? ` · ${size(support.bytes)}` : ""}</span>
    <p>{note}</p>
    {support?.canPrepare && !preparing && <button type="button" disabled={disabled || busy || assessment?.diskEnough === false || assessment?.status === "not-recommended" && !accepted}
      title={disabled ? "Wait for running work and model changes to finish." : undefined} onClick={() => void prepare()}>{busy ? "Checking image component…" : "Prepare image support"}</button>}
    {assessment && <div className={styles.warning} role="note">
      <strong>{assessment.title}</strong>
      {assessment.imageComponent && <p>Image component: {size(assessment.imageComponent.bytes)}</p>}
      <p>{assessment.reasons.join(" ")}</p>
      {assessment.status === "not-recommended" && assessment.diskEnough !== false && <label><input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)} />Prepare anyway; I understand the memory warning.</label>}
      <button type="button" disabled={disabled || busy} onClick={() => void recheck()}>Check again</button>
    </div>}
    {preparing && <div className={styles.progress} role="status">
      <strong>Preparing image support</strong><span aria-live="off">{size(job.downloaded)} / {size(job.total)}</span>
      <progress max={Math.max(job.total, 1)} value={job.downloaded} />
      <button type="button" disabled={busy} onClick={() => void cancel()}>Cancel preparation</button>
    </div>}
    {notice && ready && !enabled && <p role="status">{notice}</p>}
    {error && <p className={styles.error} role="alert">Image preparation: {error} This does not prevent text chat.</p>}
  </div>;
}
