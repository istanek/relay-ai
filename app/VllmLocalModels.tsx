"use client";
import { useEffect, useRef, useState } from "react";
import type { LocalModelsPageProps, LocalView } from "./LocalModelsPage";
import type { VllmModel, VllmSettings } from "@/lib/models/vllmTypes";
import styles from "./VllmLocalModels.module.css";
import ModelLibrary from "./ModelLibrary";
import { vllmStartupProgress } from "@/lib/client/vllmStartupProgress";
import { vllmEnvironmentProblem, vllmEnvironmentSummary } from "@/lib/client/vllmEnvironment";
import VllmEngine from "./VllmEngine";
import VllmModelSupport from "./VllmModelSupport";
import type { VllmModelSupport as Support } from "@/lib/models/vllmChannels";

const tabs: [LocalView, string][] = [["installed", "Installed"], ["get", "Get models"], ["advanced", "Advanced"]];
const contextPresets = [8192, 16384, 32768, 65536, 131072, 262144];
type Parsers = Pick<VllmModel, 'toolParser' | 'reasoningParser'>;
/** Fills a model's empty parsers with the recommended ones; parsers already saved stay. */
const withParsers = (config: VllmSettings, id: string, parsers: Parsers): VllmSettings => ({ ...config, models: config.models.map(item => item.id === id
  ? { ...item, toolParser: item.toolParser || parsers.toolParser, reasoningParser: item.reasoningParser || parsers.reasoningParser } : item) });
