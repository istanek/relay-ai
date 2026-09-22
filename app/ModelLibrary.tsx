"use client";
import { useEffect, useRef, useState } from "react";
import type { DownloadJob, HubManifest, HubModel, ModelFormat } from "@/lib/modelLibrary";
import type { RuntimeInstall } from "@/lib/nativeRuntime";
import type { ModelFit } from "@/lib/modelFitTypes";
import ModelFitCheck from "./ModelFitCheck";
import ModelRecommendations from "./ModelRecommendations";
import type { ModelRecommendation } from "@/lib/modelRecommendationTypes";
import { isModelWeightFile } from "@/lib/modelFiles";
import styles from "./LocalModels.module.css";

const sizes = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
const runtimes = [
  { id: "llama", label: "llama.cpp · GGUF", format: "gguf", note: "Download a quantization, then Load it below. A missing native llama.cpp server is installed automatically." },
  { id: "ollama", label: "Ollama · GGUF import", format: "gguf", note: "Downloads GGUF files. Import them with Ollama using FROM <file> in a Modelfile, then connect to the Ollama server." },
  { id: "unsloth", label: "Unsloth · GGUF", format: "gguf", note: "Shows Unsloth GGUF models for llama.cpp. Other Unsloth exports can be served through an OpenAI-compatible server." },
  { id: "vllm", label: "vLLM · Safetensors", format: "safetensors", note: "Downloads weights, config and tokenizer. Use a compatible Linux server and add its API in Connections. vLLM does not run natively on Windows." },
  { id: "sglang", label: "SGLang · Safetensors", format: "safetensors", note: "Downloads a model snapshot. Start the server separately and connect using its OpenAI-compatible API." },
  { id: "lmstudio", label: "LM Studio · GGUF", format: "gguf", note: "Import the downloaded GGUF into LM Studio, start its local API server and add the connection." },
] as const;
type Settings = { directory: string; llamaExecutable: string; runtimeInstalled: boolean; tokenConfigured: boolean; native: { platform: string; arch: string; automatic: boolean; install: RuntimeInstall } };
export default function ModelLibrary({ onDownloaded, disabled = false }: { onDownloaded: () => void; disabled?: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null), [jobs, setJobs] = useState<DownloadJob[]>([]), [external, setExternal] = useState<{ file: string; name: string; bytes: number; hidden?: boolean }[]>([]);
  const [query, setQuery] = useState(""), [runtime, setRuntime] = useState("llama"), [results, setResults] = useState<HubModel[]>([]), [manifest, setManifest] = useState<HubManifest | null>(null), [file, setFile] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false), [filesOnly, setFilesOnly] = useState(false);
  const [fit, setFit] = useState<{ key: string; assessment: ModelFit } | null>(null), [riskAccepted, setRiskAccepted] = useState("");
  const fitKey = JSON.stringify([manifest?.repo, manifest?.revision, runtime, file, filesOnly]);
  const assessment = fit?.key === fitKey ? fit.assessment : null;
  const [resultsOpen, setResultsOpen] = useState(false), [hasSearched, setHasSearched] = useState(false), [searching, setSearching] = useState(false), [searchError, setSearchError] = useState("");
  const queryInput = useRef<HTMLInputElement>(null);
  const hubBrowser = useRef<HTMLDetailsElement>(null);
  const lastExe = useRef("");
  const [mutating, setMutating] = useState(false), [error, setError] = useState(""), [exe, setExe] = useState(""), [token, setToken] = useState(""), [saved, setSaved] = useState("");
  const searchController = useRef<AbortController | null>(null), callback = useRef(onDownloaded), finished = useRef(new Set<string>());
  const selected = runtimes.find(item => item.id === runtime)!;
  const busy = mutating || searching;
  const pickFile = (value: string) => { setFit(null); setRiskAccepted(""); setFile(value); };
  const resetSearch = () => { searchController.current?.abort(); searchController.current = null; setSearching(false); setSearchError(""); setResults([]); setManifest(null); pickFile(""); setHasSearched(false); setResultsOpen(false); };
  const changeQuery = (value: string) => { setQuery(value); resetSearch(); };
  const selectRuntime = (value: string) => { resetSearch(); setRuntime(value); setFilesOnly(false); };
  const chooseRecommendation = (model: ModelRecommendation) => {
    if (!model.manifest || busy) return;
    resetSearch(); setRuntime("llama"); setFilesOnly(false); setQuery(model.repo); setManifest(model.manifest); pickFile(model.file); setHasSearched(true); setResultsOpen(true);
    if (hubBrowser.current) { hubBrowser.current.open = true; hubBrowser.current.scrollIntoView({ block: "start" }); }
  };
  useEffect(() => { callback.current = onDownloaded; }, [onDownloaded]);
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await fetch("/api/model-library", { signal: controller.signal, cache: "no-store" }); const data = await response.json(); if (!response.ok) throw new Error(data.error);
        setSettings(data.settings); setExe(value => !value || value === lastExe.current ? data.settings.llamaExecutable : value); lastExe.current = data.settings.llamaExecutable; setJobs(data.downloads); setExternal(data.externalModels);
        for (const job of data.downloads as DownloadJob[]) if (job.status === "completed" && !finished.current.has(job.id)) { finished.current.add(job.id); callback.current(); }
      } catch (error) { if (!controller.signal.aborted) setError((error as Error).message); }
      finally { if (!controller.signal.aborted) timer = setTimeout(refresh, 1500); }
    };
    void refresh(); return () => { controller.abort(); searchController.current?.abort(); clearTimeout(timer); };
  }, []);
  const post = async (body: object) => {
    setMutating(true); setError(""); setSaved("");
    try { const response = await fetch("/api/model-library", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const data = await response.json(); if (!response.ok) { if (data.assessment) { setFit({ key: fitKey, assessment: data.assessment }); setRiskAccepted(""); } throw new Error(data.error); } if (data.job) setJobs(values => [data.job, ...values]); if (data.settings) { setSettings(data.settings); setToken(""); setSaved("Saved"); } if (data.native) setSettings(value => value ? { ...value, native: data.native } : value); }
    catch (error) { setError((error as Error).message); } finally { callback.current(); setMutating(false); }
  };
  const browse = async (repo?: string) => {
    if (mutating || (!repo && !query.trim())) return;
    searchController.current?.abort(); const controller = new AbortController(); searchController.current = controller;
    setSearching(true); setSearchError(""); setManifest(null); pickFile(""); setHasSearched(true); setResultsOpen(true);
    try {
      const q = repo ? new URLSearchParams({ repo }) : new URLSearchParams({ search: query.trim(), format: selected.format, ...(runtime === "unsloth" ? { author: "unsloth" } : {}) });
      const response = await fetch(`/api/model-library?${q}`, { signal: controller.signal }); const data = await response.json(); if (!response.ok) throw new Error(data.error);
      if (controller.signal.aborted || searchController.current !== controller) return;
      if (repo) setManifest(data); else setResults(data.models);
    } catch (error) { if (!controller.signal.aborted) setSearchError((error as Error).message); } finally { if (!controller.signal.aborted && searchController.current === controller) setSearching(false); }
  };
  const activeJobs = jobs.filter(job => job.status === "downloading"), history = jobs.filter(job => job.status !== "downloading");
  const active = activeJobs.length > 0, managedRuntime = runtime === "llama" || runtime === "unsloth";
  const install = settings?.native?.install;
  const installing = Boolean(install && ["checking", "downloading", "extracting", "verifying"].includes(install.phase));
  const host = settings?.native ? `${settings.native.platform === "win32" ? "Windows" : settings.native.platform} ${settings.native.arch.toUpperCase()}` : "this device";
  const canPrepare = managedRuntime && Boolean(settings?.runtimeInstalled || settings?.native?.automatic);
  const runtimeTitle = managedRuntime ? `Native llama.cpp · ${host}` : `${selected.label.split(" · ")[0]} · separate server`;
  const runtimeNote = managedRuntime ? settings?.runtimeInstalled ? "Your existing llama.cpp server will be reused. Choose Load below to start a downloaded model." : canPrepare ? "The official server and required runtime libraries install in the agent folder before model files download. NVIDIA GPUs use a compatible CUDA build; other devices use CPU. Choose Load below when ready." : "Choose an existing llama-server executable in Runtime & Hugging Face access." : runtime === "vllm" || runtime === "sglang" ? "Automatic native Windows setup is unavailable. Use llama.cpp / Unsloth GGUF on this PC, or connect a separately managed compatible server. Downloading weights does not install that server." : "Install the server separately, import the GGUF there, then add its API in Connections. Choose llama.cpp instead for automatic native setup.";
  const requirements = <div className="sp-runtime-requirement" role="note" aria-label="Runtime requirements"><strong>{runtimeTitle}</strong><p>{runtimeNote}</p>{(!canPrepare || !managedRuntime) && <button type="button" onClick={() => selectRuntime("llama")}>Use native llama.cpp</button>}</div>;
  return <section className="sp-model-library" aria-label="Model library">
    <p className="sp-modal-note">Models stay in the agent's own library.</p><code className="sp-library-path">{settings?.directory || "Loading…"}</code>
    <div className="sp-runtime-summary"><span><strong>{host}</strong><small>{settings?.runtimeInstalled ? "llama.cpp executable found" : "Native llama.cpp installs when needed"}</small></span>{settings?.native?.automatic && !settings.runtimeInstalled && !installing && <button type="button" disabled={disabled || busy || active} onClick={() => void post({ action: "install-runtime" })}>Set up native runtime</button>}</div>
    {install && install.phase !== "idle" && <div className="sp-runtime-requirement" role="status" aria-label="Runtime installation"><strong>{install.message}</strong>{installing && <><progress {...(install.total && install.phase === "downloading" ? { max: install.total, value: install.downloaded } : {})} />{install.total > 0 && <small>{sizes(install.downloaded)} / {sizes(install.total)}</small>}<button type="button" onClick={() => void post({ action: "cancel-runtime" })}>Cancel setup</button></>}</div>}
    <details className="sp-advanced"><summary>Runtime & Hugging Face access</summary>
      <label className="sp-agent-field"><span>llama-server executable</span><input aria-label="llama-server executable" value={exe} onChange={event => setExe(event.target.value)} /></label>
      {settings && !settings.runtimeInstalled && <p className="sp-modal-note">Leave the default path for automatic native setup, or choose your own installed build.</p>}
      <button type="button" disabled={disabled || busy || !exe} onClick={() => void post({ action: "settings", llamaExecutable: exe })}>Save runtime path</button>
      <label className="sp-agent-field"><span>Hugging Face read token (optional)</span><input type="password" autoComplete="new-password" value={token} placeholder={settings?.tokenConfigured ? "Saved token" : "For private or gated models"} onChange={event => setToken(event.target.value)} /></label>
      <div className="sp-library-actions"><button type="button" disabled={busy || !token} onClick={() => void post({ action: "settings", token })}>Save token</button>{settings?.tokenConfigured && <button type="button" disabled={busy} onClick={() => void post({ action: "settings", removeToken: true })}>Remove token</button>}<span role="status">{saved}</span></div>
    </details>
    <ModelRecommendations disabled={busy || active || installing} onChoose={chooseRecommendation} />
    <details ref={hubBrowser} className="sp-hub-browser"><summary>Find & download from Hugging Face</summary>
      <div className="sp-hub-format-filter" role="group" aria-label="Hugging Face format filter">
        <button type="button" aria-pressed={selected.format === "gguf"} onClick={() => selectRuntime("llama")}>For llama.cpp · GGUF</button>
        <button type="button" aria-pressed={selected.format === "safetensors"} onClick={() => selectRuntime("vllm")}>Other servers · Safetensors</button>
      </div>
      <p className="sp-modal-note">{selected.format === "gguf" ? "Search is limited to the GGUF catalog used by llama.cpp. Individual architectures and quantizations still need a compatible llama.cpp build." : "Safetensors needs a separate compatible server. These files cannot be loaded by the app's llama.cpp server."}</p>
      <label className="sp-agent-field"><span>Inference server / format</span><select aria-label="Model runtime" value={runtime} onChange={event => selectRuntime(event.target.value)}>{runtimes.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <p className="sp-modal-note">{selected.note} Format is a filter; check the model's hardware and architecture requirements before downloading.</p>
      {!manifest && requirements}
      <div className="sp-library-search"><input ref={queryInput} aria-label="Search Hugging Face" placeholder="Model name or owner/repository" value={query} onChange={event => changeQuery(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void browse(); } }} /><button type="button" disabled={busy || !query.trim()} onClick={() => void browse()}>{searching ? "Searching…" : "Search"}</button>{query.includes("/") && <button type="button" disabled={busy} onClick={() => void browse(query.trim())}>Open repo</button>}{query && <button type="button" aria-label="Clear Hugging Face search" onClick={() => { changeQuery(""); queryInput.current?.focus(); }}>Clear</button>}</div>
      {hasSearched && <details className="sp-hub-search-results" open={resultsOpen} onToggle={event => setResultsOpen(event.currentTarget.open)}><summary>{searching ? "Searching Hugging Face…" : manifest ? "Repository files" : `Search results (${results.length})`}</summary>
      {searchError ? <p className="sp-modal-warn" role="alert">{searchError}</p> : searching ? <p className="sp-modal-note" role="status">Searching Hugging Face…</p> : manifest ? <div className="sp-hub-files"><div className="sp-library-actions"><strong>{manifest.repo}</strong><a href={`https://huggingface.co/${manifest.repo}`} target="_blank" rel="noreferrer">Model card ↗</a><button type="button" onClick={() => setManifest(null)}>Back</button></div>
        {selected.format === "gguf" && !manifest.files.some(f => isModelWeightFile(f.path)) && <p className="sp-modal-warn" role="status">This repository has no downloadable GGUF model weights. Choose a GGUF variant of the model for llama.cpp.</p>}
        {selected.format === "gguf" ? <label className="sp-agent-field"><span>Quantization / file</span><select aria-label="GGUF file" value={file} onChange={event => pickFile(event.target.value)}><option value="">Select a GGUF variant</option>{manifest.files.filter(f => isModelWeightFile(f.path) && Number(f.path.match(/-(\d+)-of-\d+\.gguf$/i)?.[1] || 1) === 1).map(f => <option key={f.path} value={f.path}>{f.path} · {sizes(f.bytes)}</option>)}</select></label> : <p>{manifest.files.filter(f => /\.safetensors$/i.test(f.path)).length} weight files plus config and tokenizer</p>}
        <p className="sp-modal-note">Revision {manifest.revision.slice(0,12)}</p>
        {requirements}
        <label className="sp-files-only"><input type="checkbox" checked={filesOnly} onChange={event => { setFit(null); setRiskAccepted(""); setFilesOnly(event.target.checked); }} />Download files only — I will manage the server separately</label>
        {(selected.format === "safetensors" || !!file) && <ModelFitCheck key={fitKey} repo={manifest.repo} revision={manifest.revision} format={selected.format} file={file} fit={assessment} onResult={result => { setFit(result ? { key: fitKey, assessment: result } : null); setRiskAccepted(""); }} onVariant={pickFile} />}
        {selected.format === "gguf" && assessment && <div className={styles.downloadPackage} role="note" aria-label="Image support in download">
          <strong>{assessment.imageComponent ? "Image component included" : "No image component selected"}</strong>
          {assessment.imageComponent ? <><p>{assessment.imageComponent.file} · {sizes(assessment.imageComponent.bytes)}</p><p>Total download: {sizes(assessment.downloadBytes)} including model weights and the image component.</p><small>After loading, the running server confirms whether images are supported.</small></>
            : <p>Image input has not been verified for this download.</p>}
        </div>}
        {assessment?.status === "not-recommended" && assessment.diskEnough !== false && <label className="sp-files-only"><input type="checkbox" checked={riskAccepted === fitKey} onChange={event => setRiskAccepted(event.target.checked ? fitKey : "")} />I understand this model is not recommended here. Download anyway (for another computer or manual configuration).</label>}
        <button type="button" disabled={disabled || busy || active || installing || !assessment || assessment.diskEnough === false || (assessment.status === "not-recommended" && riskAccepted !== fitKey) || (!filesOnly && !canPrepare) || (selected.format === "gguf" && !file)} onClick={() => void post({ action: "download", repo: manifest.repo, revision: manifest.revision, format: selected.format as ModelFormat, file, runtime, autoSetup: !filesOnly, acknowledgeRisk: riskAccepted === fitKey })}>{filesOnly ? "Download model files" : "Download & prepare"}</button>
      </div> : results.length ? <ul className="sp-hub-results">{results.map(model => <li key={model.id}><button type="button" disabled={busy} onClick={() => void browse(model.id)}><strong>{model.id}</strong><small>{model.downloads.toLocaleString()} downloads{model.gated ? " · requires access" : ""}</small></button></li>)}</ul> : <p className="sp-modal-note" role="status">No models found. Try another name.</p>}
      </details>}
    </details>
    {!!external.length && <details className="sp-advanced"><summary>Import existing models ({external.length})</summary><p className="sp-modal-note">Original files are preserved for other applications. Hidden models can be restored without downloading them again.</p>{external.map(model => <div className="sp-library-import" key={model.file}><span title={model.file}>{model.name}<small>{sizes(model.bytes)}{model.hidden ? " · Hidden from list" : " · External file"}</small></span>{model.hidden ? <button type="button" disabled={disabled || active || busy} onClick={() => void post({ action: "show-model", file: model.file })}>Show in list</button> : <button type="button" disabled={disabled || active || busy} onClick={() => void post({ action: "import", file: model.file })}>Copy to library</button>}</div>)}</details>}
    {error && <p className="sp-modal-warn" role="alert">{error}</p>}
    {active && <section className="sp-downloads" aria-label="Active transfers"><h3>Preparing models</h3>{activeJobs.map(job => <div className="sp-download" key={job.id}><strong>{job.kind === "image-support" ? `Image support · ${job.repo}` : job.repo}</strong>{job.phase === "runtime" ? <small>Setting up native runtime before downloading model files…</small> : <><small>{sizes(job.downloaded)} / {sizes(job.total)}</small><progress max={Math.max(job.total,1)} value={job.downloaded} /><span>{job.file}</span></>}<button type="button" onClick={() => void post({ action: "cancel", id: job.id })}>Cancel download</button></div>)}</section>}
    {!!history.length && <details className="sp-transfer-history" open={historyOpen} onToggle={event => setHistoryOpen(event.currentTarget.open)}><summary>Transfer history ({history.length})</summary>
      <p className="sp-modal-note">Past transfers. Completed means files were saved; server requirements are shown in Downloaded models below.</p>
      <ul>{history.map(job => <li key={job.id}><details><summary><span className="sp-transfer-name">{job.kind === "image-support" ? `Image support · ${job.repo}` : job.repo}</span><span className="sp-transfer-status" data-status={job.status}>{job.status === "completed" ? "Completed" : job.status === "failed" ? "Failed" : job.status === "interrupted" ? "Interrupted" : "Cancelled"}</span><span className="sp-transfer-size">{sizes(job.status === "completed" ? job.total : job.downloaded)}</span></summary>
        <small>{new Date(job.created).toLocaleString()}</small><code>{job.status === "completed" ? job.destination : job.error}</code>
      </details></li>)}</ul>
    </details>}
  </section>;
}
