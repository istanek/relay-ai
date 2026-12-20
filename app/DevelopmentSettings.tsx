"use client";
import { useEffect, useState } from "react";
type Status = { automatic: boolean; arch: string; runtimes: { runtime: string; path: string | null; managed: boolean; installing: boolean; version: string }[] };
export default function DevelopmentSettings() {
  const [status, setStatus] = useState<Status | null>(null), [error, setError] = useState("");
  useEffect(() => { const controller = new AbortController(); fetch("/api/development-runtime", { signal: controller.signal }).then(async response => { if (!response.ok) throw new Error("Could not inspect development tools."); setStatus(await response.json()); }).catch(error => { if (!controller.signal.aborted) setError(error.message); }); return () => controller.abort(); }, []);
  return <details className="sp-advanced"><summary>Development environment</summary>
    <p className="sp-modal-note">For Python and Node.js tasks, the agent can prepare missing tools automatically. Ask for approval pauses before setup and dependency installation. Auto approval lets the agent proceed.</p>
    {status?.runtimes.map(item => <div className="sp-profile-note" key={item.runtime}><strong>{item.runtime === "python" ? "Python" : "Node.js"}</strong><p className="sp-modal-note">{item.installing ? "Preparing…" : item.path ? `${item.managed ? "Managed by Relay" : "Found on this device"} · verified when used` : `Not found · ${status.automatic ? `automatic ${item.version} setup available` : "manual installation needed"}`}</p>{item.path && <code style={{ overflowWrap: "anywhere" }}>{item.path}</code>}</div>)}
    {!status && <p className="sp-modal-note">{error || "Checking installed tools…"}</p>}
    <p className="sp-modal-note">Portable runtimes stay in the agent folder. Python packages use the workspace’s .venv; npm packages stay in the project. Existing environments are preserved. Other compilers, drivers and system installers may need separate setup.</p>
  </details>;
}
