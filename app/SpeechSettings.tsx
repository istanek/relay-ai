"use client";
import { reportSettingsStep } from "@/lib/client/settingsDraft";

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
  speakAnswers: boolean;
  voiceDefaults: Record<string, { model: string; voice: string; baseUrl: string }>;
  voices: Record<string, Status["voice"]>;
  /** What the chosen service can speak with: OpenAI's published list, or the voices this ElevenLabs key has. */
  voiceChoices?: { id: string; label: string }[];
  voiceModels?: Record<string, string[]>;
  openaiVoices?: Record<string, string[]>;
  voice: { provider: "off" | "windows" | "openai" | "elevenlabs" | "command"; command: string; args: string[]; voice: string; stdin: boolean; model: string; baseUrl: string; keyConfigured: boolean };
  windowsVoices?: string[];
  /** The CUDA toolkit this machine's driver can run, or null. */
  cuda?: number | null;
};

const SIZE = (bytes: number) => `${bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + " GB" : Math.round(bytes / 1024 ** 2) + " MB"}`;
const BUSY = ["checking", "downloading", "extracting", "verifying"];

/** The languages worth a name of their own here; everything else is what `auto` is for. */
const LANGUAGES: [string, string][] = [["auto", "Detect for each recording"], ["cs", "Czech"], ["en", "English"], ["sk", "Slovak"], ["de", "German"], ["pl", "Polish"]];

