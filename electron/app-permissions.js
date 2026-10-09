/**
 * What the app's own window is allowed to ask the operating system for. Two capabilities and no others: copying to the
 * clipboard, and the microphone for dictation. Camera, screen capture, location, notifications, MIDI, serial, USB,
 * Bluetooth and everything Chromium adds next stay refused, and both of the two are refused outright to anything that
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
export function appPermissionAllowed({ known, permission, origin, appOrigin, details }) {
  if (!known || !origin || origin !== appOrigin) return false;
  return permission === "clipboard-sanitized-write" || microphoneOnly(permission, details);
}
