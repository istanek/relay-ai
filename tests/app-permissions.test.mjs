import test from "node:test";
import assert from "node:assert/strict";
import { appPermissionAllowed, microphoneOnly } from "../electron/app-permissions.js";

const APP = "http://127.0.0.1:41234";
const ask = (over = {}) => appPermissionAllowed({ known: true, permission: "media", origin: APP, appOrigin: APP, details: { mediaTypes: ["audio"] }, ...over });

test("the app's window may copy and may dictate, and may do nothing else", () => {
  assert.equal(ask({ permission: "clipboard-sanitized-write", details: {} }), true);
  assert.equal(ask(), true, "the microphone");
  for (const permission of ["geolocation", "notifications", "midi", "midiSysex", "pointerLock", "fullscreen",
    "openExternal", "window-management", "serial", "usb", "hid", "bluetooth", "display-capture", "clipboard-read",
    "storage-access", "idle-detection", "speaker-selection", "keyboardLock", ""]) {
    assert.equal(ask({ permission, details: {} }), false, permission);
  }
});

test("the camera is the same permission as the microphone, and is refused", () => {
  assert.equal(ask({ details: { mediaTypes: ["video"] } }), false, "the camera");
  assert.equal(ask({ details: { mediaTypes: ["audio", "video"] } }), false, "a call");
  assert.equal(ask({ details: { mediaType: "video" } }), false, "the check handler's camera");
  assert.equal(ask({ details: { mediaType: "audio" } }), true, "the check handler's microphone");
  // A media request that names no type is not a microphone request, whatever it turns out to be.
  assert.equal(ask({ details: {} }), false);
  assert.equal(ask({ details: undefined }), false);
  assert.equal(ask({ details: { mediaTypes: [] } }), false);
  assert.equal(ask({ details: { mediaTypes: "audio" } }), false, "a string is not a list of types");
});

test("another origin and another window get nothing, whatever they ask for", () => {
  assert.equal(ask({ origin: "https://example.org" }), false);
  assert.equal(ask({ origin: "http://127.0.0.1:41235" }), false, "another port on this machine");
  assert.equal(ask({ origin: "" }), false, "a frame with no origin");
  assert.equal(ask({ known: false }), false, "a web contents this app does not own");
  assert.equal(ask({ permission: "clipboard-sanitized-write", details: {}, known: false }), false);
});

test("microphoneOnly answers only about media", () => {
  assert.equal(microphoneOnly("media", { mediaTypes: ["audio"] }), true);
  assert.equal(microphoneOnly("clipboard-sanitized-write", { mediaTypes: ["audio"] }), false);
});
