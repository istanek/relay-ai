import { cancelSpeechSetup, speechStatus, startSpeechSetup } from "@/lib/speechInstall";
import { AUTO_STOP, LANGUAGE, speechLanguage, stopsOnSilence } from "@/lib/transcribe";
import { setSetting } from "@/lib/db";
import { sameOriginJson } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const state = () => ({ ...speechStatus(), language: speechLanguage(), autoStop: stopsOnSilence() });

export async function GET() {
  return Response.json(state(), { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try {
    const body = await request.json();
    // Installing is deliberate and never automatic: it is up to 1.6 GB, and nothing downloads because a button
    // happened to be on screen.
    if (body.action === "install") { startSpeechSetup(String(body.model || "base")); return Response.json(state()); }
    if (body.action === "cancel") { cancelSpeechSetup(); return Response.json(state()); }
    if (body.action === "auto-stop") { setSetting(AUTO_STOP, body.autoStop === false ? "off" : "on"); return Response.json(state()); }
    if (body.action === "language") {
      const language = String(body.language || "auto");
      if (!/^(auto|[a-z]{2})$/.test(language)) throw new Error("Unknown transcription language.");
      setSetting(LANGUAGE, language);
      return Response.json(state());
    }
    throw new Error("Unknown speech action.");
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
