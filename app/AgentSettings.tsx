"use client";
import { RECOMMENDED_OUTPUT_TOKENS, RECOMMENDED_RUN_SECONDS } from "@/lib/agent/outputBudget";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ConnectionSettings, EndpointModels, HarnessSettings } from "@/lib/types";
import { effectiveContext } from "@/lib/client/effectiveContext";
import ContextSelect from "./ContextSelect";
import { SettingsNavigation, SettingsPane, sections, useSectionPosition } from "./SettingsNavigation";
import { DraftRegistry, useDraftRegistry } from "./SettingsDrafts";
import AgentProfile from "./AgentProfile";
import IntegrationsSettings from "./IntegrationsSettings";
import AccountsSettings from "./AccountsSettings";
import ObsidianSettings from "./ObsidianSettings";
import SpeechSettings from "./SpeechSettings";
import DevelopmentSettings from "./DevelopmentSettings";
import HybridAgentSettings from "./HybridAgentSettings";
import UnattendedWorkSettings from "./UnattendedWorkSettings";
import { useUiPreferences } from "./UiPreferences";
import { THEMES } from "@/lib/storage/uiPreferenceTypes";
import BotTransfer from "./BotTransfer";
import AboutSettings from "./AboutSettings";
import DiagnosticsSettings from "./DiagnosticsSettings";
import JevServiceFields from "./JevServiceFields";
import TailscaleConnections from "./TailscaleConnections";
import PortableConnectionExport from "./PortableConnectionExport";
import { appendRemoteConnection, emptyRemoteConnectionForm, hasRemoteConnectionForm, nextRemoteConnectionId, remoteConnectionFromForm, type RemoteConnectionDraft } from "@/lib/client/remoteModelConnection";
import { advanceSettingsBase, mergeSettingsDraft, onSettingsStep, unsavedSections } from "@/lib/client/settingsDraft";
import { LocalWindowNote } from "./LocalWindowLimits";
import ServerContextWindow, { windowSavesSettled, type WindowSaved } from "./ServerContextWindow";
import type { BotProfile } from "@/lib/team/botTypes";
import type { ReasoningChoice } from "@/lib/models/reasoning";
import { ANTHROPIC_REASONING_NOTE, connectionReasoningOptions } from "@/lib/models/reasoningMenu";