export default function VllmLocalModels({ view, onView, models, server, busy, failure, running, botName, selected, onLoad, onStop, onRefresh }: LocalModelsPageProps) {
  const [config, setConfig] = useState<VllmSettings | null>(null), [saved, setSaved] = useState("");
  const [customContext, setCustomContext] = useState(false);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [saving, setSaving] = useState(false), [logs, setLogs] = useState("");
  const [logFile, setLogFile] = useState('');
  const [parserSuggestions, setParserSuggestions] = useState<Record<string, Parsers>>({});
  const [support, setSupport] = useState<Record<string, Support>>({});
  const initialized = useRef(false);
  const [entry, setEntry] = useState<Omit<VllmModel, "id">>({ name: "", source: "", toolParser: "", reasoningParser: "", textOnly: true });
  const current = view ?? "installed", changing = Boolean(busy || server?.loading), dirty = Boolean(config && JSON.stringify(config) !== saved);
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const loading = Boolean(server?.loading || (busy && busy !== "stop"));
  const locked = Boolean(running || changing || server?.ours || saving);
  const engineLock = running ? "Finish or stop the running agent task before changing vLLM."
    : changing || server?.ours ? "Stop the managed model above before changing vLLM." : dirty ? "Save or undo the vLLM settings changes first." : "";
  const showCustomContext = customContext || Boolean(config && !contextPresets.includes(config.contextTokens));
  // Advanced folds the environment paths and server details. A new problem with one of them opens the block; after
  // that it stays as the user leaves it, so it neither closes while a path is being typed nor reopens on every poll.
  const environmentProblem = config ? vllmEnvironmentProblem(config, [error, failure]) : "";
  const [environmentOpen, setEnvironmentOpen] = useState(false), [environmentSeen, setEnvironmentSeen] = useState("");
  if (environmentProblem !== environmentSeen) { setEnvironmentSeen(environmentProblem); if (environmentProblem) setEnvironmentOpen(true); }
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await fetch("/api/local-models/vllm", { cache: "no-store", signal: controller.signal }); const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not read vLLM settings.");
        if (controller.signal.aborted) return;
        if (!initialized.current || !dirtyRef.current) { initialized.current = true; setConfig(data.settings); setSaved(JSON.stringify(data.settings)); }
        setLogs(data.log || "");
        setLogFile(data.logFile || ''); setParserSuggestions(data.parserSuggestions || {}); setSupport(data.support || {});
      } catch (caught) { if (!controller.signal.aborted) setError((caught as Error).message); }
      finally { if (!controller.signal.aborted) timer = setTimeout(refresh, server?.loading ? 2500 : 10000); }
    };
    void refresh(); return () => { controller.abort(); clearTimeout(timer); };
  }, [server?.loading]);
  const save = async (value: VllmSettings) => {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/local-models/vllm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not save settings.");
      setConfig(data.settings); setSaved(JSON.stringify(data.settings)); setNotice("Saved. These settings apply to the next Load."); onRefresh(); return true;
    } catch (caught) { setError((caught as Error).message); return false; } finally { setSaving(false); }
  };
  // The engine card switched between the release and the nightly vLLM: the new Python path is already saved.
  const switched = (settings: VllmSettings) => {
    setConfig(settings); setSaved(JSON.stringify(settings)); setSupport({}); setNotice(`Using ${settings.python}. Load a model to start it.`); onRefresh();
  };
  // Switching from a model's hint also applies its recommended parsers: both need the model stopped, and a model
  // served without its tool parser answers every agent request with HTTP 400.
  const switchedFor = async (id: string, settings: VllmSettings) => {
    switched(settings); if (parserSuggestions[id]) await save(withParsers(settings, id, parserSuggestions[id]));
  };
  const change = <K extends keyof VllmSettings>(key: K, value: VllmSettings[K]) => { if (config) setConfig({ ...config, [key]: value }); setNotice(""); };
  const add = async () => {
    if (!config) return;
    if (await save({ ...config, models: [...config.models, { ...entry, id: crypto.randomUUID() }] })) {
      setEntry({ name: "", source: "", toolParser: "", reasoningParser: "", textOnly: true }); onView("installed");
    }
  };
  const status = server?.loading ? `Loading ${server.loading}…` : server?.running ? `Serving ${server.model}` : "No model running";
  const progress = server?.loading ? vllmStartupProgress(logs) : '';
  return <div className={`sp-lm ${styles.root}`}>
    <div className="sp-lm-nav"><div className="sp-lm-tabs" role="tablist" aria-label="Local models views">{tabs.map(([id, title], index) =>
      <button key={id} role="tab" aria-selected={current === id} aria-controls={`vllm-${id}`} id={`vllm-tab-${id}`} tabIndex={current === id ? 0 : -1}
        onClick={() => onView(id)} onKeyDown={event => {
          const offset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          if (offset) { event.preventDefault(); const next = tabs[(index + offset + tabs.length) % tabs.length][0]; onView(next); document.getElementById(`vllm-tab-${next}`)?.focus(); }
        }}>{title}</button>)}</div><span className={styles.badge}>Linux · vLLM</span></div>
    <div className={styles.card} aria-label="vLLM server status">
      <div className={styles.row}><strong role="status">{status}</strong>
        {(server?.ours || loading) && <button onClick={onStop} disabled={running || busy === "stop"}>{loading ? "Cancel loading" : "Stop"}</button>}
      </div>
      <p>{server?.baseUrl}{server?.contextTokens ? ` · ${server.contextTokens.toLocaleString()} tokens` : ""}{server?.slots ? ` · ${server.slots} concurrent sequence${server.slots === 1 ? "" : "s"}` : ""}</p>
      {server?.running && <p>{selected ? `Selected for ${botName}.` : `Choose this connection in the model menu to use it for ${botName}.`}</p>}
      {server?.occupied && !server.ours && <p role="note">This server was started outside Relay. You can use it in chat; stop it in its original launcher before using Load here.</p>}
      {server?.loading && <p>Model initialization can take several minutes. You can cancel loading at any time.</p>}
      {progress && <p role="status">{progress}{/\b0\/\d+/.test(progress) && ' · Preparing the first shard can take several minutes.'}</p>}
      {running && <p>Finish or stop the running agent task before changing its model.</p>}
      {(failure || error) && <p className="sp-modal-warn" role="alert">{error || failure}</p>}
      {notice && <p role="status">{notice}</p>}
      {(logs || logFile) && <details><summary>Server log</summary>{logFile && <p className={styles.path}>Saved on this device: {logFile} (rotated; up to 768 KiB)</p>}<pre className={styles.log}>{logs || 'No server output yet.'}</pre></details>}
    </div>
    <section role="tabpanel" id="vllm-installed" aria-labelledby="vllm-tab-installed" hidden={current !== "installed"}>
      {config && <div className={styles.card}>
        <h3>Context window</h3>
        <p id="vllm-context-help">Choose the context for the next Load. Larger windows need more memory and must be supported by the model.</p>
        {server?.ours && <p>Stop the managed model above before changing the context window.</p>}
        <fieldset disabled={locked} className={styles.fields}>
          <div className={styles.grid}>
            <label>Context preset
              <select value={showCustomContext ? "custom" : String(config.contextTokens)} aria-describedby="vllm-context-help" onChange={e => {
                const custom = e.target.value === "custom"; setCustomContext(custom);
                if (!custom) change("contextTokens", Number(e.target.value));
              }}>
                {contextPresets.map(tokens => <option key={tokens} value={tokens}>
                  {tokens / 1024}k ({tokens.toLocaleString()} tokens)
                </option>)}
                <option value="custom">Custom</option>
              </select>
            </label>
            {showCustomContext && <label>Custom context (tokens)
              <input type="number" min={8192} max={1000000} step={1} value={config.contextTokens} onChange={e => {
                setCustomContext(true); change("contextTokens", Number(e.target.value));
              }} />
            </label>}
          </div>
          {showCustomContext && <p>Enter a whole number from 8,192 to 1,000,000 tokens.</p>}
          <button disabled={!dirty} onClick={() => void save(config)}>{saving ? "Saving…" : "Save vLLM settings"}</button>
        </fieldset>
        {dirty && <p>Unsaved changes. Saving also includes any changes made in Advanced.</p>}
      </div>}
      <div className={styles.row}><h3>Models</h3><button onClick={onRefresh} disabled={changing}>Refresh</button></div>
      {!config && <p>Reading vLLM settings…</p>}
      {config && !config.models.length && <p>Add a local checkpoint or a public Hugging Face model to get started.</p>}
      {config?.models.map(model => <div className={styles.card} key={model.id}>
        <div className={styles.row}><strong>{model.name}</strong><div className={styles.actions}>
          <button disabled={changing || running || dirty || !config.python || Boolean(server?.occupied && !server.ours)} onClick={() => {
            const found = models.find(m => m.file === model.id); if (found) onLoad(found); else { setError("Refresh models before loading."); onRefresh(); }
          }}>{server?.ours && server.model === model.name ? "Reload" : model.source.startsWith("/") ? "Load" : "Download / Load"}</button>
          <button disabled={locked || dirty} onClick={() => void save({ ...config, models: config.models.filter(m => m.id !== model.id) })}>Remove entry</button>
        </div></div>
        <p className={styles.path}>{model.source}</p>
        <p>{model.toolParser ? `Tools: ${model.toolParser}` : "No tool parser configured"}{model.reasoningParser ? ` · Reasoning: ${model.reasoningParser}` : ""}{model.textOnly ? " · Text only" : ""}</p>
        {parserSuggestions[model.id] && <div><p>This checkpoint has recommended parsers for tools and reasoning. Stop the model before applying them, then Load again.</p>
          <button disabled={locked || dirty} onClick={() => void save(withParsers(config, model.id, parserSuggestions[model.id]))}>Use recommended parsers</button></div>}
        {support[model.id] && <VllmModelSupport support={support[model.id]} lockReason={engineLock} onAdvanced={() => onView("advanced")}
          onSettings={settings => void switchedFor(model.id, settings)} />}
      </div>)}
      {models.filter(model => !config?.models.some(entry => entry.id === model.file)).map(model => <div className={styles.card} key={model.file}>
        <div className={styles.row}><strong>{model.name}</strong><button disabled={changing || running || dirty || !config?.python || Boolean(server?.occupied && !server.ours)} onClick={() => onLoad(model)}>Load</button></div>
        <p>{(model.bytes / 1024 ** 3).toFixed(2)} GiB · Downloaded · Safetensors</p><p className={styles.path}>{model.file}</p>
        <button disabled={locked || dirty} onClick={() => { setEntry({ name: model.repo || model.name, source: model.file, toolParser: '', reasoningParser: '', textOnly: true }); onView('get'); requestAnimationFrame(() => document.getElementById('vllm-manual')?.setAttribute('open', '')); }}>Configure parsers</button>
      </div>)}
      <p>Remove entry keeps downloaded files. Public Hugging Face models download into the cache on their first Load.</p>
      {!config?.python && <p>Choose the installed vLLM Python environment in Advanced before loading.</p>}
      {dirty && <p>Save your vLLM settings before loading a model.</p>}
    </section>
    <section role="tabpanel" id="vllm-get" aria-labelledby="vllm-tab-get" hidden={current !== "get"}>
      <details id="vllm-manual"><summary>Add a checkpoint manually or configure parsers</summary>
      <h3>Add a vLLM model</h3><p>Use a complete checkpoint folder containing config.json and model weights, or a public Hugging Face repository. The installed vLLM version must support its architecture and quantization.</p>
      <fieldset disabled={locked || !config} className={styles.fields}>
        <label>Model name<input value={entry.name} onChange={e => setEntry({ ...entry, name: e.target.value })} placeholder="Qwen3.8-27B-NVFP4" /></label>
        <label>Checkpoint folder or Hugging Face repository<input value={entry.source} onChange={e => setEntry({ ...entry, source: e.target.value })} placeholder="/home/user/models/model or owner/repository" /></label>
        <label>Tool parser<input value={entry.toolParser} onChange={e => setEntry({ ...entry, toolParser: e.target.value })} placeholder="For example qwen3_coder" /></label>
        <label>Reasoning parser<input value={entry.reasoningParser} onChange={e => setEntry({ ...entry, reasoningParser: e.target.value })} placeholder="For example qwen3" /></label>
        <label className={styles.check}><input type="checkbox" checked={entry.textOnly} onChange={e => setEntry({ ...entry, textOnly: e.target.checked })} />Text only (do not allocate image/video memory)</label>
        <p>Use the parsers documented for this model by vLLM. Leave a parser empty only if the model does not need that feature. Remote model code is not enabled.</p>
        <button disabled={!entry.name || !entry.source || dirty} onClick={() => void add()}>Save model</button>
      </fieldset>
      </details>
    </section>
    <section role="tabpanel" id="vllm-advanced" aria-labelledby="vllm-tab-advanced" hidden={current !== "advanced"}>
      {current === "advanced" && config?.python && <VllmEngine lockReason={engineLock} onChanged={onRefresh} onSettings={switched} />}
      <h3>vLLM memory and startup</h3><p>Settings are saved on this device and apply on the next Load. Stop the managed model before editing them.</p>
      {config && <fieldset disabled={locked} className={styles.fields}>
        <div className={styles.grid}>
          <label>Context window<input type="number" min={8192} max={1000000} step={1024} value={config.contextTokens} onChange={e => change("contextTokens", Number(e.target.value))} /></label>
          <label>GPU memory fraction<input type="number" min={.1} max={.95} step={.05} value={config.gpuMemoryUtilization} onChange={e => change("gpuMemoryUtilization", Number(e.target.value))} /></label>
          <label>Concurrent sequences<input type="number" min={1} max={16} value={config.maxSequences} onChange={e => change("maxSequences", Number(e.target.value))} /></label>
        </div>
        <p>A larger context and more concurrent sequences need more memory. On unified-memory devices, leave room for the desktop and other applications. These settings do not guarantee that a model will fit.</p>
        <label className={styles.check}><input type="checkbox" checked={config.autoRestore} onChange={e => change("autoRestore", e.target.checked)} />Load the last model when Relay starts</label>
        <details className={styles.environment} open={environmentOpen} onToggle={event => setEnvironmentOpen(event.currentTarget.open)}>
          <summary>Environment and server details<small>{vllmEnvironmentSummary(config)}</small></summary>
          <div className={styles.stack}>
            <p>Set once for this device: where vLLM, CUDA and the compilers are, and how the server listens. This block opens by itself when one
              of these is missing or rejected.</p>
            <label>Python executable
              <input value={config.python} onChange={e => change("python", e.target.value)} placeholder="/home/user/vllm-env/bin/python" /></label>
            <p>Use an existing Python environment with vLLM installed for this GPU. Relay starts and stops it; it does not replace your CUDA or
              Python installation.</p>
            <label>CUDA directory (optional)<input value={config.cudaHome} onChange={e => change("cudaHome", e.target.value)} /></label>
            <label>C compiler (optional)
              <input value={config.cCompiler} onChange={e => change('cCompiler', e.target.value)} placeholder="/usr/bin/gcc-15" /></label>
            <label>C++ compiler (optional)
              <input value={config.cxxCompiler} onChange={e => change('cxxCompiler', e.target.value)} placeholder="/usr/bin/g++-15" /></label>
            <p>Choose an installed compiler pair supported by your CUDA toolkit if the system compiler is too new. These paths apply only to
              Relay's vLLM process; leaving both empty uses system defaults.</p>
            <label>Model cache directory<input value={config.cacheDirectory} onChange={e => change("cacheDirectory", e.target.value)} /></label>
            <div className={styles.grid}>
              <label>Port<input type="number" min={1024} max={65535} value={config.port} onChange={e => change("port", Number(e.target.value))} /></label>
              <label>Batch tokens
                <input type="number" min={256} max={65536} step={256} value={config.batchTokens}
                  onChange={e => change("batchTokens", Number(e.target.value))} /></label>
            </div>
            <label className={styles.check}>
              <input type="checkbox" checked={config.disableAutotune} onChange={e => change("disableAutotune", e.target.checked)} />
              Disable FlashInfer autotuning for faster startup</label>
          </div>
        </details>
        <button disabled={!dirty} onClick={() => void save(config)}>{saving ? "Saving…" : "Save vLLM settings"}</button>
      </fieldset>}
    </section>
    <ModelLibrary managedVllm view={current} onView={onView} installed={models} onDownloaded={onRefresh} windowTokens={config?.contextTokens} />
  </div>;
}
