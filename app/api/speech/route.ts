import { cancelSpeechSetup, speechGpu, speechStatus, startSpeechSetup } from "@/lib/speechInstall";
import { AUTO_STOP, LANGUAGE, SPEAK_ANSWERS, speaksAnswers, speechLanguage, stopsOnSilence } from "@/lib/transcribe";
import { saveVoiceSettings, voiceSettings, windowsVoices } from "@/lib/speak";
import { cancelVoiceSetup, installedVoices, PIPER_VOICES, startVoiceSetup, voiceInstallState } from "@/lib/voiceInstall";
import { setSetting } from "@/lib/db";
import { sameOriginJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const state = () => ({
  ...speechStatus(), language: speechLanguage(), autoStop: stopsOnSilence(), voice: voiceSettings(), speakAnswers: speaksAnswers(),
  // The voices this can install by itself, which ones are already here, and how a running install is going.
  piper: { offered: PIPER_VOICES.map(entry => ({ id: entry.id, label: entry.label, bytes: entry.model.bytes })), installed: installedVoices(), install: voiceInstallState() },
});

export async function GET(request: Request) {
  // Only when Settings asks: naming the installed voices starts PowerShell, which the composer has no use for.
  // Settings asks for both; the composer asks for neither, and both start a process to answer.
  const detail = new URL(request.url).searchParams.get("voices") === "1";
  const [voices, cuda] = detail ? await Promise.all([windowsVoices(request.signal), speechGpu(request.signal)]) : [undefined, undefined];
  return Response.json({ ...state(), ...(voices ? { windowsVoices: voices } : {}), ...(detail ? { cuda } : {}) }, { headers: { "cache-control": "no-store" } });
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
    if (body.action === "voice") return Response.json({ ...state(), voice: saveVoiceSettings(body.voice || {}) });
    // One button instead of four fields: downloads Piper and a voice, both pinned, and writes the settings itself.
    if (body.action === "install-voice") { startVoiceSetup(String(body.voice || "")); return Response.json(state()); }
    if (body.action === "cancel-voice") { cancelVoiceSetup(); return Response.json(state()); }
    if (body.action === "language") {
      const language = String(body.language || "auto");
      if (!/^(auto|[a-z]{2})$/.test(language)) throw new Error("Unknown transcription language.");
      setSetting(LANGUAGE, language);
      return Response.json(state());
    }
    throw new Error("Unknown speech action.");
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
