"use client";
import { useSectionDraft } from "./SettingsDrafts";
import { followSaved, reportSettingsStep } from "@/lib/client/settingsDraft";
import { useEffect, useRef, useState } from "react";
import type { DownloadJob, HubManifest, HubModel, ModelFormat } from "@/lib/models/modelLibrary";
import type { RuntimeInstall } from "@/lib/models/nativeRuntime";
import type { ModelFit } from "@/lib/models/modelFitTypes";
import type { OfflineModel } from "@/lib/models/offlineModels";
import ModelFitCheck from "./ModelFitCheck";
import ModelRecommendations from "./ModelRecommendations";
import type { ModelRecommendation } from "@/lib/models/modelRecommendationTypes";
import { isModelWeightFile } from "@/lib/models/modelFiles";
import styles from "./LocalModels.module.css";

const sizes = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
const runtimes = [
  { id: "llama", label: "llama.cpp in this app", format: "gguf", note: "Downloads a quantization you load from Installed. A missing native llama.cpp server installs automatically." },
  { id: "unsloth", label: "Unsloth GGUF · llama.cpp in this app", format: "gguf", note: "Searches Unsloth's GGUF builds; they load with llama.cpp in this app from Installed." },
  { id: "ollama", label: "Ollama · import the GGUF", format: "gguf", note: "Downloads GGUF files. Import them with Ollama using FROM <file> in a Modelfile, then connect to the Ollama server in Connections." },
  { id: "lmstudio", label: "LM Studio · import the GGUF", format: "gguf", note: "Import the downloaded GGUF into LM Studio, start its local API server and add it in Connections." },
  { id: "vllm", label: "vLLM · separate server", format: "safetensors", note: "Downloads weights, config and tokenizer. Use a compatible Linux server and add its API in Connections. vLLM does not run natively on Windows." },
  { id: "sglang", label: "SGLang · separate server", format: "safetensors", note: "Downloads a model snapshot. Start the server separately and connect using its OpenAI-compatible API." },
] as const;
type Settings = { directory: string; llamaExecutable: string; runtimeInstalled: boolean; tokenConfigured: boolean; native: { platform: string; arch: string; automatic: boolean; install: RuntimeInstall } };
type View = "installed" | "get" | "advanced";
/** What the Local models tab row shows about this library: transfer progress and files to import. */
export type LibrarySummary = { active: boolean; progress: number | null; external: number };
type Review = { repo: string; name: string; manifest: HubManifest | null; loading: boolean; error: string };
type Outcome = { id: string; repo: string; file: string; destination: string; status: DownloadJob["status"]; error: string };
type Place = "get" | "review" | "advanced";
const SETTING_UP = ["checking", "downloading", "extracting", "verifying"];
const fileName = (path: string) => path.split(/[\\/]/).pop() || path;
/** Downloads name their Hugging Face repository; a copy from another app's folder names only its model. */
const fromHub = (repo: string) => /^[\w-]+\/[\w.-]+$/.test(repo);
const normal = (path: string) => path.replaceAll("\\", "/").toLowerCase();
const statusLabel = (status: DownloadJob["status"]) => status === "completed" ? "Completed" : status === "failed" ? "Failed" : status === "interrupted" ? "Interrupted" : status === "cancelled" ? "Cancelled" : "Downloading";

/**
 * Settings > Local models > Get models and Advanced. Get models: transfers and their outcomes,
 * recommendations, Hugging Face search and files already on this computer, with Review as a step in
 * place. Advanced: runtime, Hugging Face token, library folder and transfer history. Both views stay
 * mounted, so switching keeps the search, the review and the polling.
 */

type RuntimeUpdate = { installed: { release: string; backend: string; arch: string; installed: number; managed: boolean; path: string } | null; latest: { release: string; backend: string; published?: string } | null; updatable: boolean;
  /** Why the newest build is not known, when it is not. */
  unknown?: string };

/**
 * Which llama.cpp build is installed, and whether a newer one is out.
 *
 * Until 1.4.0 the engine was downloaded once and never looked at again: the record of which build it was got
 * written beside the binary and read by nothing, so a machine set up months ago stayed there silently. It matters
 * here - reasoning budgets need b10360 or newer - so the build is worth saying out loud.
 *
 * Updating is a button, never automatic: a new llama.cpp build can change how a model answers.
 */
