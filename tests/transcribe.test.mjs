import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { AUDIO_RATE, cleanTranscript, MAX_AUDIO_BYTES, readWav, transcribe } from "../lib/integrations/transcribe.ts";

/**
 * A WAV the way a browser writes one. `extra` is a chunk in front of the audio, which is the thing a parser that
 * reads `data` at a fixed offset gets wrong.
 */
function wav({ rate = AUDIO_RATE, channels = 1, bits = 16, format = 1, seconds = 1, extra = null } = {}) {
  const bytesPerFrame = channels * (bits / 8), data = Buffer.alloc(Math.round(rate * seconds) * bytesPerFrame);
  const chunk = (id, body) => {
    const header = Buffer.alloc(8);
    header.write(id, 0, "latin1"); header.writeUInt32LE(body.length, 4);
    return Buffer.concat(body.length % 2 ? [header, body, Buffer.alloc(1)] : [header, body]);
  };
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(format, 0); fmt.writeUInt16LE(channels, 2); fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * bytesPerFrame, 8); fmt.writeUInt16LE(bytesPerFrame, 12); fmt.writeUInt16LE(bits, 14);
  const body = Buffer.concat([Buffer.from("WAVE", "latin1"), chunk("fmt ", fmt), ...(extra ? [chunk(extra[0], Buffer.from(extra[1], "latin1"))] : []), chunk("data", data)]);
  const riff = Buffer.alloc(8);
  riff.write("RIFF", 0, "latin1"); riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

test("the audio is read chunk by chunk, so a chunk in front of the data does not shift it", () => {
  assert.deepEqual(readWav(wav({ seconds: 2 })), { rate: 16000, channels: 1, bits: 16, bytes: 64000, seconds: 2 });
  // A LIST chunk, and an odd-sized one so the word-alignment pad byte is in play too.
  assert.equal(readWav(wav({ seconds: 2, extra: ["LIST", "INFOrecorded here"] })).seconds, 2);
  assert.equal(readWav(wav({ seconds: 2, extra: ["LIST", "odd"] })).seconds, 2);
});

test("anything that is not 16 kHz mono 16-bit PCM is refused before the model sees it", () => {
  for (const shape of [{ rate: 44100 }, { channels: 2 }, { bits: 8 }, { format: 3 }]) {
    assert.throws(() => readWav(wav(shape)), /16000 Hz mono 16-bit PCM/, JSON.stringify(shape));
  }
  assert.throws(() => readWav(Buffer.alloc(100)), /not a WAV file/);
  assert.throws(() => readWav(Buffer.from("RIFF....WAVEfmt ", "latin1")), /not a WAV file/);
  const silent = wav({ seconds: 0 });
  assert.throws(() => readWav(silent), /contains no audio/);
});

test("what the model heard and chose not to transcribe is not words anybody said", () => {
  assert.equal(cleanTranscript(" [BLANK_AUDIO]\n Ahoj, jak se máš? \n[ Silence ]\n"), "Ahoj, jak se máš?");
  assert.equal(cleanTranscript("(wind blowing)\nthe meeting is at four\n"), "the meeting is at four");
  // A bracket inside a sentence is part of the sentence; only the whole-line aside goes.
  assert.equal(cleanTranscript("call it plan (b) and move on"), "call it plan (b) and move on");
  assert.equal(cleanTranscript("[BLANK_AUDIO]"), "");
});

test("a recording too short or too long to be one is refused without an installed model", async () => {
  await assert.rejects(() => transcribe(Buffer.alloc(MAX_AUDIO_BYTES + 1)), /too long/);
  await assert.rejects(() => transcribe(wav({ seconds: 0.05 })), /too short/);
});

test("with nothing installed, transcription says so rather than failing obscurely", async () => {
  const { closeDb } = await import("../lib/storage/db.ts");
  const { tempWorkspace } = await import("./helpers.mjs");
  const temp = tempWorkspace();
  const before = { ...process.env };
  try {
    Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent") });
    await assert.rejects(() => transcribe(wav({ seconds: 2 })), /not set up yet/);
  } finally {
    closeDb();
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
    temp.cleanup();
  }
});
