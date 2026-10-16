/**
 * What the app's own window is allowed to ask the operating system for. By default: copying to the
 * clipboard, and the microphone for dictation. Portable Fixer additionally permits display capture through its
 * explicit source-selection handler; ordinary windows still refuse it. Camera, location, notifications, MIDI, serial, USB,
 * Bluetooth and everything Chromium adds next stay refused, and all capabilities are refused outright to anything that
 * is not this app's frame on this app's origin.
 *
 * It lives in its own file, importing nothing, so the rule can be read and tested without an Electron process around
 * it (tests/app-permissions.test.mjs) - the same reason electron/browser-policy.js is a separate file.
 */

/**
 * The microphone and the camera are the same `media` permission; what separates them is the media types on the
 * request. The request handler lists them, the check handler names one, and a request that says neither is not a
 * microphone request - a default of "allow" there would hand over the camera on a malformed question.
 */
export function microphoneOnly(permission, details) {
  if (permission !== "media") return false;
  const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes
    : typeof details?.mediaType === "string" ? [details.mediaType] : [];
  return types.length > 0 && types.every(type => type === "audio");
}

/**
 * `known` is whether the asking web contents is one of the app's own windows, which the caller tracks; `origin` is
 * where the asking frame is, and it must be the app's own server.
 */
export function appPermissionAllowed({ known, permission, origin, appOrigin, details, screenCapture = false, screenSelection = false }) {
  if (!known || !origin || origin !== appOrigin) return false;
  // Portable top-level UI only. The display-media handler separately requires a
  // fresh explicit source selection and user gesture; camera/audio stay denied.
  if (permission === "display-capture") return screenCapture && details?.isMainFrame === true;
  // Electron 44 asks for media with an empty mediaTypes array before invoking
  // the display-media handler. Allow only during a fresh explicit source grant;
  // video/audio camera requests and unknown/missing media types remain refused.
  if (permission === "media" && screenCapture && screenSelection && details?.isMainFrame === true
    && Array.isArray(details.mediaTypes) && details.mediaTypes.length === 0) return true;
  return permission === "clipboard-sanitized-write" || microphoneOnly(permission, details);
}
