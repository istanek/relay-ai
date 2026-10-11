import test from "node:test";
import assert from "node:assert/strict";
import { onSpeechError, speakingState, speechError, speakText, startStreamingSpeech, stopSpeaking, updateStreamingSpeech } from "../app/speakPlayer.ts";

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(t) {
  stopSpeaking();
  const originals = { fetch: globalThis.fetch, Audio: globalThis.Audio, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  const requests = [], audio = [], created = [], revoked = [];
  globalThis.fetch = async (_url, options) => {
    let resolve, reject;
    const result = new Promise((accept, decline) => { resolve = accept; reject = decline; });
    options.signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true });
    requests.push({ text: JSON.parse(options.body).text, signal: options.signal,
      succeed: () => resolve({ ok: true, blob: async () => new Blob(["audio"]) }),
      fail: message => resolve({ ok: false, json: async () => ({ error: message }) }) });
    return result;
  };
  globalThis.Audio = class {
    constructor(src) { this.src = src; this.paused = true; audio.push(this); }
    play() { this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; }
    end() { this.onended?.(); }
  };
  URL.createObjectURL = () => { const url = `blob:fixture-${created.length}`; created.push(url); return url; };
  URL.revokeObjectURL = url => revoked.push(url);
  t.after(() => {
    stopSpeaking();
    Object.assign(globalThis, { fetch: originals.fetch, Audio: originals.Audio });
    URL.createObjectURL = originals.create;
    URL.revokeObjectURL = originals.revoke;
    assert.deepEqual(revoked.slice().sort(), created.slice().sort(), "every audio URL is revoked exactly once");
  });
  return { requests, audio, created, revoked };
}

test("first sentence plays before finalization and newly arriving sentences prefetch one ahead", async t => {
  const f = fixture(t);
  const complete = startStreamingSpeech("incremental");
  updateStreamingSpeech("incremental", "First sentence. Unfinished");
  assert.deepEqual(f.requests.map(item => item.text), ["First sentence."]);
  f.requests[0].succeed(); await tick();
  assert.equal(f.audio[0].paused, false);
  assert.equal(speakingState().phase, "playing");
  updateStreamingSpeech("incremental", "First sentence. Unfinished becomes second. Third sentence. Final tail");
  assert.deepEqual(f.requests.map(item => item.text), ["First sentence.", "Unfinished becomes second."]);
  f.requests[1].succeed(); await tick();
  assert.equal(f.requests.length, 2, "do not prepare a third blob ahead of playing audio");
  assert.equal(f.audio.length, 1, "never play concurrent voices");
  f.audio[0].end(); await tick();
  assert.equal(f.requests[2].text, "Third sentence.");
  assert.equal(f.audio[1].paused, false);
  f.requests[2].succeed(); f.audio[1].end(); await tick();
  f.audio[2].end(); await tick();
  assert.equal(speakingState().phase, "waiting");
  assert.equal(f.requests.length, 3, "unfinished tail is retained");
  updateStreamingSpeech("incremental", "First sentence. Unfinished becomes second. Third sentence. Final tail", { done: true });
  assert.equal(f.requests[3].text, "Final tail");
  f.requests[3].succeed(); await tick();
  f.audio[3].end(); assert.equal(await complete, "completed");
  assert.equal(speakingState(), null);
});

test("Stop cancels synthesis, audio and idle gaps, and later tokens never restart a reading", async t => {
  const f = fixture(t);
  const pending = startStreamingSpeech("pending");
  updateStreamingSpeech("pending", "First.");
  stopSpeaking(); assert.equal(await pending, "cancelled"); await tick();
  assert.equal(f.requests[0].signal.aborted, true);
  updateStreamingSpeech("pending", "First. Second.", { done: true });
  assert.equal(f.requests.length, 1);
  const playing = startStreamingSpeech("playing");
  updateStreamingSpeech("playing", "First. Second.");
  f.requests[1].succeed(); await tick();
  assert.equal(f.audio.length, 1);
  stopSpeaking(); assert.equal(await playing, "cancelled"); await tick();
  assert.equal(f.audio[0].paused, true);
  assert.equal(f.requests[2].signal.aborted, true, "prefetch also stops");
  assert.equal(f.revoked.length, 1);
  const idle = startStreamingSpeech("idle");
  stopSpeaking(); assert.equal(await idle, "cancelled");
  updateStreamingSpeech("idle", "Late sentence.");
  assert.equal(f.requests.length, 3);
});

test("voice errors propagate and stay visible after subsequent deltas; explicit retry clears them", async t => {
  const f = fixture(t), errors = [];
  const unsubscribe = onSpeechError((id, error) => errors.push({ id, error }));
  t.after(unsubscribe);
  const complete = startStreamingSpeech("failed");
  const rejected = assert.rejects(complete, /fixture unavailable/);
  updateStreamingSpeech("failed", "First sentence.");
  f.requests[0].fail("fixture unavailable"); await rejected;
  assert.equal(speechError("failed"), "fixture unavailable");
  updateStreamingSpeech("failed", "First sentence. More tokens.", { done: true });
  assert.equal(f.requests.length, 1);
  assert.equal(errors.at(-1).error, "fixture unavailable");
  const retry = startStreamingSpeech("failed");
  assert.equal(speechError("failed"), null);
  stopSpeaking(); await retry;
});

test("a changed prefix cancels obsolete queued continuation and manual playback replaces streaming", async t => {
  const f = fixture(t);
  const streaming = startStreamingSpeech("old");
  updateStreamingSpeech("old", "Original. Obsolete continuation.");
  f.requests[0].succeed(); await tick();
  updateStreamingSpeech("old", "Correction."); assert.equal(await streaming, "cancelled");
  assert.equal(f.audio[0].paused, true);
  assert.equal(f.requests[1].signal.aborted, true);
  const replacement = startStreamingSpeech("replaced");
  const manual = speakText("manual", "Read the entire unfinished answer");
  assert.equal(await replacement, "cancelled", "manual takeover is not a completed automatic queue");
  assert.equal(f.requests[2].text, "Read the entire unfinished answer");
  f.requests[2].succeed(); await tick();
  f.audio[1].end(); await manual;
});

test("audio failure aborts pending synthesis and reports an error without leaking an object URL", async t => {
  const f = fixture(t);
  const complete = startStreamingSpeech("audio-error");
  const rejected = assert.rejects(complete, /could not be played/);
  updateStreamingSpeech("audio-error", "First. Second.");
  f.requests[0].succeed(); await tick();
  f.audio[0].onerror(); await rejected;
  assert.equal(f.requests[1].signal.aborted, true);
  assert.equal(speechError("audio-error"), "That audio could not be played.");
});