function EngineBuild({ busy, phase, shown, onUpdate }: { busy: boolean; phase?: string; shown: boolean; onUpdate: () => void }) {
  const [state, setState] = useState<RuntimeUpdate | null>(null), [asked, setAsked] = useState(0), [checking, setChecking] = useState(false);
  // The last Check again whose read has answered: only the read that button asked for goes to GitHub at once.
  const answered = useRef(0);
  // Read again when a setup ends: this line said b10360 and "not installed by this app" while the strip above it
  // already said Ready, because it only ever read once. Reported after a successful install, with the old path
  // still in the field below - which is worse than stale text, because saving that field would switch back.
  // Read again each time Local models is shown, too: Settings keeps the section mounted behind the others, where
  // main mounted it anew, and a hand-placed engine reports its build only once the local model has started. Hidden,
  // the line does not read; what changed meanwhile is read on return.
  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController();
    // Check again asks GitHub at once; otherwise a read that just failed stands for a minute.
    fetch(`/api/model-library?runtime=1${asked > answered.current ? "&fresh=1" : ""}`, { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (data) setState(data); })
      .catch(() => { /* Offline, or a hand-picked server with no record: the line simply does not appear. */ })
      // The same answer twice looks like a button that does nothing: the button says that it is asking.
      .finally(() => { if (!controller.signal.aborted) { answered.current = asked; setChecking(false); } });
    return () => controller.abort();
  }, [phase, asked, shown]);
  if (!state?.installed) return null;
  const { installed, latest, updatable, unknown } = state;
  const build = installed.release || "build unknown";
  // Dates, not a verdict. Upstream ships several builds a day, so "up to date" is a claim with a shelf life of
  // hours - reported as "the engine looks old" the morning after an install that was current when it ran.
  const day = (value?: string | number) => { if (!value) return ""; const when = new Date(value); return Number.isNaN(when.getTime()) ? "" : when.toLocaleDateString(undefined, { day: "numeric", month: "short" }); };
  const since = day(installed.installed || undefined), newest = latest ? `${latest.release}${day(latest.published) ? `, ${day(latest.published)}` : ""}` : "";
  // A hand-placed llama-server is not this app's folder to replace: it can be identified and compared, and the
  // offer is to install the managed runtime beside it, never to overwrite what someone put there themselves.
  if (!installed.managed) return <p className="sp-modal-note">Engine {build}{installed.release ? "" : " · it has not reported one yet; start the local model"} · not installed by this app ({installed.path})
    {latest && <> · newest is {latest.release}</>}
    <small className="sp-engine-note">Updating this one is yours to do, where you put it. <button type="button" className="sp-lm-link" disabled={busy} onClick={onUpdate}>Install the managed runtime instead</button> downloads a verified build into this app&apos;s own folder and switches to it; your folder is left alone, and from then on updates are a button here.</small></p>;
  return <p className="sp-modal-note">Engine {build}{installed.backend ? ` · ${installed.backend}` : ""}
    {since ? ` · installed ${since}` : ""}
    {latest ? updatable
      ? <> · <strong>newest is {newest}</strong> <button type="button" className="sp-lm-link" disabled={busy} onClick={onUpdate}>Update the engine</button><small className="sp-engine-note">The new build installs beside this one and is used after the local model is restarted. A failed update leaves the working engine untouched. Upstream publishes several builds a day, so a gap of a few is normal and not a reason on its own.</small></>
      : ` · newest is ${newest}, which is this one`
      : <> · newest build unknown{unknown ? `: ${unknown}` : " offline"}{" "}
        <button type="button" className="sp-lm-link" disabled={busy || checking} onClick={() => { setChecking(true); setAsked(count => count + 1); }}>
          {checking ? "Checking…" : "Check again"}</button></>}</p>;
}

