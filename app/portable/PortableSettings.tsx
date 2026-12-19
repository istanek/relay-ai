"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { portableJson, type PortableConfig } from "./portableTypes";
import { normalizePortableConnectionImport } from "@/lib/integrations/portableConnectionImport";

type ConnectionTest = { status: string; message: string; model: string; latencyMs: number };
type SetupStep = "choose" | "saved" | "import" | "manual";

function ConnectionChoices({ stored, locked, choose }: { stored: boolean; locked: boolean; choose(step: SetupStep): void }) {
  return <div className="pf-choices">
    {stored && <button type="button" onClick={() => choose("saved")}>
      <strong>{locked ? "Unlock connection" : "Manage saved key"}</strong>
      <span>{locked ? "Use the password from your export." : "Lock or remove the saved connection."}</span>
    </button>}
    <button type="button" onClick={() => choose("import")}>
      <strong>Import connection from Relay AI</strong><span>Use an encrypted file and its password.</span>
    </button>
    <button type="button" onClick={() => choose("manual")}>
      <strong>Connect manually</strong><span>Set the server, model and optional API key.</span>
    </button>
  </div>;
}

/**
 * Escape is answered at the key and never becomes the dialog's cancel. A browser lets a page refuse a cancel only once:
 * the second Escape closed the dialog and left the settings mounted with nothing showing, their draft out of reach and
 * the Settings button opening nothing. On the window, because focus can be on nothing while the dialog shows (a field
 * that a save disables gives it up). A held key counts once, and a dialog shown above this one keeps its own Escape.
 * So does an input method: on macOS the Escape that only cancels a composition arrives as "Escape" with isComposing
 * or keyCode 229.
 */
function useDialogEscape(dialog: RefObject<HTMLDialogElement | null>, answer: () => void) {
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      const owner = event.target instanceof Element && event.target.closest("dialog");
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || event.defaultPrevented || (owner && owner !== dialog.current)) return;
      event.preventDefault();
      if (!event.repeat) answer();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  });
}

