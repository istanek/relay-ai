import { MAX_AUDIO_BYTES, transcribe } from "@/lib/integrations/transcribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A long dictation on the large model is minutes, not seconds, and losing it to a route timeout would be worse than
// waiting for it.
export const maxDuration = 600;

/**
 * The recording goes up as a multipart field rather than a raw body because that is a shape the perimeter already
 * knows how to police (lib/security/httpPerimeter.ts), and it keeps the content type out of the guessing game: what arrives is
 * a file, and lib/integrations/transcribe.ts reads its header rather than believing the label on it.
 *
 * Nothing of the audio is kept. It is written beside the runtime for the length of one call because whisper.cpp reads
 * a path, and deleted in a finally.
 */
export async function POST(request: Request) {
  let form: FormData;
  try { form = await request.formData(); }
  catch { return Response.json({ error: "Expected a multipart form." }, { status: 400 }); }

  const audio = form.get("audio");
  if (!(audio instanceof File)) return Response.json({ error: "No recording in the request." }, { status: 400 });
  if (audio.size > MAX_AUDIO_BYTES) return Response.json({ error: "That recording is too long to transcribe." }, { status: 413 });

  try {
    const language = String(form.get("language") || "") || undefined;
    const result = await transcribe(Buffer.from(await audio.arrayBuffer()), { language, signal: request.signal });
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 400 });
  }
}
