"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Settings > Voice. The runtime is whisper.cpp, installed into this profile the same way llama.cpp is, and the page's
 * job is to be honest about the trade: the models differ by hundreds of megabytes and by how well they hear a language
 * that is not English, so both are on screen before anything downloads.
 */
type Install = { phase: string; message: string; downloaded: number; total: number; error?: string };
type Status = {
  install: Install;
  installed: { release: string; backend: string; arch: string; model: string } | null;
  support: { automatic: boolean; reason: string };
  models: { name: string; bytes: number; note: string }[];
  language: string;
  autoStop: boolean;
};

const SIZE = (bytes: number) => `${bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + " GB" : Math.round(bytes / 1024 ** 2) + " MB"}`;
const BUSY = ["checking", "downloading", "extracting", "verifying"];

/** The languages worth a name of their own here; everything else is what `auto` is for. */
const LANGUAGES: [string, string][] = [["auto", "Detect for each recording"], ["cs", "Czech"], ["en", "English"], ["sk", "Slovak"], ["de", "German"], ["pl", "Polish"]];

export default function SpeechSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [chosen, setChosen] = useState("base");
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const read = useCallback(async () => {
    try {
      const response = await fetch("/api/speech", { cache: "no-store" });
      const next = await response.json();
      if (!response.ok) throw new Error(next.error || "Could not read the speech settings.");
      setStatus(next);
      if (next.installed?.model) setChosen(next.installed.model);
      return next as Status;
    } catch (failure) { setError((failure as Error).message); return null; }
  }, []);

  useEffect(() => { void read(); }, [read]);

  // Polled only while something is happening: a download has a number that moves, and an idle page should not ask.
  useEffect(() => {
    const busy = status && BUSY.includes(status.install.phase);
    if (busy && !timer.current) timer.current = setInterval(() => void read(), 700);
    if (!busy && timer.current) { clearInterval(timer.current); timer.current = null; }
    return () => { if (timer.current) { clearInterval(timer.current); timer.current = null; } };
  }, [status, read]);

  async function act(body: Record<string, unknown>) {
    setError("");
    try {
      const response = await fetch("/api/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const next = await response.json();
      if (!response.ok) throw new Error(next.error || "That did not work.");
      setStatus(next);
    } catch (failure) { setError((failure as Error).message); }
  }

  if (!status) return <div className="sp-agent-fields"><p className="sp-modal-note">{error || "Reading…"}</p></div>;

  const { install, installed, support, models } = status;
  const busy = BUSY.includes(install.phase);
  const progress = install.total ? Math.min(100, Math.round(100 * install.downloaded / install.total)) : 0;
  const selected = models.find(model => model.name === chosen);

  return (
    <div className="sp-agent-fields">
      <p className="sp-modal-note">
        Dictate into the composer with the microphone button. Recognition runs on this machine with whisper.cpp:
        the recording never leaves it, and nothing is kept once the words come back.
      </p>

      {!support.automatic && <p className="sp-modal-note" role="alert">{support.reason}</p>}

      {installed
        ? <p className="sp-modal-note" role="status">
            <strong>Installed.</strong> {installed.model} · whisper.cpp {installed.release} · {installed.backend} · Windows {installed.arch}
          </p>
        : <p className="sp-modal-note">Not installed yet.</p>}

      <label className="sp-agent-field"><span>Model</span>
        <select aria-label="Speech model" value={chosen} disabled={busy} onChange={event => setChosen(event.target.value)}>
          {models.map(model => <option key={model.name} value={model.name}>{model.name} · {SIZE(model.bytes)}{installed?.model === model.name ? " · installed" : ""}</option>)}
        </select>
      </label>
      {selected && <p className="sp-modal-note">{selected.note}</p>}

      <label className="sp-agent-field"><span>Spoken language</span>
        <select aria-label="Spoken language" value={status.language} onChange={event => void act({ action: "language", language: event.target.value })}>
          {LANGUAGES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select>
      </label>
      <p className="sp-modal-note">Detection costs a fraction of a second per recording. Naming the language is faster and a little more accurate when you always dictate in the same one.</p>

      <label className="sp-agent-field"><span>Stop when I stop speaking</span>
        <input type="checkbox" aria-label="Stop when I stop speaking" checked={status.autoStop !== false}
          onChange={event => void act({ action: "auto-stop", autoStop: event.target.checked })} />
      </label>
      <p className="sp-modal-note">
        The recording ends after about a second and a half of silence. It measures the room first, so a fan or an open
        window raises the bar rather than ending every recording — but a quiet voice in a loud room can still be cut
        short. The microphone button always stops it too, and Esc throws a recording away.
      </p>

      {busy && <p className="sp-modal-note" role="status">{install.message}{install.total ? ` · ${progress}%` : ""}</p>}
      {install.phase === "failed" && install.error && <p className="sp-modal-note" role="alert">{install.error}</p>}
      {error && <p className="sp-modal-note" role="alert">{error}</p>}

      <div className="sp-agent-field">
        <span />
        <span>
          {busy
            ? <button type="button" onClick={() => void act({ action: "cancel" })}>Cancel</button>
            : <button type="button" disabled={!support.automatic} onClick={() => void act({ action: "install", model: chosen })}>
                {installed ? (installed.model === chosen ? "Reinstall" : `Install ${chosen}`) : `Install · ${selected ? SIZE(selected.bytes) : ""}`}
              </button>}
        </span>
      </div>
      <p className="sp-modal-note">
        The download is the model plus a few megabytes of runtime, from Hugging Face and the whisper.cpp releases, both
        checked against a pinned SHA-256. Installing a different model removes the one it replaces.
      </p>
    </div>
  );
}