export default function PortableSettings({ config, onSaved, onClose }: {
  config: PortableConfig; onSaved: (value: PortableConfig) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const fileRevision = useRef(0);
  const testRevision = useRef(0);
  const testController = useRef<AbortController | null>(null);
  const [connection, setConnection] = useState(config.connection);
  const [apiKey, setApiKey] = useState("");
  const [keyChanged, setKeyChanged] = useState(false);
  const [commands, setCommands] = useState(config.bot.computerAccess.commands);
  const [folders, setFolders] = useState(config.bot.computerAccess.readFolders);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [manual, setManual] = useState(false);
  const [error, setError] = useState("");
  const [envelope, setEnvelope] = useState<unknown>(null);
  const [fileName, setFileName] = useState("");
  const [importPassword, setImportPassword] = useState("");
  const [unlockPassword, setUnlockPassword] = useState("");
  const [testing, setTesting] = useState(false);
  const [step, setStep] = useState<SetupStep>(config.vault?.locked ? "saved" : config.configured ? "manual" : "choose");
  const [forget, setForget] = useState(false);
  const [discard, setDiscard] = useState<"close" | "choose" | null>(null);
  const [testResult, setTestResult] = useState<ConnectionTest | null>(null);
  const clearTest = useCallback(() => {
    testRevision.current += 1;
    testController.current?.abort(); testController.current = null;
    setTesting(false); setTestResult(null);
  }, []);
  useEffect(() => { clearTest(); }, [config, clearTest]);
  useEffect(() => {
    const node = dialog.current;
    const previous = document.activeElement as HTMLElement | null;
    node?.showModal();
    heading.current?.focus();
    return () => { fileRevision.current += 1; testRevision.current += 1; testController.current?.abort(); node?.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  const connectionChanged = keyChanged || connection.baseUrl !== config.connection.baseUrl
    || connection.model !== config.connection.model || connection.type !== config.connection.type
    || connection.label !== config.connection.label;
  const dirty = step === "manual" && (connectionChanged || commands !== config.bot.computerAccess.commands
    || JSON.stringify(folders) !== JSON.stringify(config.bot.computerAccess.readFolders));
  const changeStep = (next: SetupStep) => {
    if (busy || picking) return;
    if (dirty) { setDiscard("choose"); return; }
    setError(""); setForget(false); setImportPassword(""); setUnlockPassword("");
    setStep(next); clearTest();
    requestAnimationFrame(() => { heading.current?.focus(); dialog.current?.querySelector(".pf-settings-body")?.scrollTo(0, 0); });
  };
  const close = () => {
    if (busy || picking) return;
    if (dirty) setDiscard("close");
    else onClose();
  };
  const escape = () => { if (discard) setDiscard(null); else close(); };
  useDialogEscape(dialog, escape);
  const testDisabledReason = config.vault?.locked ? "Unlock the saved connection first."
    : connectionChanged ? "Save your connection changes before testing."
    : config.requiresKey && !config.connection.hasKey ? "Import the encrypted connection or save its API key before testing."
    : !config.configured ? "Save or import a connection first." : "";
  const testConnection = async () => {
    if (busy || picking || testController.current || testDisabledReason) return;
    const controller = new AbortController(), revision = ++testRevision.current;
    testController.current = controller;
    setTesting(true); setTestResult(null); setError("");
    const started = performance.now();
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 35000);
    try {
      const data = await portableJson<{ test: ConnectionTest }>("/api/portable", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "test" }), signal: controller.signal,
      });
      if (revision !== testRevision.current || controller.signal.aborted) return;
      if (!data.test || typeof data.test.status !== "string" || typeof data.test.message !== "string"
        || typeof data.test.model !== "string" || !Number.isFinite(data.test.latencyMs) || data.test.latencyMs < 0) {
        throw new Error("The connection test returned an invalid response. Try again.");
      }
      setTestResult(data.test);
    } catch (caught) {
      if (revision === testRevision.current && (!controller.signal.aborted || timedOut)) {
        setTestResult({ status: timedOut ? "timeout" : "unavailable", model: config.connection.model,
          message: timedOut ? "The connection test timed out. Check the server and try again."
            : caught instanceof Error ? caught.message : "Could not reach the connection test. Try again.",
          latencyMs: performance.now() - started });
      }
    } finally {
      clearTimeout(timeout);
      if (revision === testRevision.current) { testController.current = null; setTesting(false); }
    }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || picking || testController.current || step !== "manual") return;
    clearTest();
    setBusy(true); setError("");
    try {
      const next = await portableJson<PortableConfig>("/api/portable", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ connection: { baseUrl: connection.baseUrl.trim(), model: connection.model.trim(), type: connection.type,
          ...(connection.label ? { label: connection.label } : {}),
          ...(keyChanged ? { apiKey } : {}) }, commands, readFolders: folders.map(folder => folder.trim()) }),
      });
      setApiKey(""); onSaved(next);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not save settings."); }
    finally { setBusy(false); }
  };
  const vaultAction = async (action: "import" | "unlock" | "lock" | "forget") => {
    if (busy || picking || testController.current) return;
    clearTest();
    const password = action === "import" ? importPassword : unlockPassword;
    if ((action === "import" || action === "unlock") && new TextEncoder().encode(password).length > 1024) { setError("The connection password is too long (maximum 1,024 UTF-8 bytes)."); return; }
    setBusy(true); setError("");
    try {
      const next = await portableJson<PortableConfig>("/api/portable", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ...(action === "import" ? { envelope, password: importPassword } : action === "unlock" ? { password: unlockPassword } : {}) }),
      });
      setApiKey(""); setEnvelope(null); setFileName(""); onSaved(next);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not update the saved connection."); }
    finally { setBusy(false); setImportPassword(""); setUnlockPassword(""); }
  };
  const addFolder = async () => {
    if (picking || busy || testController.current || folders.length >= 8) return;
    setPicking(true); setError("");
    try {
      const selected = await portableJson<{ canBrowse: boolean; folder: string | null }>("/api/bots/folders", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ current: folders.at(-1) }),
      });
      if (!selected.canBrowse) { setManual(true); setFolders(current => [...current, ""]); }
      else if (selected.folder) {
        const path = selected.folder;
        const normalized = (value: string) => value.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
        setFolders(current => current.some(folder => normalized(folder) === normalized(path)) ? current : [...current, path]);
      }
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not choose a folder."); }
    finally { setPicking(false); }
  };
  return <dialog ref={dialog} className="pf-settings" aria-labelledby="portable-settings-title" closedby="none"
    onCancel={event => { event.preventDefault(); escape(); }}>
    <form onSubmit={event => void save(event)}>
      <header><h2 id="portable-settings-title" ref={heading} tabIndex={-1}>Connection & access</h2>
        <button type="button" className="pf-icon-button pf-close" aria-label="Close settings" disabled={busy || picking} onClick={close}>
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>
      </header>
      <div className="pf-settings-body">
        {step === "choose" && <ConnectionChoices stored={config.vault?.stored} locked={config.vault?.locked} choose={changeStep} />}
        {step === "saved" && config.vault?.stored && <fieldset disabled={busy || picking || testing} className="pf-vault">
          <legend>Saved encrypted connection</legend>
          {config.connection.label && <p>{config.connection.label}</p>}
          {config.vault.locked ? <>
            <p className="pf-note">Unlock the connection exported from Relay AI to use the same API key.</p>
            <label>Connection password<input type="password" autoComplete="current-password" value={unlockPassword} maxLength={1024}
              onChange={event => setUnlockPassword(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); if (unlockPassword) void vaultAction("unlock"); } }} /></label>
            <button type="button" className="pf-primary" disabled={!unlockPassword} onClick={() => void vaultAction("unlock")}>{busy ? "Unlocking." : "Unlock connection"}</button>
          </> : <>
            <p className="pf-note">Your saved key is unlocked for this launch. You can lock it now; closing Fixer also locks it.</p>
            <button type="button" onClick={() => void vaultAction("lock")}>Lock connection</button>
          </>}
          {forget ? <div role="group" aria-label="Forget saved key">
            <p className="pf-note">This removes the saved connection from Fixer. Your encrypted exports and provider key remain valid.</p>
            <button type="button" onClick={() => setForget(false)}>Keep key</button>
            <button type="button" className="pf-text-button pf-forget" onClick={() => void vaultAction("forget")}>Forget saved key</button>
          </div> : <button type="button" className="pf-text-button pf-forget" onClick={() => setForget(true)}>Forget saved key…</button>}
        </fieldset>}
        {step === "import" && <div className="pf-import">
          <fieldset disabled={busy || picking || testing}>
            <legend>Import connection from Relay AI</legend>
            <p className="pf-note">Choose <strong>spark-portable-connection.json</strong> from your downloads
              or <strong>Fixer connection.json</strong> from your exported Fixer folder.</p>
            <input ref={importInput} type="file" accept=".json,application/json" className="pf-file-input" aria-label="Encrypted connection file" onChange={async event => {
              const file = event.target.files?.[0]; event.target.value = "";
              const revision = ++fileRevision.current;
              setEnvelope(null); setFileName(""); setImportPassword(""); setError("");
              if (!file) return;
              try {
                if (file.size > 128 * 1024) throw new Error("Connection file is too large (maximum 128 KiB).");
                const parsed: unknown = JSON.parse(await file.text());
                if (revision !== fileRevision.current) return;
                const candidate = normalizePortableConnectionImport(parsed);
                setEnvelope(candidate); setFileName(file.name);
              } catch (caught) { if (revision === fileRevision.current) setError(caught instanceof SyntaxError ? "Choose a valid encrypted connection JSON file." : caught instanceof Error ? caught.message : "Could not read the file."); }
            }} />
            <button type="button" onClick={() => importInput.current?.click()}>Choose encrypted connection file</button>
            {fileName && <p className="pf-note" role="status">{fileName}</p>}
            {envelope !== null && <>
              <label>Import password<input type="password" autoComplete="current-password" value={importPassword} maxLength={1024} onChange={event => setImportPassword(event.target.value)}
                onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); if (importPassword) void vaultAction("import"); } }} /></label>
              <button type="button" disabled={!importPassword} onClick={() => void vaultAction("import")}>{busy ? "Importing connection." : "Import and unlock"}</button>
            </>}
            <p className="pf-note">The encrypted key stays in this portable folder. The password is not saved. Import replaces the connection; save any computer-access changes separately.</p>
            <details><summary>Where do I find my file?</summary>
              <p className="pf-note">In Relay AI, open Settings → Import &amp; export → Portable Fixer → Export connection only.</p>
              <p className="pf-note">For older exports, use <code>profile/portable.json</code> from a copy that still holds your saved key.</p>
            </details>
          </fieldset>
        </div>}
        {step === "manual" && <>
        <fieldset disabled={busy || picking} onChangeCapture={clearTest}>
          <legend>Model connection</legend>
          <button type="button" className="pf-preset" onClick={() => {
            clearTest();
            const baseUrl = "https://inference-api.nvidia.com/v1";
            if (connection.baseUrl !== baseUrl || connection.type !== "openai") { setApiKey(""); setKeyChanged(true); }
            setConnection(current => ({ ...current, baseUrl, type: "openai", label: "NVIDIA Inference" }));
          }}>Use NVIDIA Inference</button>
          <label>API format<select value={connection.type} onChange={event => { setConnection(current => ({ ...current, type: event.target.value as PortableConfig["connection"]["type"], label: undefined })); setApiKey(""); setKeyChanged(true); }}>
            <option value="openai">OpenAI-compatible</option><option value="ollama">Ollama</option><option value="anthropic">Anthropic</option>
          </select></label>
          <label>Base URL<input type="url" required value={connection.baseUrl} autoComplete="off" placeholder="http://localhost:11434/v1"
            onChange={event => { setConnection(current => ({ ...current, baseUrl: event.target.value, label: undefined })); setApiKey(""); setKeyChanged(true); }} /></label>
          <label>Model<input required value={connection.model} maxLength={300} autoComplete="off" placeholder="Enter the model ID" onChange={event => setConnection(current => ({ ...current, model: event.target.value }))} /></label>
          <label>API key <span className="pf-muted">(if required)</span><input type="password" value={apiKey} autoComplete="new-password" spellCheck={false}
            placeholder={connection.hasKey && !keyChanged ? "Key available for this app session" : "Enter a key for this app session"}
            onChange={event => { setApiKey(event.target.value); setKeyChanged(true); }} /></label>
          <p className="pf-note">A manually entered key stays in memory until you close Fixer.</p>
          {connection.hasKey && !keyChanged && <button type="button" className="pf-text-button" onClick={() => { clearTest(); setApiKey(""); setKeyChanged(true); }}>{config.vault?.stored ? "Clear key and saved connection on save" : "Clear session key"}</button>}
          {config.vault?.stored && <p className="pf-note">Changing the server, model or key removes the saved encrypted connection when you save. Import it again to restore it.</p>}
          <div className="pf-connection-test">
            <button type="button" disabled={testing || Boolean(testDisabledReason)} aria-describedby={testDisabledReason ? "portable-test-hint" : undefined}
              onClick={() => void testConnection()}>{testing ? "Testing connection…" : "Test connection"}</button>
            {testDisabledReason && <p id="portable-test-hint" className="pf-note">{testDisabledReason}</p>}
            {testResult && !testDisabledReason && <p className={testResult.status === "ok" ? "pf-test-success" : "pf-error"}
              role={testResult.status === "ok" ? "status" : "alert"}>{testResult.message}{" "}<span className="pf-test-latency">{(testResult.latencyMs / 1000).toFixed(1)} s</span></p>}
          </div>
        </fieldset>
        <fieldset disabled={busy || picking || testing}>
          <legend>Computer access</legend>
          <label className="pf-check"><input type="checkbox" checked={commands === "ask"} onChange={event => setCommands(event.target.checked ? "ask" : "disabled")} />Allow repair commands</label>
          <p className="pf-note">Read-only diagnostics are available by default. Every command or runtime installation needs your approval. Commands use your normal Windows access, including outside the folders below; no administrator rights are granted automatically.</p>
          <span className="pf-label">Additional read-only folders</span>
          {folders.map((folder, index) => <div className="pf-folder-row" key={index}>
            <input aria-label={`Read-only folder ${index + 1}`} value={folder} required maxLength={4096} placeholder="Absolute folder path"
              onChange={event => setFolders(current => current.map((path, at) => at === index ? event.target.value : path))} />
            <button type="button" className="pf-icon-button" aria-label={`Remove folder ${index + 1}`} onClick={() => setFolders(current => current.filter((_, at) => at !== index))}>×</button>
          </div>)}
          <button type="button" disabled={folders.length >= 8 || folders.some(folder => !folder.trim())} onClick={() => void addFolder()}>{picking ? "Choosing folder…" : "Add folder"}</button>
          <p className="pf-note">{manual ? "No desktop picker is available. Enter an absolute local path. " : ""}Up to eight folders. Access changes only when you save. Folder access and repair permission reset when the portable app closes.</p>
        </fieldset>
        </>}
      </div>
      {error && <p className="pf-error" role="alert">{error}</p>}
      <footer>
        {discard && dirty ? <>
          <span role="alert">Discard changes?</span>
          <button type="button" disabled={busy || picking} onClick={() => {
            if (discard === "close") { onClose(); return; }
            setConnection(config.connection); setApiKey(""); setKeyChanged(false);
            setCommands(config.bot.computerAccess.commands); setFolders(config.bot.computerAccess.readFolders);
            setDiscard(null); setStep("choose"); setError(""); clearTest(); heading.current?.focus();
          }}>Discard</button>
          <button type="button" onClick={() => setDiscard(null)}>Keep editing</button>
        </> : <>
          {step !== "choose" && <button type="button" className="pf-text-button" disabled={busy || picking}
            onClick={() => changeStep("choose")}>{config.configured || step === "saved" ? "Other options" : "Back"}</button>}
          <button type="button" disabled={busy || picking} onClick={close}>Cancel</button>
        </>}
        {step === "manual" && <button className="pf-primary" type="submit" disabled={busy || picking || testing}>
          {busy ? "Saving…" : "Save settings"}
        </button>}
      </footer>
    </form>
  </dialog>;
}