export default function ModelLibrary({ onDownloaded, disabled = false, view = "get", getPressed = 0, onView, installed = [], onLoad,
  loadBlocked = "", onSummary, windowTokens = null, managedVllm = false, shown = true }: {
  onDownloaded: () => void; disabled?: boolean;
  /** Whether Local models is the section shown: Settings keeps it mounted behind the others, and the engine line reads again each time it is shown. */
  shown?: boolean;
  /** The Local models view shown; standalone the library shows Get models. "panel" moves focus into a view the clicked control leaves. */
  view?: View; onView?: (view: View, focus?: "panel") => void;
  /** Counts presses of the Get models tab while that view is shown: each closes an open review. */
  getPressed?: number;
  installed?: OfflineModel[]; onLoad?: (model: OfflineModel) => void;
  /** Why a finished download cannot be loaded now, or "". */
  loadBlocked?: string; onSummary?: (summary: LibrarySummary) => void;
  /** The window a load would ask for: checks made at another window are made again when it changes. */
  windowTokens?: number | null;
  managedVllm?: boolean;
}) {
  const [settings, setSettings] = useState<Settings | null>(null), [jobs, setJobs] = useState<DownloadJob[]>([]), [external, setExternal] = useState<{ file: string; name: string; bytes: number; hidden?: boolean }[]>([]);
  const [query, setQuery] = useState(""), [runtime, setRuntime] = useState(managedVllm ? "vllm" : "llama"), [results, setResults] = useState<HubModel[]>([]), [file, setFile] = useState("");
  const [review, setReview] = useState<Review | null>(null), [filesOnly, setFilesOnly] = useState(false), [allHistory, setAllHistory] = useState(false);
  const [fit, setFit] = useState<{ key: string; assessment: ModelFit } | null>(null), [riskAccepted, setRiskAccepted] = useState("");
  const [fitError, setFitError] = useState<{ key: string; message: string } | null>(null);
  const manifest = review?.manifest ?? null;
  // Counts changes of a known window only, so the first read of the window does not repeat a check already made with it.
  const [windowEpoch, setWindowEpoch] = useState(0), knownWindow = useRef<number | null>(null);
  useEffect(() => {
    if (windowTokens === null) return;
    if (knownWindow.current !== null && knownWindow.current !== windowTokens) setWindowEpoch(value => value + 1);
    knownWindow.current = windowTokens;
  }, [windowTokens]);
  const fitKey = JSON.stringify([manifest?.repo, manifest?.revision, runtime, file, filesOnly, windowEpoch]);
  const assessment = fit?.key === fitKey ? fit.assessment : null;
  const [hasSearched, setHasSearched] = useState(false), [searching, setSearching] = useState(false), [searchError, setSearchError] = useState("");
  const [outcomes, setOutcomes] = useState<Outcome[]>([]), [getOpened, setGetOpened] = useState(view === "get");
  const queryInput = useRef<HTMLInputElement>(null), panel = useRef<HTMLElement>(null), reviewHeading = useRef<HTMLHeadingElement>(null), opener = useRef<HTMLElement | null>(null);
  const kick = useRef<() => void>(() => {}), posting = useRef(false);
  const [mutating, setMutating] = useState(false), [error, setError] = useState<{ text: string; at: Place | "all" } | null>(null);
  const [token, setToken] = useState(""), [saved, setSaved] = useState("");
  // The llama-server path as its field shows it, with the path the server last reported: the field follows that one
  // (followSaved) until the user types a path of their own, and only a typed path is the unsaved draft.
  const [runtimePath, setRuntimePath] = useState({ text: "", saved: "" }), exe = runtimePath.text;
  const setExe = (text: string) => setRuntimePath(field => ({ ...field, text }));
  const searchController = useRef<AbortController | null>(null), repoController = useRef<AbortController | null>(null), callback = useRef(onDownloaded), finished = useRef(new Set<string>());
  const selected = runtimes.find(item => item.id === runtime)!;
  const busy = mutating || searching;
  const pickFile = (value: string) => { setFit(null); setRiskAccepted(""); setFile(value); };
  const resetSearch = () => { searchController.current?.abort(); searchController.current = null; setSearching(false); setSearchError(""); setResults([]); setHasSearched(false); };
  const changeQuery = (value: string) => { setQuery(value); resetSearch(); };
  const selectRuntime = (value: string) => { resetSearch(); setRuntime(value); setFilesOnly(false); };
  // Review is a step in place: the browse content stays mounted (hidden) for Back, and the step starts in view.
  const startReview = (next: Review) => {
    opener.current = document.activeElement as HTMLElement | null;
    setReview(next); setFilesOnly(false); pickFile("");
    requestAnimationFrame(() => { panel.current?.scrollIntoView({ block: "start" }); reviewHeading.current?.focus({ preventScroll: true }); });
  };
  const closeReview = (started = false) => {
    repoController.current?.abort(); repoController.current = null; setReview(null); pickFile("");
    requestAnimationFrame(() => {
      const back = opener.current;
      if (!started && back?.isConnected && !back.closest("[hidden]")) back.focus();
      else { panel.current?.scrollIntoView({ block: "start" }); panel.current?.focus({ preventScroll: true }); }
    });
  };
  // The Get models tab pressed while its review is open goes back to the list, like the button above the review.
  const pressed = useRef(getPressed), leaveReview = useRef(closeReview); leaveReview.current = closeReview;
  const reviewing = review !== null;
  useEffect(() => {
    if (pressed.current === getPressed) return;
    pressed.current = getPressed;
    if (reviewing) leaveReview.current();
  }, [getPressed, reviewing]);
  const chooseRecommendation = (model: ModelRecommendation) => {
    if (!model.manifest || mutating) return;
    if (selected.format !== "gguf") resetSearch();
    setRuntime("llama"); startReview({ repo: model.repo, name: model.name, manifest: model.manifest, loading: false, error: "" }); pickFile(model.file);
  };
  const openRepo = async (repo: string, pinned = "") => {
    if (mutating) return;
    repoController.current?.abort(); const controller = new AbortController(); repoController.current = controller;
    startReview({ repo, name: repo, manifest: null, loading: true, error: "" });
    try {
      const response = await fetch(`/api/model-library?${new URLSearchParams({ repo })}`, { signal: controller.signal }); const data = await response.json(); if (!response.ok) throw new Error(data.error);
      if (controller.signal.aborted || repoController.current !== controller) return;
      setReview(current => current?.repo === repo ? { ...current, manifest: data, loading: false } : current);
      if (pinned && (data as HubManifest).files.some(item => item.path === pinned)) pickFile(pinned);
    } catch (caught) { if (!controller.signal.aborted) setReview(current => current?.repo === repo ? { ...current, loading: false, error: (caught as Error).message } : current); }
  };
  // Download again: the same repository and file, reviewed afresh (revision, fit and disk are checked again).
  const retry = (job: { repo: string; file: string }) => {
    const weights = /\.gguf$/i.test(job.file);
    if (weights !== (selected.format === "gguf")) selectRuntime(weights ? "llama" : "vllm");
    // A split download records the shard it stopped in; the file choice names the first one.
    const first = weights ? job.file.replace(/-(\d+)-of-(\d+)(\.gguf)$/i, (_match, shard: string, of: string, extension: string) => `-${"1".padStart(shard.length, "0")}-of-${of}${extension}`) : "";
    onView?.("get"); void openRepo(job.repo, first);
  };
  useEffect(() => { callback.current = onDownloaded; }, [onDownloaded]);
  useEffect(() => { if (view === "get") setGetOpened(true); }, [view]);
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined, inFlight = false, again = false, first = true;
    const refresh = async () => {
      if (inFlight) { again = true; return; }
      inFlight = true; clearTimeout(timer);
      let delay = 10000;
      try {
        const response = await fetch("/api/model-library", { signal: controller.signal, cache: "no-store" }); const data = await response.json(); if (!response.ok) throw new Error(data.error);
        setSettings(data.settings); setRuntimePath(field => followSaved(field, data.settings.llamaExecutable));
        setJobs(data.downloads); setExternal(data.externalModels);
        setError(current => current?.at === "all" ? null : current);
        const ended: Outcome[] = [];
        for (const job of data.downloads as DownloadJob[]) {
          // A download that goes on keeps its id, so its next end is news again.
          if (job.status === "downloading") { delay = 1500; finished.current.delete(job.id); continue; }
          if (finished.current.has(job.id)) continue;
          finished.current.add(job.id);
          // Transfers that ended before this page opened are history: opening it no longer rescans once per finished job.
          if (first) continue;
          if (job.status === "completed") callback.current();
          if (job.kind !== "image-support" && job.status !== "cancelled" && !job.resumable) ended.push({ id: job.id, repo: job.repo, file: job.file, destination: job.destination, status: job.status, error: job.error });
        }
        if (ended.length) setOutcomes(current => [...ended, ...current].slice(0, 3));
        if (SETTING_UP.includes(data.settings?.native?.install?.phase)) delay = 1500;
        first = false;
      } catch (caught) { if (!controller.signal.aborted) { setError({ text: (caught as Error).message, at: "all" }); delay = 5000; } }
      finally {
        inFlight = false;
        // Fast polling only while something transfers or installs; idle, a slow check still notices outside changes.
        if (!controller.signal.aborted) { if (again) { again = false; void refresh(); } else timer = setTimeout(refresh, delay); }
      }
    };
    kick.current = () => void refresh();
    void refresh();
    return () => { controller.abort(); searchController.current?.abort(); repoController.current?.abort(); clearTimeout(timer); };
  }, []);
  const post = async (body: Record<string, unknown>, at: Place) => {
    posting.current = true; setMutating(true); setError(null); setSaved("");
    try {
      const response = await fetch("/api/model-library", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const data = await response.json();
      if (!response.ok) { if (data.assessment) { setFit({ key: fitKey, assessment: data.assessment }); setRiskAccepted(""); } throw new Error(data.error); }
      if (data.job) setJobs(values => [data.job, ...values.filter(job => job.id !== data.job.id)]);
      if (data.settings) {
        reportSettingsStep(data); setSettings(data.settings);
        if (body.token || body.removeToken) { setToken(""); setSaved(body.removeToken ? "Token removed." : "Token saved."); }
        if (body.llamaExecutable) setRuntimePath({ text: data.settings.llamaExecutable, saved: data.settings.llamaExecutable });
      }
      if (data.native) setSettings(value => value ? { ...value, native: data.native } : value);
      return data;
    } catch (caught) { setError({ text: (caught as Error).message, at }); return null; }
    finally {
      // Only these change what Installed lists; a transfer reports its own completion.
      if (body.action === "import" || body.action === "show-model") callback.current();
      posting.current = false; setMutating(false); kick.current();
    }
  };
  // Save all saves one draft after the other, and the second one's save runs before React has rendered the end of the
  // first: asked from mutating, it refused itself. The ref says at once whether a request is under way.
  const free = () => !posting.current && !searching;
  useSectionDraft("local", "Hugging Face token", Boolean(token),
    async () => free() && Boolean(await post({ action: "settings", token }, "advanced")), () => onView?.("advanced"));
  useSectionDraft("local", "Local runtime path", Boolean(!managedVllm && settings && exe !== runtimePath.saved),
    async () => !disabled && free() && Boolean(exe) && Boolean(await post({ action: "settings", llamaExecutable: exe }, "advanced")),
    () => onView?.("advanced"));
  const search = async () => {
    if (mutating || !query.trim()) return;
    searchController.current?.abort(); const controller = new AbortController(); searchController.current = controller;
    setSearching(true); setSearchError(""); setResults([]); setHasSearched(true);
    try {
      const q = new URLSearchParams({ search: query.trim(), format: selected.format, ...(runtime === "unsloth" ? { author: "unsloth" } : {}) });
      const response = await fetch(`/api/model-library?${q}`, { signal: controller.signal }); const data = await response.json(); if (!response.ok) throw new Error(data.error);
      if (controller.signal.aborted || searchController.current !== controller) return;
      setResults(data.models);
    } catch (caught) { if (!controller.signal.aborted) setSearchError((caught as Error).message); } finally { if (!controller.signal.aborted && searchController.current === controller) setSearching(false); }
  };
  const download = async () => {
    if (!manifest) return;
    const data = await post({ action: "download", repo: manifest.repo, revision: manifest.revision, format: selected.format as ModelFormat, file, runtime, autoSetup: !managedVllm && !filesOnly, acknowledgeRisk: riskAccepted === fitKey }, "review");
    if (data?.job) closeReview(true);
  };
  const activeJobs = jobs.filter(job => job.status === "downloading"), history = jobs.filter(job => job.status !== "downloading");
  // Downloads that ended early and can go on: shown where a running one is, also after Relay was started again.
  const kept = history.filter(job => job.resumable);
  const active = activeJobs.length > 0, managedRuntime = runtime === "llama" || runtime === "unsloth", gguf = selected.format === "gguf";
  const install = settings?.native?.install;
  const installing = Boolean(install && SETTING_UP.includes(install.phase));
  const host = settings?.native ? `${settings.native.platform === "win32" ? "Windows" : settings.native.platform} ${settings.native.arch.toUpperCase()}` : "this device";
  const canPrepare = managedRuntime && Boolean(settings?.runtimeInstalled || settings?.native?.automatic);
  const measured = activeJobs.filter(job => job.phase !== "runtime" && job.total > 0), total = measured.reduce((sum, job) => sum + job.total, 0);
  const progress = total ? Math.round(100 * measured.reduce((sum, job) => sum + job.downloaded, 0) / total) / 100 : installing && install!.total ? Math.round(100 * install!.downloaded / install!.total) / 100 : null;
  const summaryCallback = useRef(onSummary); summaryCallback.current = onSummary;
  useEffect(() => { summaryCallback.current?.({ active: active || installing, progress, external: external.length }); }, [active, installing, progress, external.length]);
  const installedFiles = new Set(installed.filter(model => model.format !== "safetensors").map(model => fileName(model.file).toLowerCase()));
  const downloading = new Map(activeJobs.filter(job => job.kind !== "image-support" && job.file).map(job => [fileName(job.file).toLowerCase(), job.total ? job.downloaded / job.total : null]));
  const installedRepo = (repo: string) => installed.some(model => model.repo === repo || normal(model.file).includes(`/${repo.toLowerCase()}/`));
  const readyModel = (outcome: Outcome) => outcome.destination ? installed.find(model => model.format !== "safetensors" && normal(model.file).startsWith(`${normal(outcome.destination)}/`)) : undefined;
  // Dismissing removes the focused button, so focus stays in Get models rather than falling to the page.
  const dismiss = (id: string, refocus = false) => { setOutcomes(current => current.filter(item => item.id !== id)); if (refocus) requestAnimationFrame(() => panel.current?.focus({ preventScroll: true })); };
  // Pause, Cancel, Continue and Remove take their own button away as well.
  const transfer = async (action: "pause" | "cancel" | "resume" | "discard", id: string) => { if (await post({ action, id }, "get")) panel.current?.focus({ preventScroll: true }); };
  // Shown in the Get models strip and in the Runtime card; a failed Cancel reports in the view it was clicked in.
  const installStatus = (at: Place) => install && install.phase !== "idle" && <div className="sp-runtime-requirement" role="status" aria-label="Runtime installation"><strong>{install.message}</strong>{installing && <><progress {...(install.total && install.phase === "downloading" ? { max: install.total, value: install.downloaded } : {})} /><div className="sp-runtime-progress-actions">{install.total > 0 && <small aria-live="off">{sizes(install.downloaded)} / {sizes(install.total)}</small>}<button type="button" onClick={() => void post({ action: "cancel-runtime" }, at)}>Cancel setup</button></div></>}</div>;
  // A failed action reports beside its controls; a library that cannot be read reports at the top of both views.
  const errorAt = (place: Place) => error && (error.at === place || (error.at === "all" && place !== "review")) && <p className="sp-modal-warn" role="alert">{error.text}</p>;
  const reason = !manifest ? "" : gguf && !file ? "Choose a GGUF file." : !assessment ? (fitError?.key === fitKey && fitError.message ? "Compatibility check failed. See the details above and refresh the check." : "Checking memory and disk space…") : assessment.diskEnough === false ? "Not enough disk space for this download."
    : assessment.status === "not-recommended" && riskAccepted !== fitKey ? assessment.unknownArchitecture ? "Confirm that you want the file although llama.cpp here cannot load it." : "Confirm the memory warning to download anyway." : active ? "Another download is in progress." : installing ? "Runtime setup is in progress."
    : !managedVllm && !filesOnly && !canPrepare ? (managedRuntime ? "Choose a llama-server under Advanced, or download the files only." : "This server runs separately: choose Download files only.")
    : disabled ? "Available when the running chat or model change finishes." : "";
  const tabPanel = (id: View) => onView && !managedVllm ? { role: "tabpanel", id: `sp-lm-panel-${id}`, "aria-labelledby": `sp-lm-tab-${id}`, tabIndex: -1 } : {};
  const historyRows = allHistory ? history : history.slice(0, 6);

  const strip = (installing || install?.phase === "failed" || active || kept.length > 0 || outcomes.length > 0) && <div className="sp-lm-strip">
    {(installing || install?.phase === "failed") && installStatus("get")}
    {active && <section className="sp-downloads" aria-label="Active transfers">{activeJobs.map(job => {
      const share = job.total ? Math.round(100 * job.downloaded / job.total) : 0;
      return <div className="sp-download" key={job.id}>
        <div><strong>{job.kind === "image-support" ? `Image support · ${job.repo}` : `Downloading ${job.file ? fileName(job.file) : job.repo}`}</strong><small role="status">{job.phase === "waiting" ? "The connection was lost. Trying again…"
          : job.phase === "checking" ? "Checking the part that is already here…" : `${job.repo} · appears under Installed when finished`}</small></div>
        {job.phase === "runtime" ? <small>Setting up native runtime before downloading model files…</small>
          : <div className="sp-lm-progress"><span>{sizes(job.downloaded)} of {sizes(job.total)}</span><span>{share}%</span><progress max={Math.max(job.total, 1)} value={job.downloaded} /></div>}
        <div className="sp-download-actions">
          {job.request && job.phase !== "runtime" && job.downloaded > 0
            && <button type="button" onClick={() => void transfer("pause", job.id)}>Pause</button>}
          <button type="button" onClick={() => void transfer("cancel", job.id)}>Cancel download</button>
        </div>
      </div>;
    })}</section>}
    {kept.map(job => {
      const name = job.file ? fileName(job.file) : job.repo;
      return <div className="sp-lm-outcome" key={job.id} role="group" aria-label={`Unfinished download: ${name}`}>
        <div><strong>{name} is not finished</strong><small>{sizes(job.downloaded)} of {sizes(job.total)} is kept. {job.error}</small></div>
        <button type="button" className="sp-lm-primary" disabled={mutating || active || installing} onClick={() => void transfer("resume", job.id)}>Continue</button>
        <button type="button" disabled={mutating} onClick={() => void transfer("discard", job.id)}>Remove</button>
      </div>;
    })}
    {outcomes.map(outcome => {
      const model = outcome.status === "completed" ? readyModel(outcome) : undefined, name = model?.name || fileName(outcome.file || outcome.repo);
      const headline = outcome.status === "completed" ? `${name} is ready` : `${outcome.repo} did not finish`;
      return <div className={outcome.status === "completed" ? "sp-lm-outcome" : "sp-lm-outcome is-failed"} key={outcome.id} role="status">
        <div><strong>{headline}</strong>
          <small>{outcome.status === "completed" ? model ? "Installed · loads with llama.cpp in this app" : "Installed" : outcome.error || statusLabel(outcome.status)}</small></div>
        {outcome.status === "completed" ? model && onLoad
          ? <button type="button" className="sp-lm-primary" disabled={Boolean(loadBlocked)} onClick={() => { dismiss(outcome.id); onLoad(model); onView?.("installed", "panel"); }}>Load now</button>
          : onView && <button type="button" onClick={() => { dismiss(outcome.id); onView("installed", "panel"); }}>Show in Installed</button>
          : fromHub(outcome.repo) && <button type="button" disabled={mutating} onClick={() => { dismiss(outcome.id); retry(outcome); }}>Try again</button>}
        <button type="button" className="sp-lm-dismiss" aria-label={`Dismiss: ${headline}`} onClick={() => dismiss(outcome.id, true)}>×</button>
      </div>;
    })}
  </div>;

  const views = <>
    <section className="sp-lm-panel" aria-label={onView ? undefined : "Model library"} ref={panel} hidden={view !== "get"} {...tabPanel("get")}>
      {strip}
      {errorAt("get")}
      <div className="sp-lm-browse" hidden={Boolean(review)}>
        {/* Reviewing reads only; the review's Download stays gated while another transfer or runtime setup runs. */}
        {getOpened && !managedVllm && <ModelRecommendations disabled={mutating} onChoose={chooseRecommendation} installedFiles={installedFiles} downloading={downloading} onShowInstalled={onView && (() => onView("installed", "panel"))} windowEpoch={windowEpoch} />}
        <section className="sp-lm-search">
          <div className="sp-lm-section-head"><h3>Search Hugging Face</h3><p>Any public model repository. Nothing downloads until you review it.</p></div>
          <div className="sp-lm-search-panel">
            <div className="sp-lm-search-top" hidden={managedVllm}>
              <div className="sp-hub-format-filter" role="group" aria-label="Hugging Face format filter">
                <button type="button" aria-pressed={gguf} onClick={() => { if (!gguf) selectRuntime("llama"); }}>For llama.cpp · GGUF</button>
                <button type="button" aria-pressed={!gguf} onClick={() => { if (gguf) selectRuntime("vllm"); }}>Other servers · Safetensors</button>
              </div>
              <label className="sp-lm-inline-field"><span>Run with</span><select aria-label="Model runtime" value={runtime} onChange={event => selectRuntime(event.target.value)}>{runtimes.filter(item => item.format === selected.format).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
            </div>
            {managedVllm ? <p className="sp-modal-note">Safetensors checkpoints for vLLM. Review the download size, then load from Installed. Your vLLM version and GPU must support the model architecture and quantization.</p> : runtime !== "llama" && <p className="sp-modal-note">{selected.note}{gguf ? "" : " The app's llama.cpp cannot load Safetensors."}</p>}
            <div className="sp-library-search"><input ref={queryInput} aria-label="Search Hugging Face" placeholder="Model name or owner/repository" value={query} onChange={event => changeQuery(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void search(); } }} />
              <button type="button" disabled={busy || !query.trim()} onClick={() => void search()}>{searching ? "Searching…" : "Search"}</button>
              {query.includes("/") && <button type="button" disabled={busy} onClick={() => void openRepo(query.trim())}>Open repo</button>}
              {query && <button type="button" className="sp-lm-quiet" aria-label="Clear Hugging Face search" onClick={() => { changeQuery(""); queryInput.current?.focus(); }}>Clear</button>}</div>
            {hasSearched && <div className="sp-hub-search-results">
              {searchError ? <p className="sp-modal-warn" role="alert">{searchError}</p> : searching ? <p className="sp-modal-note" role="status">Searching Hugging Face…</p>
                : results.length ? <><ul className="sp-hub-results">{results.map(model => <li key={model.id}><button type="button" disabled={mutating} onClick={() => void openRepo(model.id)}>
                  <strong>{model.id}</strong><small>{model.downloads.toLocaleString()} downloads{model.gated ? " · requires access" : ""}</small>
                  {installedRepo(model.id) && <span className="sp-lm-chip is-accent">Installed</span>}<span className="sp-lm-go" aria-hidden="true">Review ›</span></button></li>)}</ul>
                  <p className="sp-lm-results-count">Search results ({results.length})</p></>
                : <p className="sp-modal-note" role="status">No models found. Try another name.</p>}
            </div>}
          </div>
        </section>
        {!managedVllm && !!external.length && <section className="sp-lm-found" aria-labelledby="sp-lm-found-title">
          <div className="sp-lm-section-head"><h3 id="sp-lm-found-title" tabIndex={-1}>Already on this computer <span className="sp-lm-count">{external.length}</span></h3><p>GGUF files found in other apps&apos; folders. Copying keeps the original.</p></div>
          <ul className="sp-lm-found-list">{external.map(model => <li key={model.file}><div><strong>{model.name}</strong><small>{sizes(model.bytes)} · {model.hidden ? "hidden from Installed" : "listed under Installed as an external file"}</small></div>
            {model.hidden ? <button type="button" disabled={disabled || active || busy} onClick={() => void post({ action: "show-model", file: model.file }, "get")}>Show in list</button>
              : <button type="button" disabled={disabled || active || busy} onClick={() => void post({ action: "import", file: model.file }, "get")}>Copy to library</button>}</li>)}</ul>
        </section>}
      </div>
      {review && <div className="sp-lm-review">
        <nav className="sp-lm-crumbs" aria-label="Get models steps"><button type="button" className="sp-lm-back" onClick={() => closeReview()}><span aria-hidden="true">← </span>Get models</button><span aria-hidden="true">/</span><span aria-current="step">Review download</span></nav>
        <div className="sp-lm-review-grid">
          <div className="sp-lm-review-main">
            <header className="sp-lm-review-head"><h3 ref={reviewHeading} tabIndex={-1}>{review.name}</h3>
              <p>{review.repo}{manifest ? ` · revision ${manifest.revision.slice(0, 12)}` : ""} · <a href={`https://huggingface.co/${review.repo}`} target="_blank" rel="noreferrer">Model card ↗</a></p></header>
            {review.loading && <p className="sp-modal-note" role="status">Reading the repository…</p>}
            {review.error && <p className="sp-modal-warn" role="alert">{review.error}</p>}
            {manifest && <>
              {gguf && !manifest.files.some(item => isModelWeightFile(item.path)) && <p className="sp-modal-warn" role="status">This repository has no downloadable GGUF model weights. Choose a GGUF variant of the model for llama.cpp.</p>}
              {gguf ? <label className="sp-agent-field"><span>GGUF file</span><select aria-label="GGUF file" value={file} onChange={event => pickFile(event.target.value)}><option value="">Select a GGUF variant</option>{manifest.files.filter(item => isModelWeightFile(item.path) && Number(item.path.match(/-(\d+)-of-\d+\.gguf$/i)?.[1] || 1) === 1).map(item => <option key={item.path} value={item.path}>{item.path} · {sizes(item.bytes)}</option>)}</select></label>
                : <p className="sp-modal-note">{manifest.files.filter(item => /\.safetensors$/i.test(item.path)).length} weight files plus config and tokenizer</p>}
              {(!gguf || !!file) && <ModelFitCheck key={fitKey} repo={manifest.repo} revision={manifest.revision} format={selected.format} file={file} fit={assessment} onResult={result => { setFit(result ? { key: fitKey, assessment: result } : null); setRiskAccepted(""); }} onError={message => setFitError(message ? { key: fitKey, message } : null)} onVariant={pickFile} />}
              {gguf && assessment && <div className={styles.downloadPackage} role="note" aria-label="Image support in download">
                <strong>{assessment.imageComponent ? "Image component included" : "No image component selected"}</strong>
                {assessment.imageComponent ? <><p>{assessment.imageComponent.file} · {sizes(assessment.imageComponent.bytes)}</p><p>Total download: {sizes(assessment.downloadBytes)} including model weights and the image component.</p><small>After loading, the running server confirms whether images are supported.</small></>
                  : <p>{assessment.imageWithheld ? `The model downloads for text. ${assessment.imageWithheld}`
                    : "Image input has not been verified for this download."}</p>}
              </div>}
              {!managedVllm && <label className="sp-files-only"><input type="checkbox" checked={filesOnly} onChange={event => { setFit(null); setRiskAccepted(""); setFilesOnly(event.target.checked); }} />Download files only — I will manage the server separately</label>}
              {assessment?.status === "not-recommended" && assessment.diskEnough !== false && <label className="sp-files-only"><input type="checkbox" checked={riskAccepted === fitKey} onChange={event => setRiskAccepted(event.target.checked ? fitKey : "")} />I understand this model is not recommended here. Download anyway (for another computer or manual configuration).</label>}
              {errorAt("review")}
              <div className="sp-lm-review-actions">
                <button type="button" className="sp-lm-primary" disabled={Boolean(reason) || busy} onClick={() => void download()}>{managedVllm || filesOnly ? "Download model files" : "Download & prepare"}</button>
                <button type="button" className="sp-lm-quiet" onClick={() => closeReview()}>Cancel</button>
                {reason && <small>{reason}</small>}
              </div>
            </>}
          </div>
          <aside className="sp-lm-next" aria-label="What happens next"><h4>What happens next</h4><ol>
            {managedVllm ? <li><div>Download without changing the running model<small>Files are verified and kept at this exact repository revision.</small></div></li> : filesOnly ? <li><div>No server is prepared<small>Start a compatible server for these files yourself.</small></div></li>
              : managedRuntime ? <li className={settings?.runtimeInstalled ? "is-done" : undefined}><div>{settings?.runtimeInstalled ? "llama.cpp runtime is ready" : canPrepare ? "llama.cpp installs first" : "Choose a llama-server first"}
                <small>{settings?.runtimeInstalled ? `${host} · already installed` : canPrepare ? `The official build for ${host}, before the model files. NVIDIA GPUs use a CUDA build; other devices use CPU.` : "Set its path under Advanced."}</small>
                {!canPrepare && onView && <button type="button" className="sp-lm-link" onClick={() => onView("advanced", "panel")}>Open Advanced</button>}</div></li>
              : <li><div>{selected.label.split(" · ")[0]} runs separately<small>{selected.note}</small><button type="button" className="sp-lm-link" onClick={() => selectRuntime("llama")}>Use native llama.cpp</button></div></li>}
            <li><div>Files download to the model library<small>{assessment ? `${sizes(assessment.downloadBytes)} · ` : ""}progress shows at the top of Get models</small></div></li>
            <li><div>{managedVllm || managedRuntime && gguf && !filesOnly ? "Load it from Installed" : "Add its server in Connections"}<small>{managedVllm ? "Relay starts your configured vLLM runtime. You can adjust parsers before loading." : managedRuntime && gguf && !filesOnly ? assessment ? `Starts with your ${assessment.contextTokens.toLocaleString("en-US")}-token window` : "Starts with your server context window" : "Then choose its model in the model menu."}</small></div></li>
          </ol></aside>
        </div>
      </div>}
    </section>
    <section className="sp-lm-panel" hidden={view !== "advanced"} {...tabPanel("advanced")}>
      {errorAt("advanced")}
      <div className="sp-lm-cards">
        {!managedVllm && <section className="sp-lm-card" aria-labelledby="sp-lm-runtime-title">
          <h3 id="sp-lm-runtime-title">Runtime</h3>
          <p>{host} · {settings?.runtimeInstalled ? "llama.cpp executable found" : "Native llama.cpp installs when needed"}</p>
          <EngineBuild busy={disabled || busy || active} phase={install?.phase} shown={shown}
            onUpdate={() => void post({ action: "update-runtime" }, "advanced")} />
          {settings?.native?.automatic && !settings.runtimeInstalled && !installing && <button type="button" disabled={disabled || busy || active} onClick={() => void post({ action: "install-runtime" }, "advanced")}>Set up native runtime</button>}
          {installStatus("advanced")}
          <label className="sp-agent-field"><span>llama-server executable</span><input aria-label="llama-server executable" value={exe} onChange={event => setExe(event.target.value)} /></label>
          {settings && !settings.runtimeInstalled && <p className="sp-modal-note">Leave the default path for automatic native setup, or choose your own installed build.</p>}
          <button type="button" disabled={disabled || busy || !exe} onClick={() => void post({ action: "settings", llamaExecutable: exe }, "advanced")}>Save runtime path</button>
        </section>}
        <section className="sp-lm-card" aria-labelledby="sp-lm-token-title">
          <h3 id="sp-lm-token-title">Hugging Face access</h3>
          <p>Optional read token for private or gated models.</p>
          <label className="sp-agent-field"><span>Hugging Face read token (optional)</span><input type="password" autoComplete="new-password" value={token} placeholder={settings?.tokenConfigured ? "Saved token" : "For private or gated models"} onChange={event => setToken(event.target.value)} /></label>
          <div className="sp-library-actions"><button type="button" disabled={busy || !token} onClick={() => void post({ action: "settings", token }, "advanced")}>Save token</button>{settings?.tokenConfigured && <button type="button" disabled={busy} onClick={() => void post({ action: "settings", removeToken: true }, "advanced")}>Remove token</button>}<span role="status">{saved}</span></div>
        </section>
      </div>
      <section className="sp-lm-card" aria-labelledby="sp-lm-folder-title"><h3 id="sp-lm-folder-title">Model library folder</h3><p>Downloads and copies are stored here.</p><code className="sp-library-path">{settings?.directory || "Loading…"}</code></section>
      {!!history.length && <section className="sp-transfer-history" aria-labelledby="sp-lm-history-title">
        <div className="sp-lm-section-head"><h3 id="sp-lm-history-title">Transfer history <span className="sp-lm-count">{history.length}</span></h3><p>Completed files appear under Installed.</p></div>
        <div className="sp-lm-card"><table className="sp-lm-history"><thead><tr><th scope="col">Model</th><th scope="col">Status</th><th scope="col">Size</th><th scope="col">Date</th></tr></thead>
          <tbody>{historyRows.map(job => <tr key={job.id}>
            <td><span className="sp-transfer-name">{job.kind === "image-support" ? `Image support · ${job.repo}` : job.repo}</span><code>{job.status === "completed" ? job.destination : job.error}</code>
              {job.kind !== "image-support" && fromHub(job.repo) && !job.resumable && (job.status === "failed" || job.status === "interrupted") && <button type="button" className="sp-lm-link" disabled={mutating} onClick={() => retry(job)}>Download again</button>}</td>
            <td><span className="sp-transfer-status" data-status={job.status}>{statusLabel(job.status)}</span></td>
            <td>{sizes(job.status === "completed" ? job.total : job.downloaded)}</td>
            <td>{new Date(job.created).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</td></tr>)}</tbody></table>
          {history.length > 6 && <div className="sp-lm-results-count"><span>Showing {historyRows.length} of {history.length}</span><button type="button" className="sp-lm-link" onClick={() => setAllHistory(value => !value)}>{allHistory ? "Show fewer" : "Show all"}</button></div>}
        </div>
      </section>}
    </section>
  </>;
  // Inside Local models the page provides the frame; on its own the library brings the same one.
  return onView ? views : <div className="sp-lm">{views}</div>;
}
