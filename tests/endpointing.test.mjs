import test from "node:test";
import assert from "node:assert/strict";
import { blockLevel, createEndpointer } from "../lib/client/endpointing.ts";

/** 128 ms per block, which is what the worklet sends. */
const BLOCK = 128;
const play = (detector, pattern) => {
  let last = detector.state;
  for (const [rms, ms] of pattern) for (let left = ms; left > 0; left -= BLOCK) last = detector.feed(rms, Math.min(BLOCK, left));
  return last;
};

test("a sentence, then silence, ends the recording", () => {
  const detector = createEndpointer();
  // 400 ms of room, two seconds of speech, then quiet.
  assert.equal(play(detector, [[0.004, 400], [0.09, 2000], [0.004, 1400]]), "speaking", "a pause shorter than the limit is a pause");
  assert.equal(play(detector, [[0.004, 300]]), "stopped");
});

test("silence before anybody has spoken is somebody thinking, not an ending", () => {
  const detector = createEndpointer();
  assert.equal(play(detector, [[0.004, 400], [0.004, 20_000]]), "listening");
  assert.equal(play(detector, [[0.09, 1000], [0.004, 1600]]), "stopped", "and it ends once they have said something");
});

test("a cough is not a dictation", () => {
  const detector = createEndpointer({ minSpeechMs: 400 });
  // 256 ms of noise, then quiet well past the silence limit.
  assert.equal(play(detector, [[0.004, 400], [0.2, 256], [0.004, 4000]]), "speaking");
});

test("the bar is a multiple of the room, not a constant", () => {
  // A laptop with a fan: the room sits where a constant threshold would call it speech for ever.
  const loud = createEndpointer();
  play(loud, [[0.02, 400]]);
  assert.ok(loud.threshold > 0.05, `a loud room raises the bar (${loud.threshold})`);
  assert.equal(play(loud, [[0.02, 5000]]), "listening", "and its own noise is not speech");

  const quiet = createEndpointer();
  play(quiet, [[0.0005, 400]]);
  assert.equal(quiet.threshold, 0.012, "a silent room uses the absolute minimum rather than three times nothing");
});

test("speaking from the first moment still ends", () => {
  // The calibration window is capped, so talking over it cannot raise the bar above everything that follows.
  const detector = createEndpointer();
  assert.equal(play(detector, [[0.3, 2000], [0.004, 1600]]), "stopped");
});

test("a microphone left open stops on its own", () => {
  const detector = createEndpointer({ maxMs: 5000, silenceMs: 60_000 });
  assert.equal(play(detector, [[0.004, 400], [0.09, 4800]]), "stopped");
});

test("the level of a block is its RMS", () => {
  assert.equal(blockLevel([]), 0);
  assert.equal(blockLevel([0, 0, 0]), 0);
  assert.equal(blockLevel([1, -1, 1, -1]), 1);
  assert.equal(Math.round(blockLevel([0.5, -0.5]) * 1000) / 1000, 0.5);
  assert.ok(blockLevel(new Float32Array([0.2, 0, -0.2, 0])) > 0.14);
});
