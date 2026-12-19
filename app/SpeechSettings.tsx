"use client";
import { useSectionDraft } from "./SettingsDrafts";
import { useReadWhenShown } from "./useReadWhenShown";
import { followRead, reportSettingsStep } from "@/lib/client/settingsDraft";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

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

type VoiceProvider = Status["voice"]["provider"];
const voiceLabels: Record<VoiceProvider, string> = {
  off: "Off", openai: "OpenAI", elevenlabs: "ElevenLabs", windows: "Windows voice (offline)", command: "A program on this machine"
};

// Build the next draft exclusively from persisted values. Typed credentials and program arguments never follow a switch.
function providerVoice(status: Status, provider: VoiceProvider): Status["voice"] {
  if (provider === status.voice.provider) return status.voice;
  return status.voices?.[provider] ?? {
    ...status.voice, provider, keyConfigured: false, ...(status.voiceDefaults[provider] ?? { voice: "", model: "", baseUrl: "" })
  };
}

const SIZE = (bytes: number) => `${bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + " GB" : Math.round(bytes / 1024 ** 2) + " MB"}`;
const BUSY = ["checking", "downloading", "extracting", "verifying"];

/** The languages worth a name of their own here; everything else is what `auto` is for. */
const LANGUAGES: [string, string][] = [["auto", "Detect for each recording"], ["cs", "Czech"], ["en", "English"], ["sk", "Slovak"], ["de", "German"], ["pl", "Polish"]];

function voicePrivacy(voice: Status["voice"], defaults: Status["voiceDefaults"]) {
  switch (voice.provider) {
    case "off": return "Read aloud is off.";
    case "windows": return "Windows reads the text using a voice installed on this device.";
    case "command": return "Relay passes answer text to the program you choose. Its network and privacy settings apply.";
    default: {
      try {
        const url = new URL(voice.baseUrl.trim() || defaults[voice.provider].baseUrl);
        if (!["https:", "http:"].includes(url.protocol)) throw new Error();
        return `Read aloud sends answer text to ${url.host}. The service may charge for each request.`;
      } catch {
        return "Enter a valid service address before testing. The voice service receives answer text and may charge for requests.";
      }
    }
  }
}