type Connection = ConnectionSettings["endpoints"][number];
const presets: Record<string, Pick<Connection, "label" | "baseUrl" | "type" | "model" | "extraUrls">> = {
  openai: { label: "OpenAI API", baseUrl: "https://api.openai.com/v1", type: "openai", model: "" },
  anthropic: { label: "Anthropic Claude API", baseUrl: "https://api.anthropic.com/v1", type: "anthropic", model: "" },
  openrouter: { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", type: "openai", model: "" },
  llama: { label: "llama.cpp", baseUrl: "http://127.0.0.1:8080/v1", type: "openai", model: "" },
  vllm: { label: "vLLM", baseUrl: "http://127.0.0.1:8000/v1", type: "openai", model: "" },
  unsloth: { label: "Unsloth / llama.cpp", baseUrl: "http://127.0.0.1:8001/v1", type: "openai", model: "" },
  lmstudio: { label: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", type: "openai", model: "" },
  sglang: { label: "SGLang", baseUrl: "http://127.0.0.1:30000/v1", type: "openai", model: "" },
  local: { label: "Local Ollama", baseUrl: "http://127.0.0.1:11434/v1", type: "ollama", model: "" },
  cloud: { label: "Ollama Cloud", baseUrl: "https://ollama.com/v1", type: "ollama", model: "" },
  nvidia: { label: "NVIDIA Inference", baseUrl: "https://inference-api.nvidia.com/v1", type: "openai", model: "xai/xai/grok-4.6" },
  // NVIDIA PAIR gives each engine a port of its own: TensorFold on 8090, llama.cpp on 8080. One connection lists both.
  pair: { label: "NVIDIA PAIR", baseUrl: "http://127.0.0.1:8090/v1", extraUrls: ["http://127.0.0.1:8080/v1"], type: "openai", model: "" },
  xai: { label: "xAI / Grok API", baseUrl: "https://api.x.ai/v1", type: "openai", model: "grok-4.6" },
  custom: { label: "Custom server", baseUrl: "", type: "openai", model: "" },
};

const ollamaSearchTest = "$ollama-search";
/** Every address a connection draft names, blank entries of the field being typed left out. */
const connectionAddresses = (connection: Connection) => [connection.baseUrl, ...(connection.extraUrls ?? [])].map(url => url.trim()).filter(Boolean).join(" ");

type AdvancedOptionsProps = { connection: Connection; onChange: (patch: Partial<Connection>) => void; onUrlChanged?: () => void };
function ConnectionAdvancedOptions({ connection, onChange, onUrlChanged }: AdvancedOptionsProps) {
  // The addresses the fields showed when one got focus: leaving it with another address checks what the new server offers.
  const addresses = connectionAddresses(connection), urlOnFocus = useRef(addresses);
  const focus = () => { urlOnFocus.current = addresses; };
  const blur = () => { if (connection.baseUrl.trim() && addresses !== urlOnFocus.current) onUrlChanged?.(); };
  // An empty URL opens the editor initially; typing must not toggle the panel or take focus away.
  const [open, setOpen] = useState(() => !connection.baseUrl);
  return <details className="sp-advanced" open={open} onToggle={event => setOpen(event.currentTarget.open)}><summary>Advanced options</summary>
    <label className="sp-agent-field"><span>Base URL</span><input type="url" placeholder="https://server.example/v1" value={connection.baseUrl}
      onFocus={focus} onBlur={blur} onChange={event => onChange({ baseUrl: event.target.value })} /></label>
    {connection.type !== "anthropic" && <><label className="sp-agent-field"><span>Further server URLs (optional)</span>
      <input placeholder="Separate several with spaces" value={(connection.extraUrls ?? []).join(" ")} onFocus={focus} onBlur={blur}
        onChange={event => onChange({ extraUrls: event.target.value ? event.target.value.split(" ") : undefined })} /></label>
    <p className="sp-modal-note">For a router that serves its models on several ports, such as NVIDIA PAIR. The models of every address are
      listed together and each request goes to the address that lists its model; an address that does not answer is skipped.</p></>}
    <label className="sp-agent-field"><span>Model ID (optional)</span><input value={connection.model} placeholder="Auto-discover available models" onChange={event => onChange({ model: event.target.value })} /></label>
    <p className="sp-modal-note">A manual model ID stays available even if the server does not list it.</p>
  </details>;
}

function KeyField({ label, configured, value = "", removed = false, required = false, placeholder, onChange }: {
  placeholder?: string;
  label: string; configured: boolean; value?: string; removed?: boolean; required?: boolean; onChange: (value: string, removed: boolean) => void;
}) {
  return <div className="sp-key-field">
    <label className="sp-agent-field"><span>{label}</span><input type="password" autoComplete="new-password" spellCheck={false} value={value}
      placeholder={removed ? "Will be removed on save" : configured ? "Saved · enter to replace"
        : placeholder ?? (required ? "Enter API key" : "Enter API key (optional locally)")}
      onChange={event => onChange(event.target.value, false)} /></label>
    {configured && <button type="button" className="sp-settings-link" onClick={() => onChange("", !removed)}>{removed ? "Keep saved key" : "Remove saved key"}</button>}
  </div>;
}

export default function AgentSettings({ selectedModel, selectedConnectionId, endpoints, onClose, onSaved, localModels, localConnection, onModelsOpen, workspace, onOpenConversation, onBotsImported, section, leaveAsked = 0, onDirtyChange }: { selectedModel?: string; selectedConnectionId?: string; endpoints: EndpointModels[]; onClose: () => void; onSaved: () => void; localModels: (active: boolean) => ReactNode; localConnection?: Connection | null; onModelsOpen: () => void; workspace?: string; onOpenConversation: (id: string) => void; onBotsImported: (bots: BotProfile[]) => void;
  /** A section to show, such as "local" from the model menu: a new object each time, so Settings already open switches too. */
  section?: { id: string } | null;
  /** Bumped by the page when it held back a chat, a new chat or Tasks because of unsaved edits here: ask about them. */
  leaveAsked?: number; onDirtyChange?: (dirty: boolean) => void }) {
  const [settings, setSettings] = useState<HarnessSettings | null>(null);
  const [connections, setConnections] = useState<ConnectionSettings | null>(null);
  const [xApiAgents, setXApiAgents] = useState<{ id: string; name: string }[]>([]);
  const [remoteForm, setRemoteForm] = useState(emptyRemoteConnectionForm);
  const [remoteFormOpen, setRemoteFormOpen] = useState(false);
  const sectionName = (id: string) => id === "project" ? "identity" : id;
  const [tab, setTab] = useState(sectionName(section?.id ?? "connections"));
  const position = useSectionPosition(tab);
  const { drafts, register, saveDrafts } = useDraftRegistry();
  const [saved, setSaved] = useState(false);
  const [health, setHealth] = useState<Record<string, string>>({});
  const card = useRef<HTMLDivElement>(null), openedWith = useRef(section);
  // A section asked for while Settings is open comes from the model menu, which closes with focus in it: focus moves
  // into Settings, as when it opens (that focus, and where it returns on close, belong to the effect below).
  useEffect(() => {
    if (!section) return;
    setTab(sectionName(section.id));
    if (section !== openedWith.current) card.current?.focus();
  }, [section]);
  const [expandedConnection, setExpandedConnection] = useState<string | null>(null);
  const ui = useUiPreferences();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState("");
  const [credentialRevision, setCredentialRevision] = useState("");
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [applyTaskLimitToExisting, setApplyTaskLimitToExisting] = useState(false);
  const [typeSafeKey, setTypeSafeKey] = useState("");
  const [removeTypeSafeKey, setRemoveTypeSafeKey] = useState(false);
  const [keyConfigured, setKeyConfigured] = useState(false);
  // "os": saved keys are encrypted with the operating system's key store (lib/security/secretStore.ts).
  const [keyProtection, setKeyProtection] = useState<"os" | "plaintext">("plaintext");
  // Saved keys this start could not open (kept, and a save keeps them) or an OS store that failed to save: Diagnostics' sentence.
  const [keyNotice, setKeyNotice] = useState("");
  // A save after which the OS key store failed (lib/security/secretStore.ts): saved, but its keys stay plain text for now.
  const [savedNotice, setSavedNotice] = useState("");
  const [testResults, setTestResults] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState("");
  /** The draft as loaded, plus what was saved outside it since: Save settings shows on Local models only when they differ. */
  const [savedDraft, setSavedDraft] = useState<{ settings: HarnessSettings; connections: ConnectionSettings } | null>(null);
  const revisionDraft = useRef<{ settings: HarnessSettings; connections: ConnectionSettings } | null>(null);
  const [windowRevision, setWindowRevision] = useState(0);
  const testController = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const previous = document.activeElement as HTMLElement | null;
    card.current?.focus();
    fetch("/api/agent-settings", { signal: controller.signal }).then(async response => {
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      setXApiAgents(data.xApiAgents ?? []);
      setRevision(data.revision); setCredentialRevision(data.credentialRevision); setSettings(data.settings); setConnections(data.connections); setKeyConfigured(data.typeSafeKeyConfigured); setKeyProtection(data.keyProtection === "os" ? "os" : "plaintext"); setKeyNotice(typeof data.keyNotice === "string" ? data.keyNotice : "");
      setSavedDraft({ settings: data.settings, connections: data.connections }); revisionDraft.current = { settings: data.settings, connections: data.connections };
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => { controller.abort(); testController.current?.abort(); previous?.focus(); };
  }, []);
  // Loading a model can save a new connection, and the server window saves at once, while this editor is open.
  // Merge both into the draft and into what counts as saved, so saving the draft keeps them and all unrelated edits.
  const mergeLocal = useCallback((local: Connection) => {
    const merge = (current: ConnectionSettings) => {
      const existing = current.endpoints.find(endpoint => endpoint.id === local.id);
      if (!existing) return { ...current, endpoints: [...current.endpoints, local] };
      // contextRequested too: once the window is saved on the connection, the raised LLAMA_MAX_CTX it showed is gone.
      if (existing.contextTokens === local.contextTokens && existing.contextFrom === local.contextFrom && existing.contextRequested === local.contextRequested) return current;
      return { ...current, endpoints: current.endpoints.map(endpoint => endpoint.id === local.id
        ? { ...endpoint, contextTokens: local.contextTokens, contextFrom: local.contextFrom, contextRequested: local.contextRequested } : endpoint) };
    };
    setConnections(current => current && merge(current));
    setSavedDraft(current => current && { ...current, connections: merge(current.connections) });
  }, []);
  useEffect(() => { if (localConnection) mergeLocal(localConnection); }, [localConnection, mergeLocal]);
  const windowSaved = (saved: WindowSaved) => { mergeLocal(saved.connection); setWindowRevision(value => value + 1); };
  const edited = useMemo(() => Boolean(settings && connections && savedDraft && JSON.stringify({ settings, connections }) !== JSON.stringify(savedDraft)), [settings, connections, savedDraft]);
  const globalDirty = edited || applyTaskLimitToExisting || Boolean(typeSafeKey || removeTypeSafeKey) || hasRemoteConnectionForm(remoteForm);
  const dirty = globalDirty || drafts.length > 0;
  useEffect(() => { if (dirty) setSaved(false); }, [dirty]);
  /**
   * Unsaved edits are not thrown away by closing: Escape, ×, Done and a chat clicked in the sidebar (the page asks
   * through leaveAsked) all show Save / Discard / Keep editing instead. An API key typed here used to vanish that
   * way, and the earlier fix covered switching sections only (audit 2026-10-21).
   */
  const [leaving, setLeaving] = useState(false);
  const [targetChat, setTargetChat] = useState("");
  useEffect(() => { if (!leaving) setTargetChat(""); }, [leaving]);
  const openChat = (id: string) => {
    if (!dirty) { onOpenConversation(id); return; }
    setTargetChat(id); setLeaving(true);
  };
  const finish = () => {
    if (targetChat) { onDirtyChange?.(false); onOpenConversation(targetChat); }
    else onClose();
  };
  const unsaved = useMemo(() => unsavedSections(savedDraft, { settings, connections }, { typeSafeKey: Boolean(typeSafeKey || removeTypeSafeKey), remoteForm: hasRemoteConnectionForm(remoteForm) }),
    [savedDraft, settings, connections, typeSafeKey, removeTypeSafeKey, remoteForm]);
  const marked = new Set(unsaved);
  if (marked.has("services")) {
    if (savedDraft && !typeSafeKey && !removeTypeSafeKey &&
        !unsavedSections(savedDraft, { settings, connections: savedDraft.connections }).has("services")) marked.delete("services");
    if (connections && savedDraft && unsavedSections(savedDraft, { settings: savedDraft.settings, connections }).has("services")) marked.add("search");
  }
  if (applyTaskLimitToExisting) marked.add("agent");
  for (const draft of drafts) marked.add(draft.section);
  const pending = [
    ...sections.filter(([id]) => marked.has(id) && !drafts.some(d => d.section === id)).map(([,label]) => label),
    ...drafts.map(d => d.label)
  ].join(", ");
  const requestClose = () => { if (dirty) setLeaving(true); else onClose(); };
  const leaveAskedAtOpen = useRef(leaveAsked);
  useEffect(() => { if (leaveAsked !== leaveAskedAtOpen.current) setLeaving(true); }, [leaveAsked]);
  useEffect(() => { if (!dirty) setLeaving(false); }, [dirty]);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const leaveBar = useRef<HTMLDivElement>(null);
  useEffect(() => { if (leaving) leaveBar.current?.querySelector<HTMLButtonElement>("button:last-child")?.focus(); }, [leaving]);
  // A section of this view that saves by itself (an MCP server, a voice key, the model library's token) changes the saved
  // state under the draft. The base moves with that save, and only with it: a change made anywhere else still stops Save.
  const base = useRef({ revision, credentialRevision });
  useEffect(() => { base.current = { revision, credentialRevision }; }, [revision, credentialRevision]);
  useEffect(() => onSettingsStep(step => {
    const next = advanceSettingsBase(base.current, step);
    if (next === base.current) return;
    base.current = next; setRevision(next.revision); setCredentialRevision(next.credentialRevision);
  }), []);
  const save = async (closeAfterSave = false) => {
    setSaving(true); setError(""); setSavedNotice("");
    try {
      if (drafts.length && !await saveDrafts(setTab)) {
        setError("Check the highlighted section. Your unsaved changes are still here.");
        setLeaving(false);
        return;
      }
      if (!globalDirty) {
        setSaved(true);
        if (closeAfterSave) finish();
        return;
      }
      let draft = connections;
      if (draft && hasRemoteConnectionForm(remoteForm)) {
        try {
          draft = appendRemoteConnection(draft, remoteConnectionFromForm(remoteForm), [...(savedDraft?.connections.endpoints ?? []), ...endpoints]).connections;
        } catch (error) {
          setTab("connections"); setRemoteFormOpen(true);
          throw error;
        }
      }
      // The local server window saves on its own: send the saved window, never an older copy this draft may hold.
      // A save that does not answer within 15 s must not keep Settings locked; the read below still gets what is saved.
      await Promise.race([windowSavesSettled(), new Promise(resolve => setTimeout(resolve, 15000))]);
      const currentResponse = await fetch("/api/agent-settings", { cache: "no-store" });
      const current = await currentResponse.json();
      if (!currentResponse.ok) throw new Error(current.error || "Could not check the saved settings.");
      let nextSettings = settings;
      // A settings file that cannot be read right now changes the revision without anything having been changed: the
      // save goes on to the server, whose refusal names the file and says that trying again helps.
      if (current.revision !== base.current.revision && current.filesHeld !== true) {
        if (!revisionDraft.current || !settings || !draft || current.credentialRevision !== base.current.credentialRevision) {
          setConflict(true); throw new Error("Saved connection keys changed. Your draft is preserved; reload saved values and review your edits before saving.");
        }
        const merged = mergeSettingsDraft(revisionDraft.current, { settings, connections: draft }, { settings: current.settings, connections: current.connections });
        if (merged.conflicts.length || JSON.stringify(revisionDraft.current) === JSON.stringify({ settings: current.settings, connections: current.connections })) {
          setConflict(true); throw new Error("Saved settings changed in the same fields or outside this editor. Your draft is preserved; reload saved values and review your edits before saving.");
        }
        nextSettings = merged.value.settings; draft = merged.value.connections;
      }
      const approvalMode = nextSettings?.approvalMode;
      const response = await fetch("/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...nextSettings, revision: current.revision, approvalMode, applyTaskLimitToExisting, connections: draft, removeTypeSafeKey, ...(typeSafeKey ? { typeSafeApiKey: typeSafeKey } : {}) }) });
      const data = await response.json();
      if (!response.ok) { if (response.status === 409 || response.status === 428) setConflict(true); throw new Error(data.error); }
      setConflict(false);
      setApplyTaskLimitToExisting(false);
      setRemoteForm(emptyRemoteConnectionForm()); setRemoteFormOpen(false);
      setTypeSafeKey(""); onSaved();
      // A key notice this save brought (the OS key store failed to save): the editor stays open, showing the saved state.
      const notice = typeof data.keyNotice === "string" ? data.keyNotice : "";
      if (closeAfterSave && (!notice || notice === keyNotice)) { finish(); return; }
      setRevision(data.revision); setCredentialRevision(data.credentialRevision); setSettings(data.settings); setConnections(data.connections); setKeyConfigured(data.typeSafeKeyConfigured); setRemoveTypeSafeKey(false);
      // What was just saved is the new baseline: Local models' footer then offers no Save settings for it.
      setSavedDraft({ settings: data.settings, connections: data.connections }); revisionDraft.current = { settings: data.settings, connections: data.connections };
      setKeyProtection(data.keyProtection === "os" ? "os" : "plaintext"); setKeyNotice(notice); setSavedNotice(notice); setSaved(true);
    } catch (error) { setError((error as Error).message); }
    finally { setSaving(false); }
  };
  const reloadSaved = async () => {
    setSaving(true); setError("");
    try {
      const response = await fetch("/api/agent-settings", { cache: "no-store" }), data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not reload settings.");
      setSettings(data.settings); setConnections(data.connections); setSavedDraft({ settings: data.settings, connections: data.connections }); revisionDraft.current = { settings: data.settings, connections: data.connections };
      setRevision(data.revision); setCredentialRevision(data.credentialRevision); setTypeSafeKey(""); setRemoveTypeSafeKey(false);
      setRemoteForm(emptyRemoteConnectionForm()); setRemoteFormOpen(false); setConflict(false);
      setHealth({}); setTestResults({});
      setApplyTaskLimitToExisting(false);
    } catch (caught) { setError((caught as Error).message); } finally { setSaving(false); }
  };
  const updateConnection = (id: string, patch: Partial<Connection>) => {
    // A test result describes the exact draft it tested, never edits made while it was in flight.
    if (testing === id) { testController.current?.abort(); testController.current = null; setTesting(""); }
    setConnections(current => current && ({ ...current, endpoints: current.endpoints.map(endpoint => endpoint.id === id ? { ...endpoint, ...patch } : endpoint) }));
    setTestResults(current => ({ ...current, [id]: "" }));
    setHealth(current => ({ ...current, [id]: "" }));
  };
  const addConnection = (preset: string, forXSearch = false) => {
    if (!connections || !presets[preset]) return;
    if (forXSearch) {
      const existing = connections.endpoints.find(endpoint => endpoint.baseUrl.replace(/\/+$/, "") === presets[preset].baseUrl);
      if (existing) { setExpandedConnection(existing.id); setConnections({ ...connections, xSearchEndpoint: existing.id, xSearchModel: existing.model || presets[preset].model }); return; }
    }
    if (connections.endpoints.length >= 16) { setError("Remove an unused connection before adding another."); return; }
    let id = preset; let index = 2;
    while (connections.endpoints.some(endpoint => endpoint.id === id)) id = `${preset}_${index++}`;
    setExpandedConnection(id);
    setConnections({ ...connections, endpoints: [...connections.endpoints, { ...presets[preset], id, keyConfigured: false, contextTokens: null, reasoning: "auto" }],
      ...(forXSearch ? { xSearchEndpoint: id, xSearchModel: presets[preset].model } : {}) });
  };
  const testConnection = async (endpoint: Connection) => {
    const controller = new AbortController(); testController.current = controller;
    setTesting(endpoint.id); setTestResults(current => ({ ...current, [endpoint.id]: "Checking model list…" }));
    try {
      // The default model is the first connection's; the route adds the bots set to this connection.
      const defaultModel = connections?.endpoints[0]?.id === endpoint.id ? connections.defaultModel : "";
      const wanted = defaultModel ? [{ name: "the default model", model: defaultModel }] : [];
      const response = await fetch("/api/agent-settings/test", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...endpoint, wanted }), signal: controller.signal });
      const data = await response.json();
      const missing: { name: string; model: string }[] = data.missing ?? [], contexts: Record<string, number> = data.contexts ?? {};
      const effective = (tokens: number) => effectiveContext(settings?.contextTokens, endpoint.contextTokens, tokens).toLocaleString("en-US");
      const shown = Object.entries(contexts).slice(0, 4).map(([id, tokens]) => `${id.split("/").pop()}: ${effective(tokens)}`);
      const named = missing.map(item => `“${item.model}” (${item.name})`).join(", ");
      const skipped: string[] = data.skipped ?? [];
      const text = data.error || [`Connected · ${data.models.length} models available`, shown.length ? `effective context ${shown.join(", ")} tokens` : "",
        skipped.length ? `no answer from ${skipped.join(", ")}` : "",
        missing.length ? `Warning: ${named} ${missing.length === 1 ? "is" : "are"} not offered by this connection` : ""].filter(Boolean).join(" · ");
      if (!controller.signal.aborted && testController.current === controller) {
        const missingChoice = selectedConnectionId === endpoint.id && selectedModel && !data.models?.includes(selectedModel);
        const summary = data.error ? "Test failed" : missingChoice ? "Selected model missing" : missing.length ? "Assigned model missing"
          : skipped.length ? "Partial connection" : data.models.length ? "Server online" : "No models";
        setHealth(current => ({ ...current, [endpoint.id]: summary }));
        setTestResults(current => ({ ...current, [endpoint.id]: text }));
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setTestResults(current => ({ ...current, [endpoint.id]: (error as Error).message }));
        setHealth(current => ({ ...current, [endpoint.id]: "Test failed" }));
      }
    }
    finally { if (!controller.signal.aborted) setTesting(""); }
  };
  const addRemoteConnection = (draft: RemoteConnectionDraft) => {
    if (!connections) throw new Error("Wait for settings to load.");
    const added = appendRemoteConnection(connections, draft, [...(savedDraft?.connections.endpoints ?? []), ...endpoints]);
    setConnections(added.connections); setRemoteForm(emptyRemoteConnectionForm());
    setExpandedConnection(added.endpoint.id);
  };
  const updateSearch = (patch: Partial<ConnectionSettings>) => {
    if (testing === ollamaSearchTest) { testController.current?.abort(); testController.current = null; setTesting(""); }
    setTestResults(current => ({ ...current, [ollamaSearchTest]: "" }));
    setConnections(current => current && ({ ...current, ...patch }));
  };
  const testSearch = async () => {
    if (!connections) return;
    const controller = new AbortController(); testController.current = controller;
    setTesting(ollamaSearchTest); setTestResults(current => ({ ...current, [ollamaSearchTest]: "Checking Ollama web search." }));
    try {
      const response = await fetch("/api/agent-settings/test-search", { method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ searchProvider: "ollama", ollamaSearchApiKey: connections.ollamaSearchApiKey, removeOllamaSearchKey: connections.removeOllamaSearchKey }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Search connection test failed.");
      if (!controller.signal.aborted && testController.current === controller) setTestResults(current => ({ ...current, [ollamaSearchTest]: "Connected to Ollama web search. Save settings to use it." }));
    } catch (error) {
      if (!controller.signal.aborted && testController.current === controller) setTestResults(current => ({ ...current, [ollamaSearchTest]: (error as Error).message }));
    } finally {
      if (testController.current === controller) { testController.current = null; setTesting(""); }
    }
  };
  const numeric = (key: keyof Pick<HarnessSettings, "maxTaskRequests" | "maxRounds" | "maxRunSeconds" | "contextTokens" | "maxOutputTokens" | "unattendedRequestsPerHour">, label: string, min: number, max: number) => settings && (
    <label className="sp-agent-field"><span>{label}</span><input type="number" min={min} max={max} value={settings[key]} onChange={event => setSettings({ ...settings, [key]: Number(event.target.value) })} /></label>
  );
  const selected = settings?.reducerEndpoint ? JSON.stringify([settings.reducerEndpoint, settings.reducerModel]) : "";
  const xConnection = connections?.endpoints.find(endpoint => endpoint.id === connections.xSearchEndpoint);
  const choices = (connections?.endpoints ?? []).flatMap(endpoint => [...new Set([...(endpoints.find(item => item.id === endpoint.id)?.models ?? []), endpoint.model].filter(Boolean))]
    .map(model => ({ value: JSON.stringify([endpoint.id, model]), label: `${endpoint.label} / ${model}` })));

  return <section className="sp-settings-view" role="region" aria-label="Settings" onKeyDown={event => {
    // Escape in a field belongs to the field: it used to close Settings and take the half-typed key with it.
    if (event.key !== "Escape" || saving || event.defaultPrevented || ["INPUT", "SELECT", "TEXTAREA"].includes((event.target as HTMLElement).tagName)) return;
    if (leaving) setLeaving(false); else requestClose();
  }}>
    <div className="sp-settings-card relay-settings" ref={card} tabIndex={-1}>
      <SettingsNavigation tab={tab} back={requestClose} disabled={saving} unsaved={marked} select={id => {
        setLeaving(false); setTab(id); if (id === "local") onModelsOpen();
      }} />
      <div className="sp-settings-content">
      <header><h2>{sections.find(([id]) => id === tab)?.[1]}</h2><button type="button" onClick={requestClose} aria-label="Close settings" disabled={saving}>×</button></header>
      {error && <p className="sp-modal-warn" role="alert">{error}</p>}
      {conflict && <button type="button" className="sp-btn sp-settings-reload" disabled={saving} onClick={() => void reloadSaved()}>Reload saved values (discard this draft)</button>}
      {savedNotice && <p className="sp-modal-warn" role="status">{savedNotice}</p>}
      {settings && connections ? <DraftRegistry.Provider value={register}>
        <fieldset className="sp-settings-body" disabled={saving} {...position}>
        <SettingsPane active={tab === "local"}>{localModels(tab === "local")}</SettingsPane>
        <SettingsPane active={tab === "transfer"}>
          <h3>Bots and scheduled tasks</h3>
          <BotTransfer endpoints={endpoints} onImported={onBotsImported} />
          <h3>Portable Fixer</h3>
          <p className="sp-modal-note">Export one saved connection with an encrypted key. Chats and permissions stay here.</p>
          <PortableConnectionExport key={JSON.stringify(savedDraft?.connections.endpoints)} knownEndpoints={endpoints} />
          <button type="button" className="sp-settings-link" onClick={() => setTab("backups")}>Back up or restore conversation data</button>
        </SettingsPane>
        {tab === "diagnostics" && <DiagnosticsSettings />}
        {tab === "backups" && <DiagnosticsSettings recovery />}
        {tab === "about" && <AboutSettings />}
        <SettingsPane active={tab === "google"}><AccountsSettings active={tab === "google"} /></SettingsPane>
        <SettingsPane active={tab === "mcp"}><IntegrationsSettings section="mcp" active={tab === "mcp"} /></SettingsPane>
        <SettingsPane active={tab === "skills"}><IntegrationsSettings section="skills" active={tab === "skills"} /></SettingsPane>
        <SettingsPane active={tab === "obsidian"}><ObsidianSettings active={tab === "obsidian"} /></SettingsPane>
        <SettingsPane active={tab === "images"}><div className="sp-agent-fields">
          <p className="sp-modal-note">Generated images go to the workspace. Your provider may charge per image. Pricing depends on the selected model and size.</p>
          <label className="sp-agent-field"><span>Image generator connection</span><select aria-label="Image generator connection" value={connections.imageEndpoint || ""} onChange={event => setConnections({ ...connections, imageEndpoint: event.target.value })}><option value="">Disabled</option>{connections.endpoints.filter(endpoint => endpoint.type !== "anthropic").map(endpoint => <option key={endpoint.id} value={endpoint.id}>{endpoint.label}</option>)}</select></label>
          {(() => { const endpoint = connections.endpoints.find(item => item.id === connections.imageEndpoint); return endpoint && <KeyField label="Image generator API key" configured={endpoint.keyConfigured} value={endpoint.apiKey} removed={endpoint.removeKey} onChange={(apiKey, removeKey) => updateConnection(endpoint.id, { apiKey, removeKey })} />; })()}
          <label className="sp-agent-field"><span>Image model</span><input aria-label="Image model" value={connections.imageModel || ""} placeholder="openai/openai/gpt-image-2" onChange={event => setConnections({ ...connections, imageModel: event.target.value })} /></label>
          <label className="sp-agent-field"><span>Always use this model for image generation</span><input type="checkbox" checked={connections.imageAlwaysUse === true} disabled={!connections.imageEndpoint} onChange={event => setConnections({ ...connections, imageAlwaysUse: event.target.checked })} /></label>
          <p className="sp-modal-note">When enabled, the agent is instructed to use this image service for picture requests, regardless of the chat model. Requests for drawing code or diagrams still follow your instructions.</p>
          <label className="sp-agent-field"><span>Image size</span><select value={connections.imageSize || "1024x1024"} onChange={event => setConnections({ ...connections, imageSize: event.target.value })}>{["1024x1024", "1536x1024", "1024x1536", "auto"].map(size => <option key={size}>{size}</option>)}</select></label>
          <details className="sp-advanced"><summary>API route</summary><label className="sp-agent-field"><span>Path after the connection's base URL</span><input aria-label="Image API route" value={connections.imagePath || "/images/generations"} onChange={event => setConnections({ ...connections, imagePath: event.target.value })} /></label><p className="sp-modal-note">Uses the Images API with prompt, n and size. The server must support this model and route. A chat-completions URL expects a different request format.</p></details>
          {connections.imageEndpoint && <p className="sp-modal-note" role="status">
            {connections.endpoints.find(endpoint => endpoint.id === connections.imageEndpoint)?.label} · {connections.imageSize || "1024x1024"}
            {" "}· Uses the connection’s API key. After saving, ask for an image in chat.
          </p>}
        </div></SettingsPane>
        <SettingsPane active={tab === "speech"}><SpeechSettings active={tab === "speech"} /></SettingsPane>
        <SettingsPane active={tab === "identity"}>
          <AgentProfile workspace={workspace} onOpenConversation={openChat} initialProject={section?.id === "project"} active={tab === "identity"} />
        </SettingsPane>
        {tab === "appearance" && <div className="sp-appearance">
          <p className="sp-modal-note">Choose how Relay looks in chats, settings and file previews.</p>
          <div className="sp-theme-options" role="group" aria-label="Color theme">{THEMES.map(theme => <button type="button" key={theme}
            aria-pressed={ui.preferences.theme === theme} disabled={ui.saving} onClick={() => void ui.update({ theme })}>
            <span className={`sp-theme-preview ${theme}`} aria-hidden="true"><i /><span>
              <span>Review the draft</span><strong>Two edits</strong><small>Open draft.md</small>
            </span></span>
            {theme[0].toUpperCase() + theme.slice(1)}
          </button>)}</div>
          {ui.error && <p className="sp-preference-error" role="alert">{ui.error}</p>}

        </div>}
        <SettingsPane active={tab === "connections"}><div className="sp-agent-fields">
          <div className="sp-connections-intro">
            <p className="sp-modal-note">
              {keyProtection === "os" ? "Keys are encrypted by your operating system." : "Keys are stored on this device."}
              {" "}Export a saved connection under Import &amp; export.
            </p>
            <label className="sp-add-connection"><span>Add connection</span><select aria-label="Add connection" value="" disabled={connections.endpoints.length >= 16} onChange={event => addConnection(event.target.value)}><option value="">Add connection</option>{Object.entries(presets).map(([id, preset]) => <option value={id} key={id}>{preset.label}</option>)}</select></label>
          </div>
          {keyNotice && !savedNotice && <p className="sp-modal-note" role="status">{keyNotice}</p>}
          <TailscaleConnections connectionId={nextRemoteConnectionId([...connections.endpoints, ...(savedDraft?.connections.endpoints ?? []), ...endpoints])} canAdd={connections.endpoints.length < 16} onAdd={addRemoteConnection}
            form={remoteForm} setForm={setRemoteForm} open={remoteFormOpen} setOpen={setRemoteFormOpen} />
          <div className="sp-connections-list" aria-label="Model connections">{connections.endpoints.map(endpoint => {
            const expanded = expandedConnection === endpoint.id, discovered = endpoints.find(item => item.id === endpoint.id);
            // The local llama-server's thinking budgets, while it serves a thinking model that can use them (lib/models/reasoningMenu.ts).
            const reasoning = connectionReasoningOptions({ type: endpoint.type, localServer: endpoint.localServer, thinking: discovered?.thinking }, endpoint.reasoning);
            let address = endpoint.baseUrl, local = false;
            try { const url = new URL(address); address = url.host; local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname); } catch { /* A new connection can have no URL yet. */ }
            const further = (endpoint.extraUrls ?? []).filter(url => url.trim()).length; if (address && further) address += ` + ${further} more`;
            const service = endpoint.localServer ? "llama.cpp" : endpoint.type === "ollama" ? "Ollama" : endpoint.type === "anthropic" ? "Anthropic" : "OpenAI-compatible";
            return <section className={`sp-connection-card${expanded ? " is-expanded" : ""}`} key={endpoint.id} aria-label={endpoint.label}>
              <button type="button" className="sp-connection-heading" aria-expanded={expanded} aria-controls={`connection-${endpoint.id}`} onClick={() => setExpandedConnection(expanded ? null : endpoint.id)}>
                <span className="sp-connection-symbol" aria-hidden="true"><svg viewBox="0 0 24 24">{endpoint.type === "ollama" && !local
                  ? <path d="M7 18h11a4 4 0 0 0 .5-8 6.5 6.5 0 0 0-12.6-1.5A4.8 4.8 0 0 0 7 18Z" />
                  : <><rect x="3" y="3" width="18" height="7" rx="2" /><rect x="3" y="14" width="18" height="7" rx="2" /><path d="M7 6.5h.01M7 17.5h.01M12 6.5h5M12 17.5h5" /></>}</svg></span><span><strong>{endpoint.label}</strong><small>{service} · {local ? "This computer · " : ""}{address || "Set a server URL"}{discovered?.models.length ? ` · ${discovered.models.length} ${discovered.models.length === 1 ? "model" : "models"}` : ""}</small></span>
                <span className="sp-connection-badges">{selectedConnectionId === endpoint.id && <span className="sp-selected-badge">Selected</span>}<span className="sp-connection-health">{(() => {
                  // A selected or manually entered model is not evidence of availability.
                  const saved = savedDraft?.connections.endpoints.find(item => item.id === endpoint.id);
                  const changed = !saved || connectionAddresses(saved) !== connectionAddresses(endpoint) || saved.type !== endpoint.type || saved.model !== endpoint.model || Boolean(endpoint.apiKey || endpoint.removeKey);
                  if (testing === endpoint.id) return "Checking";
                  if (health[endpoint.id]) return health[endpoint.id];
                  if (changed) return "Not checked";
                  if (discovered?.error) return /No answer|fetch failed|ECONN|ENOTFOUND|EHOST|network|connection refused/i.test(discovered.error) ? "Offline" : "Needs attention";
                  if (discovered && selectedConnectionId === endpoint.id && selectedModel && !discovered.models.includes(selectedModel)) {
                    return "Selected model missing";
                  }
                  return discovered?.models.length ? "Server online" : "Not checked";
                })()}</span></span><span className="sp-connection-chevron" aria-hidden="true">⌄</span>
              </button>
              {expanded && <div className="sp-connection-editor" id={`connection-${endpoint.id}`}>
                <div className="sp-field-pair">
                  <label className="sp-agent-field"><span>Name</span><input value={endpoint.label} onChange={event => updateConnection(endpoint.id, { label: event.target.value })} /></label>
                  <label className="sp-agent-field"><span>Server type</span><select aria-label="Server type" value={endpoint.type} onChange={event => updateConnection(endpoint.id, { type: event.target.value as Connection["type"] })}><option value="ollama">Ollama</option><option value="openai">OpenAI-compatible</option><option value="anthropic">Anthropic Messages API</option></select></label>
                </div>
                <KeyField label="API key" configured={endpoint.keyConfigured} value={endpoint.apiKey} removed={endpoint.removeKey} onChange={(apiKey, removeKey) => updateConnection(endpoint.id, { apiKey, removeKey })} />
                {/^https:\/\/api\.x\.ai(?:\/|$)/i.test(endpoint.baseUrl) && <p className="sp-modal-note">
                  Grok uses an xAI API key. For an X.com Bearer Token,{" "}
                  <button type="button" className="sp-settings-link" onClick={() => setTab("search")}>open Search → X API</button>.
                </p>}
                {/* The local connection's field decides the window llama-server starts with and saves at once, as on Local models; elsewhere it only lowers the Agent setting. */}
                {endpoint.localServer ? <>
                  <ServerContextWindow value={endpoint.contextTokens} agent={settings.contextTokens} onSaved={windowSaved} />
                  <LocalWindowNote key={windowRevision} connection={endpoint} agent={settings.contextTokens} />
                </> : <ContextSelect label="Server context cap (optional)" value={endpoint.contextTokens} optional onChange={contextTokens => updateConnection(endpoint.id, { contextTokens, contextFrom: undefined, contextRequested: undefined })} />}
                <label className="sp-agent-field"><span>Reasoning</span><select aria-label="Reasoning" value={endpoint.type === "anthropic" ? "off" : endpoint.reasoning || "auto"} disabled={endpoint.type === "anthropic"} onChange={event => updateConnection(endpoint.id, { reasoning: event.target.value as ReasoningChoice })}>
                  {reasoning.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
                <p className="sp-modal-note">{endpoint.type === "anthropic" ? ANTHROPIC_REASONING_NOTE : reasoning.note}</p>
                <ConnectionAdvancedOptions connection={endpoint} onChange={patch => updateConnection(endpoint.id, patch)}
                  onUrlChanged={() => void testConnection(endpoint)} />
                <div className="sp-connection-test"><button type="button" disabled={Boolean(testing)} onClick={() => void testConnection(endpoint)}>{testing === endpoint.id ? "Checking…" : "Test connection"}</button><span role="status">{testResults[endpoint.id]}</span>
                  <button type="button" className="sp-settings-link" disabled={connections.endpoints.length === 1} onClick={() => setConnections({ ...connections, endpoints: connections.endpoints.filter(item => item.id !== endpoint.id), xSearchEndpoint: connections.xSearchEndpoint === endpoint.id ? "" : connections.xSearchEndpoint, imageEndpoint: connections.imageEndpoint === endpoint.id ? "" : connections.imageEndpoint })}>Remove connection</button>
                </div>
              </div>}
            </section>;
          })}</div>
          <label className="sp-check-field"><input type="checkbox" checked={connections.ollamaDiscovery !== false} onChange={event => setConnections({ ...connections, ollamaDiscovery: event.target.checked })} /><span>Find Ollama on the local network<small>Available models appear in the model picker.</small></span></label>
          <details className="sp-help-details"><summary>Network discovery details</summary><p>Checks this computer and up to two nearby private network segments on port 11434. Ollama must allow network connections. Add other servers by URL in Advanced options.</p></details>
        </div></SettingsPane>
        <SettingsPane active={tab === "services"}><div className="sp-agent-fields">
          <p className="sp-modal-note">Jev can help route work, suggest tools and review the final answer against evidence.</p>
          <label className="sp-agent-field"><span>Use Jev</span><input type="checkbox" checked={settings.typeSafeEnabled} onChange={event => setSettings({ ...settings, typeSafeEnabled: event.target.checked })} /></label>
          <p className="sp-modal-note">Choose routing, suggestions and final review separately in each agent’s settings under Answer checks.</p>
          <JevServiceFields settings={settings} onChange={setSettings} typeSafe={<><KeyField label="TypeSafe API key" configured={keyConfigured} value={typeSafeKey} removed={removeTypeSafeKey} onChange={(key, removed) => { setTypeSafeKey(key); setRemoveTypeSafeKey(removed); if (removed) setSettings({ ...settings, typeSafeEnabled: false }); }} />
            <label className="sp-agent-field"><span>Jev model version</span><input value={settings.typeSafeModel} onChange={event => setSettings({ ...settings, typeSafeModel: event.target.value })} /></label></>} />
          <p className="sp-modal-note">Jev checks answers against recorded results and task criteria. A specific finding can prompt the agent to check a source or correct its answer; the original answer stays in history. Uncertainty alone does not start a correction. Unresolved concerns are marked for your review. The default jev-1.13.0 is the version these checks were written for; jev-latest follows new releases, whose judgments can shift.</p>
          <details className="sp-help-details"><summary>What Jev reviews</summary><p>Jev receives the request, recent conversation context, draft answer and bounded tool evidence. Known application secrets are redacted. It does not search the web itself or independently confirm that a news report is true. It cannot inspect images, so an answer that rests on the shared screen or a Chrome tab alone is not sent to it and is marked "Jev: Not checked". Builds and file checks are verified by the tools that run them.</p><p>A supported judgment applies only to the supplied criteria and evidence. An inconclusive judgment is neither a pass nor a confirmed error. The current probability thresholds are conservative defaults, not a measured accuracy guarantee.</p></details>
        </div></SettingsPane>
        <SettingsPane active={tab === "search"}><div className="sp-agent-fields">
          <h3>X API · public posts</h3>
          <p className="sp-modal-note">One agent can read public posts by link or search the last 7 days.
            X charges for usage. Each search requests up to 10 posts. Saving makes no requests to X.</p>
          <label className="sp-agent-field"><span>X API agent</span>
            <select aria-label="X API agent" value={connections.removeXApiToken ? "" : connections.xApiBotId || ""}
              disabled={connections.removeXApiToken} onChange={event => setConnections({ ...connections, xApiBotId: event.target.value })}>
              <option value="">Disabled</option>
              {connections.xApiBotId && !xApiAgents.some(bot => bot.id === connections.xApiBotId)
                && <option value={connections.xApiBotId} disabled>Agent unavailable</option>}
              {xApiAgents.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
            </select>
          </label>
          <KeyField label="X API Bearer Token" placeholder="Paste the app-only Bearer Token" configured={!!connections.xApiTokenConfigured}
            value={connections.xApiBearerToken} removed={connections.removeXApiToken}
            onChange={(xApiBearerToken, removeXApiToken) => setConnections({ ...connections, xApiBearerToken, removeXApiToken })} />
          <p className="sp-modal-note">X Developer Console → Apps → your app → Keys &amp; Tokens → App-only authentication → Bearer Token → Generate.
            The Consumer Key is for a different flow.</p>
          {keyProtection !== "os" && <p className="sp-modal-note">OS encryption is unavailable. Saved keys are stored in plain text on this device.</p>}
          <h3>X.com research via Grok</h3>
          <p className="sp-modal-note">Optional. Uses the model provider’s own API key. The X API agent above always uses direct access instead.</p>
          <div className="sp-profile-actions"><button type="button" onClick={() => addConnection("nvidia", true)}>Use NVIDIA Inference</button><button type="button" onClick={() => addConnection("xai", true)}>Use direct xAI</button></div>
          <label className="sp-agent-field"><span>X Search connection</span><select aria-label="X Search connection" value={connections.xSearchEndpoint} onChange={event => {
            const endpoint = connections.endpoints.find(item => item.id === event.target.value);
            setConnections({ ...connections, xSearchEndpoint: event.target.value, xSearchModel: endpoint?.model || connections.xSearchModel });
          }}><option value="">Disabled</option>{connections.endpoints.filter(endpoint => endpoint.type !== "anthropic").map(endpoint => <option key={endpoint.id} value={endpoint.id}>{endpoint.label}</option>)}</select></label>
          {xConnection && <><KeyField label="API key for X Search" configured={xConnection.keyConfigured} value={xConnection.apiKey} removed={xConnection.removeKey} onChange={(apiKey, removeKey) => updateConnection(xConnection.id, { apiKey, removeKey })} />
            <p className="sp-modal-note">{xConnection.label} · {xConnection.baseUrl}. This is the same key as in Connections; changes here update that connection.</p></>}
          <label className="sp-agent-field"><span>X Search model</span><input value={connections.xSearchModel} onChange={event => setConnections({ ...connections, xSearchModel: event.target.value })} /></label>
          <p className="sp-modal-note">Read posts, profiles and threads with source links.</p><details className="sp-help-details"><summary>Supported connections</summary><p>Uses the selected connection’s key and sends only the search request. Requires Responses API with x_search support. Direct xAI supports it; NVIDIA gateway support has not been verified. Publishing and account actions require a separate X API integration.</p></details>
          <h3>Web search</h3>
          {/* The saved key was refused (lib/tools/search.ts). Until it is replaced, or saved again, searches come from DuckDuckGo. */}
          {connections.searchKeyRejected && connections.searchKeyRejected.provider === connections.searchProvider && <p className="sp-modal-warn" role="alert">
            {connections.searchKeyRejected.message} Since {new Date(connections.searchKeyRejected.since).toLocaleString()}, the agent searches with DuckDuckGo instead. Replace the key and save.</p>}
          <label className="sp-agent-field"><span>Search provider</span><select aria-label="Search provider" value={connections.searchProvider} onChange={event => updateSearch({ searchProvider: event.target.value as ConnectionSettings["searchProvider"] })}><option value="duckduckgo">DuckDuckGo · no key</option><option value="ollama">Ollama</option><option value="google-cse">Google · Custom Search API</option><option value="google">Google · via Serper</option><option value="brave">Brave Search</option><option value="searxng">SearXNG</option></select></label>
          {connections.searchProvider === "ollama" && <>
            <KeyField label="Ollama search API key" required configured={Boolean(connections.ollamaSearchKeyConfigured)} value={connections.ollamaSearchApiKey} removed={connections.removeOllamaSearchKey} onChange={(ollamaSearchApiKey, removeOllamaSearchKey) => updateSearch({ ollamaSearchApiKey, removeOllamaSearchKey })} />
            <p className="sp-modal-note">Uses web search hosted by Ollama with any chat model. Requires an <a href="https://ollama.com/settings/keys" target="_blank" rel="noreferrer">Ollama account API key</a>. Search queries are sent to ollama.com. A local Ollama server alone does not provide this service.</p>
            <button type="button" className="sp-settings-link" disabled={Boolean(testing)} onClick={() => void testSearch()}>{testing === ollamaSearchTest ? "Testing search..." : "Test Ollama search"}</button>
            <p className="sp-modal-note">The test sends one sample search for “Ollama” and does not save your changes.</p>
            {testResults[ollamaSearchTest] && <p className="sp-modal-note" role="status">{testResults[ollamaSearchTest]}</p>}
          </>}
          {connections.searchProvider === "google-cse" && <><KeyField label="Google Search API key" configured={Boolean(connections.googleKeyConfigured)} value={connections.googleApiKey} removed={connections.removeGoogleKey} onChange={(googleApiKey, removeGoogleKey) => setConnections({ ...connections, googleApiKey, removeGoogleKey })} />
            <label className="sp-agent-field"><span>Search engine ID (cx)</span><input aria-label="Search engine ID (cx)" value={connections.googleSearchEngineId || ""} onChange={event => setConnections({ ...connections, googleSearchEngineId: event.target.value })} /></label>
            <p className="sp-modal-note">100 queries per day are free for existing customers. Results follow your Programmable Search Engine configuration. Google has closed this API to new customers and ends it on January 1, 2027. <a href="https://developers.google.com/custom-search/v1/overview" target="_blank" rel="noreferrer">Google API details</a></p></>}
          {connections.searchProvider === "google" && <><KeyField label="Serper API key" configured={Boolean(connections.serperKeyConfigured)} value={connections.serperApiKey} removed={connections.removeSerperKey} onChange={(serperApiKey, removeSerperKey) => setConnections({ ...connections, serperApiKey, removeSerperKey })} />
            <p className="sp-modal-note">Google results are retrieved through <a href="https://serper.dev" target="_blank" rel="noreferrer">Serper</a>, a separate service. Use its API key, not a Gemini or Google Cloud key. Only the search query is sent to this service. Google's original Custom Search API is closed to new customers.</p></>}
          {connections.searchProvider === "brave" && <KeyField label="Brave API key" configured={connections.braveKeyConfigured} value={connections.braveApiKey} removed={connections.removeBraveKey} onChange={(braveApiKey, removeBraveKey) => setConnections({ ...connections, braveApiKey, removeBraveKey })} />}
          {connections.searchProvider === "searxng" && <label className="sp-agent-field"><span>SearXNG URL</span><input type="url" value={connections.searxngUrl} onChange={event => setConnections({ ...connections, searxngUrl: event.target.value })} /></label>}
        </div></SettingsPane>
        <SettingsPane active={tab === "agent"}><div className="sp-agent-fields">
          <p className="sp-modal-note">Control what agents can do and which data they keep.</p>
          {/* The guide and the approval card sent people here for this, and it was not here (audit 2026-10-21). */}
          <label className="sp-agent-field"><span>Approvals</span><select aria-label="Approvals" value={settings.approvalMode} onChange={event => setSettings({ ...settings, approvalMode: event.target.value === "auto" ? "auto" : "ask" })}>
            <option value="ask">Ask before file changes and commands</option><option value="auto">Auto · run them without asking</option></select></label>
          <p className="sp-modal-note">Applies to every bot from its next action. In Auto, file writes, edits and commands run directly; destructive commands, paid actions, handoffs and commands reaching beyond the workspace still ask, and so do page fetches, MCP calls and commands after the chat has read Gmail, Drive or Calendar content, and commands in a scheduled run that read the web, unless you turned that off for the task in its editor. The Approvals switch in chat changes the same setting.</p>
          <label className="sp-check-field"><input type="checkbox" checked={settings.saveAttachments !== false} onChange={event => setSettings({ ...settings, saveAttachments: event.target.checked })} /><span>Save chat attachments into the workspace (attachments/)<small>A file you attach is copied unchanged into the chat&apos;s workspace when you send the message, so the agent can open it with its file tools and commands. An existing file is never overwritten. When off, attachments are only read into the conversation.</small></span></label>
          <label className="sp-check-field">
            <input type="checkbox" checked={settings.keepTeamOutcomes !== false}
              onChange={event => setSettings({ ...settings, keepTeamOutcomes: event.target.checked })} />
            <span>Keep outcome counts of deleted chats<small>When you delete a chat, the app keeps how its runs went as numbers: which bot and model
              worked in which role, how each run ended, when, how many requests and tokens it used, and what it met on the way: which of the
              app&apos;s safeguards acted and which of its tools failed, and how often. No title, message, file name or other text is kept, and nothing
              of a chat you delete together with what the bots learned from it. The team outcome report and the experience book read these counts,
              and a bot that delegates is told from them how its teammates&apos; tasks ended. Turning this off deletes the counts kept so far.</small></span>
          </label>
          <HybridAgentSettings value={settings.hybridAgents} choices={choices}
            onChange={hybridAgents => setSettings({ ...settings, hybridAgents })} />
          <DevelopmentSettings />
          <ContextSelect value={settings.contextTokens} onChange={contextTokens => setSettings({ ...settings, contextTokens: contextTokens || 32768 })} />
          <p className="sp-modal-note">Applies to all agents. 32k is a practical start; larger windows need more memory. For a local model, the Server context window in Local models can override this setting.</p>
          <details className="sp-advanced"><summary>Advanced settings</summary>
          {numeric("unattendedRequestsPerHour", "Model requests per hour without you (0 = no limit)", 0, 10000)}
          <UnattendedWorkSettings settings={settings} onChange={setSettings} />
          {numeric("maxTaskRequests", "Model requests per task (0 = no limit)", 0, 1000)}
          <p className="sp-modal-note">The main bot, workers, retries and auxiliary model calls share this allowance across all attempts. Set 0 to remove the fixed request limit. Usage is still recorded. Changes apply to new tasks unless you select the option below.</p>
          <label className="sp-check-field"><input type="checkbox" checked={applyTaskLimitToExisting} onChange={event => setApplyTaskLimitToExisting(event.target.checked)} /><span>Apply the request limit to unfinished tasks too<small>Keeps their recorded usage and work. Saving does not restart a stopped task.</small></span></label>
          {numeric("maxRounds", "Tool rounds per attempt (0 = Auto)", 0, 100)}{numeric("maxRunSeconds", "Time per attempt (seconds; 0 = no limit)", 0, 7200)}
          {numeric("maxOutputTokens", "Generation per response (tokens)", 128, 65536)}
          <p className="sp-modal-note">The generation limit applies to each model response, including thinking and tool arguments such as file contents. 16k is recommended for coding; a small limit can stop the model before it writes a file. It is reduced automatically for smaller context windows. Time and tool rounds limit each attempt.</p>
          <p className="sp-modal-note">Auto keeps working within the task’s allowance, without a separate 20- or 40-round cutoff. A value above zero sets an explicit attempt limit. With no request or time limit, the agent works until it finishes, you stop it, or it needs attention. Approvals and repeated-error checks still apply.</p>
          <button type="button" className="sp-settings-link" onClick={() => { setSettings({ ...settings, maxTaskRequests: 0, maxRounds: 0, maxRunSeconds: 0 }); setApplyTaskLimitToExisting(true); }}>Remove request and time limits</button>
          <label className="sp-agent-field"><span>History summaries (optional)</span><select aria-label="History summaries (optional)" value={selected} onChange={event => {
            const [reducerEndpoint, reducerModel] = event.target.value ? JSON.parse(event.target.value) : ["", ""];
            setSettings({ ...settings, reducerEndpoint, reducerModel });
          }}><option value="">Excerpts only · no extra model</option>{selected && !choices.some(choice => choice.value === selected) && <option value={selected}>{settings.reducerEndpoint} / {settings.reducerModel} (unavailable)</option>}{choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label>
          <p className="sp-modal-note">When enabled, older evidence and conversation excerpts are sent to this model for summaries. Full history remains on this machine. Commands run with your account permissions.</p>
          <button type="button" className="sp-settings-link" onClick={() => setSettings({ ...settings, maxTaskRequests: 160, maxRounds: 0, maxRunSeconds: RECOMMENDED_RUN_SECONDS, maxOutputTokens: RECOMMENDED_OUTPUT_TOKENS, reducerEndpoint: "", reducerModel: "" })}>Restore recommended limits</button>
          </details>
          <p className="sp-modal-note">Agents keep working when you switch chats or reload the page. Keep the application server running. Stop cancels the selected chat's run.</p>
        </div></SettingsPane>
      </fieldset></DraftRegistry.Provider> : <p>Loading settings…</p>}
      </div>
      <footer>
        {leaving && dirty ? <div className="sp-settings-leave" ref={leaveBar} role="group" aria-label="Unsaved changes">
          <span role="alert">Unsaved changes in {pending || "Settings"}. Save before leaving?</span>
          <div className="sp-footer-actions">
            <button type="button" className="is-primary" disabled={saving || Boolean(testing)} onClick={() => void save(true)}>
              {saving ? "Saving…" : "Save settings"}
            </button>
            <button type="button" disabled={saving} onClick={finish}>Discard changes</button>
            <button type="button" disabled={saving} onClick={() => setLeaving(false)}>Keep editing</button>
          </div>
        </div> : <>
          <span role="status">{saving || ui.saving ? "Saving…" : dirty ? "Unsaved changes in " + (pending || "Settings")
            : tab === "appearance" ? (ui.error ? "Could not save appearance." : "Appearance saves automatically.")
            : saved ? "Settings saved." : tab === "local" ? "Downloads stay on disk. Server settings apply on load."
            : tab === "speech" ? "Voice settings apply after Save voice. Playback and dictation switches save immediately."
            : tab === "diagnostics" ? "Copy the report to share installation details with support."
            : tab === "backups" ? "Restoring a backup replaces the active database."
            : tab === "transfer" ? "Review the changes before importing."
            : ["google", "mcp", "skills", "obsidian", "identity"].includes(tab) ? "Changes are saved in each editor."
            : tab === "about" ? "" : "Saved settings apply to new work."}</span>
          {dirty ? <button type="button" className="is-primary" disabled={saving || Boolean(testing)} onClick={() => void save()}>
            {saving ? "Saving…" : drafts.length > 1 || (drafts.length && globalDirty) ? "Save all changes" : "Save settings"}
          </button> : <button type="button" onClick={requestClose}>Done</button>}
        </>}
      </footer>
    </div>
  </section>;
}
