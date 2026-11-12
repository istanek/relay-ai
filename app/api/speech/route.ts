import { settingsStep } from "@/lib/storage/settingsRevision";
import { cancelSpeechSetup, speechGpu, speechStatus, startSpeechSetup } from "@/lib/integrations/speechInstall";
import { AUTO_STOP, LANGUAGE, SPEAK_ANSWERS, speaksAnswers, speechLanguage, stopsOnSilence } from "@/lib/integrations/transcribe";
import { ELEVENLABS_MODELS, listVoices, OPENAI_MODELS, OPENAI_VOICE_CHOICES, saveVoiceSettings, VOICE_DEFAULTS, voiceSettings, voiceSettingsByProvider, windowsVoices } from "@/lib/integrations/speak";
import { setSetting } from "@/lib/storage/db";
import { sameOriginJson } from "@/lib/security/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const state = () => ({
  ...speechStatus(), language: speechLanguage(), autoStop: stopsOnSilence(), voice: voiceSettings(), speakAnswers: speaksAnswers(),
  // What each service answers to, and what each one has stored, so choosing one in Settings shows its own voice
  // rather than a blank form or the last provider's name.
  voiceDefaults: VOICE_DEFAULTS, voices: voiceSettingsByProvider(),
  voiceModels: { openai: [...OPENAI_MODELS], elevenlabs: [...ELEVENLABS_MODELS] },
  // Which voices each OpenAI model speaks: the list in Settings follows the model straight away, rather than a
  // save later, which is how tts-1 came to be asked for a voice only gpt-4o-mini-tts has.
  openaiVoices: OPENAI_VOICE_CHOICES,
});

export async function GET(request: Request) {
  // Only when Settings asks: naming the installed voices starts PowerShell, which the composer has no use for.
  // Settings asks for both; the composer asks for neither, and both start a process to answer.
  const detail = new URL(request.url).searchParams.get("voices") === "1";
  const [voices, cuda, choices] = detail
    ? await Promise.all([windowsVoices(request.signal), speechGpu(request.signal), listVoices(voiceSettings().provider, request.signal)])
    : [undefined, undefined, undefined];
  return Response.json({ ...state(), ...(voices ? { windowsVoices: voices } : {}), ...(detail ? { cuda, voiceChoices: choices } : {}) }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try {
    const body = await request.json();
    // Installing is deliberate and never automatic: it is up to 1.6 GB, and nothing downloads because a button
    // happened to be on screen.
    if (body.action === "install") { startSpeechSetup(String(body.model || "base"), { useCuda: body.useCuda === true }); return Response.json(state()); }
    if (body.action === "cancel") { cancelSpeechSetup(); return Response.json(state()); }
    if (body.action === "speak-answers") { setSetting(SPEAK_ANSWERS, body.speakAnswers === true ? "on" : "off"); return Response.json(state()); }
    if (body.action === "auto-stop") { setSetting(AUTO_STOP, body.autoStop === false ? "off" : "on"); return Response.json(state()); }
    if (body.action === "voice") {
      // A voice key is a saved secret: the step keeps the settings editor's draft savable (settingsStep).
      const { value: voice, settingsStep: step } = await settingsStep(() => saveVoiceSettings(body.voice || {}));
      // The voices this key can use, straight after it is saved: ElevenLabs cannot be asked before there is one.
      return Response.json({ ...state(), voice, voiceChoices: await listVoices(voice.provider, request.signal), settingsStep: step });
    }
    if (body.action === "language") {
      const language = String(body.language || "auto");
      if (!/^(auto|[a-z]{2})$/.test(language)) throw new Error("Unknown transcription language.");
      setSetting(LANGUAGE, language);
      return Response.json(state());
    }
    throw new Error("Unknown speech action.");
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
