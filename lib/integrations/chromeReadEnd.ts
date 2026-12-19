/**
 * Why a Chrome tab read did not happen, in words that are true.
 *
 * Every way the read could end used to reach the model as one sentence: "the selected chat, bot or model changed".
 * On 20 October that sentence was false - the extension had ended the session itself - and the model, told a story
 * that did not match what it could see, went and opened its own browser on a workspace page instead. The cause now
 * travels with the failure, and every sentence ends the same way: the page was not read, nothing replaces it, and the
 * user is told what happened.
 *
 * Pure on purpose: the server (lib/integrations/chromeAuto.ts) words the failure and the page (app/ScreenShare.tsx) words its
 * banner from the same table, so the two can never describe one event differently.
 */

/** The fixed end codes electron/chrome-tab-bridge.js can report, and what each one means for the person reading. */
export const CHROME_END_CAUSES: Readonly<Record<string, string>> = Object.freeze({
  extension_disconnected: "the Relay Tab extension disconnected from Relay",
  legacy_extension_disconnected: "an older Relay Tab extension disconnected from Relay; reload the extension in chrome://extensions so the current version runs",
  client_stopped: "the Relay Tab extension closed its connection (for example, it was reloaded or automatic reading was turned off)",
  // Lossy by construction: the extension reports most non-recoverable failures under this one code, so it stays hedged.
  operation_failed: "a browser operation in the shared Chrome tab failed, so Relay closed the tab connection",
  transport_error: "the local connection between the Relay Tab extension and Relay failed",
  debugger_detached: "Chrome detached the Relay Tab extension from the tab (for example, its debugging notice was dismissed)",
  tab_closed: "the shared tab was closed",
  protected_target: "the shared tab moved to an internal, local-file or localhost page, which Relay may not read",
  browser_dialog: "the page opened a browser dialog or file chooser",
  target_changed: "the page's document or viewport changed during a browser operation",
  session_expired: "Chrome did not respond to Relay for 45 seconds",
  action_timeout: "a click, typing or key action did not finish within 10 seconds, so its effect is uncertain",
  invalid_capture: "the Relay Tab extension returned an invalid page image; update the extension to match this Relay version",
  invalid_inspection: "the Relay Tab extension returned invalid page details; update the extension to match this Relay version",
  invalid_execution: "the Relay Tab extension returned an invalid action receipt; update the extension to match this Relay version",
  credential_forgotten: "the browser pairing was removed in the Relay Tab extension",
});

/** What a page or the server may report about a read that did not complete. A closed set: nothing free-form reaches the model. */
export type ChromeReadReason =
  | "busy" | "not_visible" | "expired" | "user_stopped" | "chat_changed" | "model_changed" | "cancelled"
  | "app_interrupted" | "not_paired" | "pairing_ended" | "capture_failed" | "sharing_ended" | "no_frame" | "unavailable"
  // Server-side only (lib/integrations/chromeAuto.ts), from what the bridge saw while no tab connected.
  | "pairing_unknown" | "no_contact";

export type ChromeReadEnd = { reason: ChromeReadReason; code?: string };

/** An end code only if it is one the bridge actually emits; anything else is treated as unknown. */
export function chromeEndCode(code: unknown): string | undefined {
  return typeof code === "string" && Object.hasOwn(CHROME_END_CAUSES, code) ? code : undefined;
}

/**
 * The fixed ending of every sentence. "do not open the private browser tool" is also the marker lib/tools/failures.ts keys
 * on, so the wording here and the classification there move together.
 */
export const CHROME_READ_NEXT = " The page was not read. Do not retry automatically or switch to another browser: do not open the private browser tool, a browser CLI or native input as a substitute. Tell the user in their language what happened and what they can do, then wait for their reply.";
const SAVED = " Browser pairing is still saved; a new request can connect the active tab again.";
const REPAIR = " Pair the browser again in Add source > Chrome > Pair Chrome browser before the next page request.";

/**
 * What the Chrome controls say while Chrome runs an older Relay Tab than this Relay bundles (electron/chrome-tab-bridge.js).
 * Replacing the extension's files is not enough: Chrome keeps the old code until Reload.
 */