export default function SpeechSettings({ active = true }: { active?: boolean }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [chosen, setChosen] = useState("base");
  /** The voice draft, so a half-typed command is not saved on every keystroke. */
  const [draft, setDraft] = useState<(Status["voice"] & { key?: string }) | null>(null);
  const [tried, setTried] = useState("");
  const [voiceSaving, setVoiceSaving] = useState(false);
  const [pendingProvider, setPendingProvider] = useState<VoiceProvider | null>(null);
  const voiceSelect = useRef<HTMLSelectElement>(null), keepVoice = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (pendingProvider) keepVoice.current?.focus(); }, [pendingProvider]);
  /** Follows the machine until somebody says otherwise: the GPU build is the only one the large model is usable on. */
  const [useGpu, setUseGpu] = useState<boolean | null>(null);
  /** The argument list as typed, not as parsed: a half-typed "[" is not JSON, and parsing on every keystroke meant
   *  the field could never be edited at all - it rejected the first character and stayed at its old value. */
  const [argsText, setArgsText] = useState<string | null>(null);
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  // What the page shows, for a read that answers later: the saved state it was filled from, and whether a voice is being edited.
  const shown = useRef<{ status: Status | null; voiceEdited: boolean }>({ status: null, voiceEdited: false });

  // A read given a signal can be abandoned: once the signal is aborted, its answer does not reach the page. The poll
  // of an install gives none, and each of its answers is shown. A read of a visit is the one made each time the
  // section is shown: after the first it leaves what the user picked and has not installed or saved, the speech model
  // and a voice being edited, and fills the rest with what is saved now.
  const read = useCallback(async (signal?: AbortSignal, visit = false) => {
    const response = await fetch("/api/speech?voices=1", { cache: "no-store", signal });
    const next = await response.json();
    if (signal?.aborted) return;
    if (!response.ok) throw new Error(next.error || "Could not read the speech settings.");
    const before = visit ? shown.current : null;
    setStatus(next);
    setUseGpu(current => current ?? (typeof next.cuda === "number" ? true : false));
    if (before?.status) {
      const installed = before.status.installed?.model ?? "base", provider = before.status.voice.provider;
      setChosen(current => followRead(current, installed, next.installed?.model ?? "base"));
      // The select follows the provider saved now while it still shows the one saved before; one the user moved stays.
      if (!before.voiceEdited) setDraft(current => current && providerVoice(next, followRead(current.provider, provider, next.voice.provider)));
    } else {
      if (next.installed?.model) setChosen(next.installed.model);
      setDraft(current => current ?? next.voice);
    }
  }, []);

  // Read each time the section is shown. It stays mounted behind the others, where main mounted it anew, and what it
  // lists comes from outside the app too: the voices installed in Windows, the voices of the ElevenLabs account, the
  // NVIDIA driver. Leaving the section before the read has answered abandons it, so the read started on the way back
  // is the only one that fills the page, and a change saved here ends it, because its answer would be older than the
  // change. A read that failed is made again on return; its message is taken down then, and no message of a save.
  const readVisit = useCallback((signal: AbortSignal) => read(signal, true), [read]);
  const endVisitRead = useReadWhenShown(active, readVisit, setError);

  // Polled only while something is happening: a download has a number that moves, and an idle page should not ask.
  useEffect(() => {
    const busy = status && BUSY.includes(status.install.phase);
    if (busy && !timer.current) timer.current = setInterval(() => void read().catch(failure => setError((failure as Error).message)), 700);
    if (!busy && timer.current) { clearInterval(timer.current); timer.current = null; }
    return () => { if (timer.current) { clearInterval(timer.current); timer.current = null; } };
  }, [status, read]);

  async function act(body: Record<string, unknown>) {
    setError("");
    try {
      const response = await fetch("/api/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const next = await response.json();
      if (!response.ok) throw new Error(next.error || "That did not work.");
      endVisitRead(); setStatus(next);
    } catch (failure) { setError((failure as Error).message); }
  }

  const voiceEdited = Boolean(draft && status && (argsText !== null || draft.key ||
    JSON.stringify({ ...draft, key: undefined }) !== JSON.stringify(providerVoice(status, draft.provider))));
  const changed = voiceEdited || Boolean(draft && status && draft.provider !== status.voice.provider);
  useSectionDraft("speech", "Read aloud", changed, () => save(), () => keepVoice.current?.focus());
  useLayoutEffect(() => { shown.current = { status, voiceEdited }; });

  if (!status) return <div className="sp-agent-fields"><p className="sp-modal-note">{error || "Reading…"}</p></div>;

  const { install, installed, support, models } = status;
  const busy = BUSY.includes(install.phase);
  const progress = install.total ? Math.min(100, Math.round(100 * install.downloaded / install.total)) : 0;
  const selected = models.find(model => model.name === chosen);
  const switchProvider = (provider: VoiceProvider) => {
    setDraft(providerVoice(status, provider));
    setArgsText(null); setTried(""); setError(""); setPendingProvider(null);
    voiceSelect.current?.focus();
  };
  const cancelSwitch = () => { setPendingProvider(null); voiceSelect.current?.focus(); };

  return (
    <div className="sp-agent-fields">
      <h3>Dictation</h3>
      <p className="sp-modal-note">Use the microphone to write a message. Whisper transcribes recordings on this device.</p>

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
          ? `GPU acceleration is available (CUDA ${status.cuda}). The runtime download is about 278 MB instead of 4 MB.`
          : "No NVIDIA driver found. Small models run faster on the processor."}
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

      <h3>Read aloud</h3>
      <p className="relay-privacy" role="status">Current setting · {voicePrivacy(status.voice, status.voiceDefaults)}</p>
      <label className="sp-agent-field"><span>Read answers aloud automatically</span>
        <input type="checkbox" aria-label="Read answers aloud automatically" checked={status.speakAnswers === true}
          onChange={event => void act({ action: "speak-answers", speakAnswers: event.target.checked })} />
      </label>
      <p className="sp-modal-note">
        This switch saves immediately. Playback uses the saved voice and stops when you leave the chat or send a message.
      </p>

      {draft && <>
        <label className="sp-agent-field"><span>Voice</span>
          <select ref={voiceSelect} aria-label="Voice provider" value={draft.provider} disabled={voiceSaving} onChange={event => {
            const provider = event.target.value as VoiceProvider;
            if (voiceEdited) setPendingProvider(provider);
            else switchProvider(provider);
          }}>
            {Object.entries(voiceLabels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        {pendingProvider && <div role="group" aria-label="Change voice provider" className="relay-privacy" onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancelSwitch(); }
        }}>
          <p role="alert">Discard unsaved voice settings for {voiceLabels[draft.provider]} and switch to {voiceLabels[pendingProvider]}?</p>
          <div className="sp-integration-actions">
            <button type="button" ref={keepVoice} onClick={cancelSwitch}>Keep editing</button>
            <button type="button" onClick={() => switchProvider(pendingProvider)}>Discard and switch</button>
          </div>
        </div>}
        <fieldset style={{ display: "contents" }} disabled={voiceSaving || Boolean(pendingProvider)}>
        {changed && <p className="relay-privacy" role="status">After saving · {voicePrivacy(draft, status.voiceDefaults)}</p>}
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
            Choose a language installed in Windows. Add more voices in Windows settings.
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
            {draft.provider !== "off" && <button type="button" onClick={() => void tryVoice()}>Save and test</button>}
          </span>
        </div>
        </fieldset>
      </>}
      {tried && <p className="sp-modal-note" role="status">{tried}</p>}
    </div>
  );

  async function save(extra: { removeKey?: boolean } = {}) {
    if (!draft || voiceSaving || pendingProvider) return false;
    if (draft.provider === "command" && argsText !== null) {
      try {
        if (!Array.isArray(JSON.parse(argsText))) throw new Error();
      } catch { setError("Enter arguments as a JSON array before saving."); return false; }
    }
    setVoiceSaving(true);
    setTried("");
    setError("");
    try {
      const response = await fetch("/api/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "voice", voice: { ...draft, ...extra } }) });
      const next = await response.json();
      if (!response.ok) throw new Error(next.error || "That voice could not be saved.");
      reportSettingsStep(next);
      endVisitRead(); setStatus(next); setDraft(next.voice); setArgsText(null); setTried("Voice saved."); return true;
    } catch (failure) { setError((failure as Error).message); return false; }
    finally { setVoiceSaving(false); }
  }

  async function tryVoice() {
    // Test speaks with what is saved, so an API key typed but not saved would be tested as the key that was there
    // before it - which is exactly how a fixture key left in a configuration file came to be sent to OpenAI.
    if (!await save()) return;
    setTried("Reading…");
    setError("");
    try {
      const response = await fetch("/api/speech/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "This is how answers will sound." }) });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "The voice did not answer.");
      const audio = new Audio(URL.createObjectURL(await response.blob()));
      audio.onended = () => URL.revokeObjectURL(audio.src);
      await audio.play();
      setTried("Voice saved and tested.");
    } catch (failure) { setTried(""); setError((failure as Error).message); }
  }
}