export default function SpeechSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [chosen, setChosen] = useState("base");
  /** The voice draft, so a half-typed command is not saved on every keystroke. */
  const [draft, setDraft] = useState<(Status["voice"] & { key?: string }) | null>(null);
  const [tried, setTried] = useState("");
  /** Follows the machine until somebody says otherwise: the GPU build is the only one the large model is usable on. */
  const [useGpu, setUseGpu] = useState<boolean | null>(null);
  /** The argument list as typed, not as parsed: a half-typed "[" is not JSON, and parsing on every keystroke meant
   *  the field could never be edited at all - it rejected the first character and stayed at its old value. */
  const [argsText, setArgsText] = useState<string | null>(null);
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const read = useCallback(async () => {
    try {
      const response = await fetch("/api/speech?voices=1", { cache: "no-store" });
      const next = await response.json();
      if (!response.ok) throw new Error(next.error || "Could not read the speech settings.");
      setStatus(next);
      if (next.installed?.model) setChosen(next.installed.model);
      setUseGpu(current => current ?? (typeof next.cuda === "number" ? true : false));
      setDraft(current => current ?? next.voice);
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

      <label className="sp-agent-field"><span>Use the NVIDIA GPU</span>
        <input type="checkbox" aria-label="Use the NVIDIA GPU" checked={useGpu === true} disabled={busy || typeof status.cuda !== "number"}
          onChange={event => setUseGpu(event.target.checked)} />
      </label>
      <p className="sp-modal-note">
        {typeof status.cuda === "number"
          ? `A driver for CUDA ${status.cuda} is installed. Measured on this machine, an 18-second Czech note: large-v3-turbo took 25 seconds on the processor and 2.9 on the GPU, small 7.2 and 2.5. The GPU download is about 278 MB instead of 4.`
          : "No NVIDIA driver was found, so the processor build is the only one. It is fine for base and small; large-v3-turbo on it takes longer than the recording."}
      </p>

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
            : <button type="button" disabled={!support.automatic} onClick={() => void act({ action: "install", model: chosen, useCuda: useGpu === true })}>
                {installed ? (installed.model === chosen ? "Reinstall" : `Install ${chosen}`) : `Install · ${selected ? SIZE(selected.bytes) : ""}`}
              </button>}
        </span>
      </div>
      <p className="sp-modal-note">
        The download is the model plus a few megabytes of runtime, from Hugging Face and the whisper.cpp releases, both
        checked against a pinned SHA-256. Installing a different model removes the one it replaces.
      </p>

      <h3>Reading answers aloud</h3>
      <label className="sp-agent-field"><span>Read answers aloud automatically</span>
        <input type="checkbox" aria-label="Read answers aloud automatically" checked={status.speakAnswers === true}
          onChange={event => void act({ action: "speak-answers", speakAnswers: event.target.checked })} />
      </label>
      <p className="sp-modal-note">
        Reads complete sentences while the agent writes, in the voice chosen above. The first sentence still needs
        a moment to generate its audio. Opening an old chat stays silent. Stop, leaving the chat, or asking the next
        question ends playback. A stop icon appears beside the answer only while it is being read.
      </p>

      {draft && <>
        <label className="sp-agent-field"><span>Voice</span>
          <select aria-label="Voice provider" value={draft.provider} onChange={event => {
            const provider = event.target.value as Status["voice"]["provider"];
            // A service with empty boxes looks broken and saves as an error; its own answers go in when it is picked.
            // Each provider keeps its own voice, model and address, so switching shows that one's - not the last
            // one's name handed to a service that has never heard of it.
            const stored = status.voices?.[provider];
            setDraft({ ...draft, ...(stored ?? {}), provider, key: "" });
          }}>
            <option value="off">Off</option>
            <option value="openai">OpenAI</option>
            <option value="elevenlabs">ElevenLabs</option>
            <option value="windows">Windows voice (free, offline, poor)</option>
            <option value="command">A program on this machine</option>
          </select>
        </label>

        {(draft.provider === "openai" || draft.provider === "elevenlabs") && <>
          <label className="sp-agent-field"><span>API key</span>
            <input aria-label="Voice API key" type="password" autoComplete="off" value={draft.key ?? ""}
              placeholder={draft.keyConfigured ? "Saved — type a new one to replace it" : draft.provider === "openai" ? "sk-..." : "Your ElevenLabs key"}
              onChange={event => setDraft({ ...draft, key: event.target.value })} />
          </label>
          <label className="sp-agent-field"><span>Model</span>
            <select aria-label="Voice model" value={draft.model} onChange={event => {
              const model = event.target.value;
              // A voice the new model does not speak is a 400 at the first answer, so it moves with the model.
              const allowed = draft.provider === "openai" ? status.openaiVoices?.[model] : undefined;
              setDraft({ ...draft, model, ...(allowed && !allowed.includes(draft.voice) ? { voice: allowed[0] } : {}) });
            }}>
              {(status.voiceModels?.[draft.provider] ?? []).concat(status.voiceModels?.[draft.provider]?.includes(draft.model) || !draft.model ? [] : [draft.model])
                .map(model => <option key={model} value={model}>{model}</option>)}
            </select>
          </label>
          <label className="sp-agent-field"><span>Voice</span>
            {(() => {
              // OpenAI's are known from the model alone; ElevenLabs' come from the account, with the key.
              const choices = draft.provider === "openai"
                ? (status.openaiVoices?.[draft.model] ?? []).map(id => ({ id, label: id === "marin" || id === "cedar" ? `${id} · best quality` : id }))
                : (status.voiceChoices ?? []);
              if (!choices.length) return <input aria-label="Service voice" value={draft.voice} onChange={event => setDraft({ ...draft, voice: event.target.value })} />;
              const shown = choices.some(choice => choice.id === draft.voice) || !draft.voice ? choices : [...choices, { id: draft.voice, label: draft.voice }];
              return <select aria-label="Service voice" value={draft.voice} onChange={event => setDraft({ ...draft, voice: event.target.value })}>
                {shown.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
              </select>;
            })()}
          </label>
          {draft.provider === "elevenlabs" && !(status.voiceChoices ?? []).length && <p className="sp-modal-note">Save the key and the voices from your library are listed here.</p>}
          <p className="sp-modal-note">
            {draft.provider === "openai"
              ? "gpt-4o-mini-tts speaks Czech well."
              : "eleven_multilingual_v2 speaks Czech well."}
          </p>
          <p className="sp-modal-note">
            <strong>This one leaves the machine.</strong> Every answer that is read is sent to {draft.provider === "openai" ? "OpenAI" : "ElevenLabs"} to
            be spoken, and billed by them. Listening stays here either way — only speaking goes out.
          </p>
          <details className="sp-advanced"><summary>Service address</summary>
            <label className="sp-agent-field"><span>Base URL</span>
              <input aria-label="Voice base URL" value={draft.baseUrl} onChange={event => setDraft({ ...draft, baseUrl: event.target.value })} />
            </label>
            <p className="sp-modal-note">For an API-compatible service that is not {draft.provider === "openai" ? "OpenAI" : "ElevenLabs"} itself.</p>
          </details>
          {draft.keyConfigured && <div className="sp-agent-field"><span /><span><button type="button" onClick={() => void save({ removeKey: true })}>Remove the saved key</button></span></div>}
        </>}

        {draft.provider === "windows" && <>
          <label className="sp-agent-field"><span>Which voice</span>
            <select aria-label="Windows voice" value={draft.voice} onChange={event => setDraft({ ...draft, voice: event.target.value })}>
              <option value="">Default</option>
              {(status.windowsVoices || []).map(entry => { const [name, culture] = entry.split("|"); return <option key={name} value={name}>{name}{culture ? ` · ${culture}` : ""}</option>; })}
            </select>
          </label>
          <p className="sp-modal-note">
            The synthesiser Windows ships. It needs no download and it sounds like it: it is here so there is something
            to hear before a real voice is set up. It speaks the languages whose voices Windows has installed, which on
            many machines is English only — for anything else, use a program below.
          </p>
        </>}

        {draft.provider === "command" && <>
          <p className="sp-modal-note">Anything that turns a text file into an audio file, run on this machine.</p>
          <label className="sp-agent-field"><span>Program</span>
            <input aria-label="Voice program" value={draft.command} placeholder="piper" onChange={event => setDraft({ ...draft, command: event.target.value })} />
          </label>
          <label className="sp-agent-field"><span>Arguments (JSON array)</span>
            <input aria-label="Voice arguments" value={argsText ?? JSON.stringify(draft.args)}
              onChange={event => {
                setArgsText(event.target.value);
                try { const parsed = JSON.parse(event.target.value); if (Array.isArray(parsed)) setDraft({ ...draft, args: parsed.map(String) }); } catch { /* Still being typed. */ }
              }} />
          </label>
          {argsText !== null && (() => { try { const parsed = JSON.parse(argsText); if (!Array.isArray(parsed)) throw new Error(); return null; } catch { return <p className="sp-modal-note" role="alert">That is not a list yet, so the arguments below are the last complete one.</p>; } })()}
          <label className="sp-agent-field"><span>Voice name</span>
            <input aria-label="Voice name" value={draft.voice} placeholder="cs_CZ-jirka-medium" onChange={event => setDraft({ ...draft, voice: event.target.value })} />
          </label>
          <label className="sp-agent-field"><span>Send the text on standard input</span>
            <input type="checkbox" aria-label="Send the text on standard input" checked={draft.stdin === true} onChange={event => setDraft({ ...draft, stdin: event.target.checked })} />
          </label>
          <p className="sp-modal-note">
            Anything that turns a text file into an audio file: Kokoro, Piper, an NVIDIA model, a script of your own.
            Arguments are a list rather than a command line, so nothing in an answer can be read as a command.
            <code>{"{text_path}"}</code> is the file holding the text, <code>{"{output_path}"}</code> the path to write
            to — add the extension your program needs, as in <code>{"{output_path}.wav"}</code> — and
            <code>{"{voice}"}</code> the name above. Some programs read the text from standard input rather than from a
            file — Piper is one — and then <code>{"{text_path}"}</code> is not needed. Piper, with a Czech voice:{" "}
            <code>{JSON.stringify(["-m", "{voice}", "-f", "{output_path}.wav", "-q"])}</code> and the box below ticked.
          </p>
        </>}

        <div className="sp-agent-field"><span />
          <span>
            <button type="button" onClick={() => void save()}>Save voice</button>{" "}
            {draft.provider !== "off" && <button type="button" onClick={() => void tryVoice()}>Test</button>}
          </span>
        </div>
      </>}
      {tried && <p className="sp-modal-note" role="status">{tried}</p>}
    </div>
  );

  async function save(extra: { removeKey?: boolean } = {}) {
    if (!draft) return;
    setTried("");
    setError("");
    try {
      const response = await fetch("/api/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "voice", voice: { ...draft, ...extra } }) });
      const next = await response.json();
      if (!response.ok) throw new Error(next.error || "That voice could not be saved.");
      reportSettingsStep(next);
      setStatus(next); setDraft(next.voice); setArgsText(null); setTried("Saved.");
    } catch (failure) { setError((failure as Error).message); }
  }

  async function tryVoice() {
    // Test speaks with what is saved, so an API key typed but not saved would be tested as the key that was there
    // before it - which is exactly how a fixture key left in a configuration file came to be sent to OpenAI.
    await save();
    if (!draft) return;
    setTried("Reading…");
    setError("");
    try {
      const response = await fetch("/api/speech/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "This is how answers will sound." }) });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "The voice did not answer.");
      const audio = new Audio(URL.createObjectURL(await response.blob()));
      audio.onended = () => URL.revokeObjectURL(audio.src);
      await audio.play();
      setTried("Played. Save the voice to keep it.");
    } catch (failure) { setTried(""); setError((failure as Error).message); }
  }
}
