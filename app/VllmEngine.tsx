"use client";
import { useCallback, useEffect, useState } from "react";
import type { VllmChange, VllmEngineStatus } from "@/lib/models/vllmEngine";
import styles from "./VllmLocalModels.module.css";

// Settings > Local models > Advanced: which vLLM the environment has, and updating it (lib/models/vllmEngine.ts).
type Plan = { from: string | null; target: string; changes: VllmChange[] };
const endpoint = "/api/local-models/vllm/engine";
const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0;
const phases: Record<string, string> = { updating: "Downloading and installing vLLM…", kernels: "Installing matching FlashInfer kernels…",
  verifying: "Checking that the new vLLM starts…" };

export default function VllmEngine({ lockReason, onChanged }: { lockReason: string; onChanged(): void }) {
  const [status, setStatus] = useState<VllmEngineStatus | null>(null), [plan, setPlan] = useState<Plan | null>(null);
  const [pending, setPending] = useState(""), [error, setError] = useState("");
  const job = status?.job, running = Boolean(job && phases[job.phase]);
  const read = useCallback(async (checkLatest = false) => {
    const response = await fetch(`${endpoint}${checkLatest ? "?latest=1" : ""}`, { cache: "no-store" }); const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not read the vLLM engine.");
    setStatus(data); return data as VllmEngineStatus;
  }, []);
  useEffect(() => { read().catch(caught => setError((caught as Error).message)); }, [read]);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void read().then(next => { if (next.job?.phase === "done") onChanged(); }).catch(() => {}), 2000);
    return () => clearInterval(timer);
  }, [running, read, onChanged]);
  const act = async (label: string, work: () => Promise<void>) => {
    setPending(label); setError("");
    try { await work(); } catch (caught) { setError((caught as Error).message); } finally { setPending(""); }
  };
  const post = async (body: object) => {
    const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json(); if (!response.ok) throw new Error(data.error || "The vLLM engine request failed."); return data;
  };
  const review = (version: string) => act("plan", async () => { setPlan(null); setPlan((await post({ action: "plan", version })).plan); });
  const update = (version: string) => act("update", async () => { await post({ action: "update", version }); setPlan(null); await read(); });
  const installed = status?.installed, latest = status?.latest;
  const canUpdate = Boolean(installed?.vllm && latest && newer(latest, installed.vllm));
  const back = status?.previous && installed?.vllm && status.previous !== installed.vllm ? status.previous : "";
  const idle = !pending && !running;
  return <div className={styles.card} aria-label="vLLM engine">
    <div className={styles.row}><h3>vLLM engine</h3>
      <button disabled={!idle || !status?.uv} onClick={() => void act("check", async () => { await read(true); })}>
        {pending === "check" ? "Checking…" : "Check for updates"}</button></div>
    {!status && !error && <p>Reading the vLLM environment…</p>}
    {installed && <p>{installed.vllm ? `vLLM ${installed.vllm}` : "vLLM is not installed in this environment"}
      {installed.torch ? ` · torch ${installed.torch}` : ""}{installed.flashinfer ? ` · FlashInfer ${installed.flashinfer}` : ""}</p>}
    {status && !status.error && !status.uv && <p>Updating needs uv, which Relay did not find next to the environment&apos;s Python, on PATH,
      in ~/.local/bin, ~/.cargo/bin or the mise shims. Install uv, then open this page again.</p>}
    {status?.latestError && <p className="sp-modal-warn">{status.latestError}</p>}
    {latest && installed?.vllm && <p role="status">{canUpdate ? `vLLM ${latest} is available on PyPI.` : `vLLM ${installed.vllm} is the latest release.`}</p>}
    {!plan && idle && (canUpdate || back) && <div className={styles.actions}>
      {canUpdate && <button onClick={() => void review(latest!)}>Review update to {latest}</button>}
      {back && <button onClick={() => void review(back)}>Return to {back}</button>}</div>}
    {pending === "plan" && <p role="status">Checking what would change…</p>}
    {plan && <div>
      {plan.changes.length ? <><p>Installing vLLM {plan.target} changes these packages:</p>
        <ul>{plan.changes.map(change => <li key={change.name}>{change.name} {change.from ?? "(new)"} → {change.to ?? "(removed)"}</li>)}</ul></>
        : <p>vLLM {plan.target} is already installed.</p>}
      <p>torch, Triton and the NVIDIA CUDA libraries stay as installed. When FlashInfer changes, its precompiled kernels are reinstalled to
        match. The download can take several minutes; keep Relay open until it finishes.</p>
      {lockReason && <p>{lockReason}</p>}
      <div className={styles.actions}>
        <button disabled={Boolean(lockReason) || !plan.changes.length || !idle} onClick={() => void update(plan.target)}>Update to vLLM {plan.target}</button>
        <button disabled={!idle} onClick={() => setPlan(null)}>Cancel</button></div>
    </div>}
    {running && job && <p role="status">{phases[job.phase]} Loading a model is paused until this finishes.</p>}
    {job?.phase === "done" && <p role="status">vLLM {job.from} was replaced by {job.target}. Load a model to use it.</p>}
    {job?.phase === "failed" && <p className="sp-modal-warn" role="alert">{job.error}</p>}
    {job && <details open={running}><summary>Update log</summary>
      {job.snapshot && <p className={styles.path}>Package list before the update: {job.snapshot}</p>}
      <pre className={styles.log}>{job.log || "No output yet."}</pre></details>}
    {(error || status?.error) && <p className="sp-modal-warn" role="alert">{error || status?.error}</p>}
  </div>;
}