export function chromeExtensionOutdatedBanner(expected: string, running: string): string {
  return `Reload Relay Tab in chrome://extensions (expected ${expected}, running ${running === "unreported" ? "an older version" : running}). Chrome keeps running the old extension until you choose Reload. If its folder still has the old files, replace them with the download first.`;
}

/** The banner the page shows when sharing ends, from the same table the model's sentence uses. */
export function chromeEndBanner(code: unknown): string {
  const known = chromeEndCode(code);
  if (!known) return "Chrome tab sharing ended. Browser pairing is still saved; a new request can connect the active tab again.";
  return `Chrome tab sharing ended: ${CHROME_END_CAUSES[known]}.${known === "credential_forgotten" ? REPAIR : SAVED}`;
}

/**
 * The sentence the model receives for a read that did not complete, or undefined for a reason this module does not
 * know (the caller then uses its generic "could not read" text, which carries the same ending).
 */
export function chromeReadFailure(reason: unknown, code?: unknown): string | undefined {
  switch (reason) {
    case "sharing_ended": {
      const known = chromeEndCode(code);
      if (!known) return `Chrome tab sharing ended before the page could be read.${SAVED}${CHROME_READ_NEXT}`;
      return `Chrome tab sharing ended before the page could be read because ${CHROME_END_CAUSES[known]} [${known}].${known === "credential_forgotten" ? REPAIR : SAVED}${CHROME_READ_NEXT}`;
    }
    case "user_stopped": return `Chrome tab reading was cancelled because the user stopped Chrome sharing in Relay or chose another source before the page could be read.${CHROME_READ_NEXT}`;
    case "chat_changed": return `Chrome tab reading was cancelled because the user switched Relay to another chat or bot before the page could be read.${CHROME_READ_NEXT}`;
    case "model_changed": return `Chrome tab reading was cancelled because the user changed the model in Relay before the page could be read.${CHROME_READ_NEXT}`;
    case "cancelled": return `Chrome tab reading was cancelled in Relay before the page could be read.${CHROME_READ_NEXT}`;
    case "app_interrupted": return `Chrome tab sharing ended before the page could be read because Relay's page was reloaded or closed, or the computer was locked or suspended.${SAVED}${CHROME_READ_NEXT}`;
    case "busy": return `Chrome tab reading did not start because another screen or Chrome connection is already selected or being prepared in Relay, or Relay was busy loading this chat. No tab was opened and no source was replaced.${CHROME_READ_NEXT}`;
    case "not_visible": return `Chrome tab reading did not start because this chat was not the chat open in Relay; only the open chat can connect the active Chrome tab.${CHROME_READ_NEXT}`;
    case "expired": return `Chrome tab reading did not start because its 40-second request window passed before Relay could connect the tab.${SAVED}${CHROME_READ_NEXT}`;
    case "not_paired": return `Chrome tab reading did not start because Relay's saved Chrome pairing could not be used: there is none, or Relay had to change its local connection port. The user must choose Add source > Chrome > Pair Chrome browser again.${CHROME_READ_NEXT}`;
    case "pairing_ended": return `Chrome tab reading failed because Relay's one-time Chrome connection request ended before the tab connected.${SAVED}${CHROME_READ_NEXT}`;
    case "capture_failed": return `Chrome tab reading failed because the connected tab did not return its first page image, so Relay closed the tab connection.${SAVED}${CHROME_READ_NEXT}`;
    case "no_frame": return `Chrome tab reading failed because the tab connected, but Chrome did not supply a page image within 40 seconds.${SAVED}${CHROME_READ_NEXT}`;
    // Neither may claim that pairing is saved: after Forget in the extension, or with the extension paired to Fixer or
    // another Relay, it is not, and saying so sent the user the wrong way (audit, 2026-10-21).
    case "pairing_unknown": return `Chrome tab reading did not start because the Relay Tab extension answered with a pairing this Relay does not know: it was removed, or that Chrome is paired with another Relay or Fixer.${REPAIR}${CHROME_READ_NEXT}`;
    case "no_contact": return `Chrome tab reading did not start because the Relay Tab extension never contacted Relay during the page request. Check that Chrome is running with Relay Tab enabled and automatic reading turned on. If it still does not connect, the extension may be paired with another Relay or Fixer, or its pairing was removed: then pair the browser again in Add source > Chrome > Pair Chrome browser.${CHROME_READ_NEXT}`;
    default: return undefined;
  }
}
