import type { GoogleService } from "./googleWorkspaceTypes";

const labels: Record<GoogleService, string> = { gmail: "Gmail", drive: "Google Drive", calendar: "Google Calendar" };

/** Recognize fixed Google error codes without forwarding private response text. */
export async function googleResponseError(service: GoogleService, response: Response): Promise<string> {
  const label = labels[service];
  let disabled = false;
  if (response.status === 403 && response.body) {
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 32_768) { await reader.cancel(); break; }
        chunks.push(value);
      }
      if (size <= 32_768) {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const reasons = [...(Array.isArray(body?.error?.errors) ? body.error.errors : []), ...(Array.isArray(body?.error?.details) ? body.error.details : [])];
        disabled = reasons.some(item => item?.reason === "SERVICE_DISABLED" || item?.reason === "accessNotConfigured");
      }
    } catch { /* Unknown, malformed or interrupted errors use a fixed fallback. */ }
    finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  } else await response.body?.cancel();
  if (disabled) return `${label} API is disabled in the Google Cloud project used by this OAuth client. Enable ${label} API in that project's API Library, then try again.`;
  const reason = response.status === 401 ? "Reconnect the account." : response.status === 403 ? "Check that this Google API is enabled and the account has the required service and file permissions." : response.status === 404 ? "The resource was not found or is not accessible." : response.status === 429 ? "Google's request limit was reached; try again later." : "Google could not complete the request; try again later.";
  return `${label} returned HTTP ${response.status}. ${reason}`;
}
