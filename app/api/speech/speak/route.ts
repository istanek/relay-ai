import { MAX_SPOKEN, speak } from "@/lib/integrations/speak";
import { sameOriginJson } from "@/lib/security/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A long answer through a slow local model is minutes; losing it to a route timeout would be worse than waiting.
export const maxDuration = 300;

/**
 * Text in, audio out. The audio is returned rather than stored: it is a reading of a message that is already in the
 * database, so keeping a copy would only be a second place for it to leak from.
 */
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: "Expected same-origin JSON." }, { status: 403 });
  try {
    const body = await request.json();
    const text = String(body?.text ?? "");
    if (text.length > MAX_SPOKEN) return Response.json({ error: "That is too long to read aloud." }, { status: 413 });
    const spoken = await speak(text, { signal: request.signal });
    return new Response(new Uint8Array(spoken.audio), {
      headers: { "content-type": spoken.type, "content-length": String(spoken.audio.length), "cache-control": "no-store", "x-content-type-options": "nosniff" },
    });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 400 });
  }
}
