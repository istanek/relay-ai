import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { closeDb } from "../lib/storage/db.ts";
import { MAX_SPOKEN, OUTPUT_PATH, saveVoiceSettings, speak, TEXT_PATH, voiceSettings } from "../lib/integrations/speak.ts";
import { speechHome } from "../lib/integrations/speechInstall.ts";
import { tempWorkspace } from "./helpers.mjs";

const nativeNode = process.env.SPARK_TEST_NODE || process.execPath;
const fixture = fileURLToPath(new URL("./fixtures/fake-voice.mjs", import.meta.url));
const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function profile() {
  const temp = tempWorkspace();
  cleanups.push(() => { closeDb(); temp.cleanup(); });
  // SPARK_CHAT_CONFIG_FILE as well, and not optional: without it configPath() falls back to .env.local in the working
  // directory, so a test that saves a key writes it into the developer's own configuration - which happened, and the
  // app then started with a fixture key in its environment and used it against the real service.
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "db.sqlite"), SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  return temp.path;
}

/** The fixture provider, wired the way somebody would wire Piper or Kokoro. */
const fakeVoice = (extra = []) => saveVoiceSettings({
  provider: "command", command: nativeNode,
  args: [fixture, "--in", TEXT_PATH, "--out", `${OUTPUT_PATH}.wav`, "--voice", "{voice}", ...extra],
  voice: "Fixture",
});

test("nothing speaks until a provider is chosen", async () => {
  profile();
  assert.equal(voiceSettings().provider, "off");
  await assert.rejects(() => speak("Anything at all."), /No voice is set up/);
});

test("the text and the output path reach the program, and the audio comes back", async () => {
  profile();
  fakeVoice();
  // Text that would be a disaster through a shell. It is a file the provider reads, so it is a sentence.
  const said = 'Hello. $(whoami) `id` "quoted" & | > ; rm -rf / and a dash.';
  const spoken = await speak(said);
  assert.equal(spoken.type, "audio/wav");
  assert.equal(spoken.audio.toString("latin1", 0, 4), "RIFF");
  assert.equal(spoken.audio.subarray(44).toString("utf8"), `[Fixture] ${said}`, "the program was handed the text, not a command line");
  assert.ok(spoken.ms >= 0);
});

test("the files it writes do not outlive the call", async () => {
  const root = profile();
  fakeVoice();
  await speak("One sentence.");
  const folder = join(speechHome(), ".voice");
  assert.deepEqual(existsSync(folder) ? readdirSync(folder) : [], [], "neither the text nor the audio is left behind");
  assert.ok(root.length > 0);
});

test("a provider that fails, or writes nothing, says so rather than returning silence", async () => {
  profile();
  fakeVoice(["--fail"]);
  await assert.rejects(() => speak("Anything."), /The voice did not answer/);
  fakeVoice(["--empty"]);
  await assert.rejects(() => speak("Anything."), /wrote no audio/);
});

test("a provider that reads standard input needs no text file", async () => {
  profile();
  // Piper has no input-file option at all - it reads the text from stdin - which is how this came to exist.
  saveVoiceSettings({ provider: "command", command: nativeNode, voice: "Fixture", stdin: true,
    args: [fixture, "--stdin", "--out", `${OUTPUT_PATH}.wav`, "--voice", "{voice}"] });
  const spoken = await speak("Ahoj Martine.");
  assert.equal(spoken.audio.subarray(44).toString("utf8"), "[Fixture] Ahoj Martine.", "the text arrived on stdin");
});

test("a command provider has to say where the text comes from and where the audio goes", async () => {
  profile();
  const base = { provider: "command", command: nativeNode, voice: "" };
  assert.throws(() => saveVoiceSettings({ ...base, args: [fixture, "--out", OUTPUT_PATH] }), /\{text_path\}/);
  assert.equal(saveVoiceSettings({ ...base, stdin: true, args: [fixture, "--out", `${OUTPUT_PATH}.wav`] }).stdin, true, "unless the text goes on stdin");
  assert.throws(() => saveVoiceSettings({ ...base, args: [fixture, "--in", TEXT_PATH] }), /\{output_path\}/);
  assert.throws(() => saveVoiceSettings({ ...base, command: "", args: [TEXT_PATH, OUTPUT_PATH] }), /the program that speaks/);
  // A path with separators must be absolute and real; a bare name is left to PATH, as an MCP server's is.
  assert.throws(() => saveVoiceSettings({ ...base, command: "voices\\piper.exe", args: [TEXT_PATH, OUTPUT_PATH] }), /full path/);
  assert.throws(() => saveVoiceSettings({ ...base, command: join(process.cwd(), "no-such-voice.exe"), args: [TEXT_PATH, OUTPUT_PATH] }), /not there/);
  assert.equal(saveVoiceSettings({ ...base, command: "piper", args: [TEXT_PATH, OUTPUT_PATH] }).command, "piper");
});

test("the settings refuse what they cannot store", async () => {
  profile();
  assert.throws(() => saveVoiceSettings({ provider: "sing" }), /Unknown voice provider/);
  assert.throws(() => saveVoiceSettings({ provider: "off", args: Array.from({ length: 65 }, () => "x") }), /up to 64/);
  assert.throws(() => saveVoiceSettings({ provider: "off", args: ["x".repeat(1025)] }), /up to 64/);
  // "off" keeps whatever was configured, so turning the voice off and on again does not retype it.
  fakeVoice();
  assert.equal(saveVoiceSettings({ provider: "off" }).command, nativeNode);
  assert.equal(voiceSettings().args.includes("--voice"), true);
});

test("an empty answer, and one nobody would sit through, are both refused", async () => {
  profile();
  fakeVoice();
  await assert.rejects(() => speak("   "), /nothing to read/);
  await assert.rejects(() => speak("a".repeat(MAX_SPOKEN + 1)), /too long to read/);
});

test("a saved key is written to this profile's configuration and nowhere else", async () => {
  const { existsSync, readFileSync } = await import("node:fs");
  const root = profile();
  saveVoiceSettings({ provider: "openai", model: "gpt-4o-mini-tts", voice: "alloy", baseUrl: "https://api.openai.com/v1", key: "sk-fixture-key" });
  const here = join(root, "config.env");
  assert.equal(existsSync(here), true, "the profile's own file");
  assert.match(readFileSync(here, "utf8"), /SPEECH_OPENAI_KEY=/);
  // The one that must never be touched: the developer configuration in the working directory.
  const outside = join(process.cwd(), ".env.local");
  if (existsSync(outside)) assert.doesNotMatch(readFileSync(outside, "utf8"), /^SPEECH_(OPENAI|ELEVENLABS)_KEY=/m);
});

test("a service speaks over HTTP, with its key never leaving the machine in the settings", async () => {
  const { fakeProvider } = await import("./helpers.mjs");
  const { voiceKeyName } = await import("../lib/integrations/speak.ts");
  profile();
  let seen = null;
  const service = await fakeProvider((body, response, _count, request) => {
    seen = { url: request.url, auth: request.headers.authorization || "", xi: request.headers["xi-api-key"] || "", body };
    response.writeHead(200, { "content-type": "audio/mpeg" });
    response.end(Buffer.from("ID3spoken"));
  });
  cleanups.push(() => void service.close());

  // The key goes in once and never comes back; what is reported is that there is one.
  const saved = saveVoiceSettings({ provider: "openai", model: "gpt-4o-mini-tts", voice: "alloy", baseUrl: service.url, key: "sk-fixture-key" });
  assert.equal(saved.keyConfigured, true);
  assert.equal(Object.values(saved).includes("sk-fixture-key"), false, "the key is not in the settings");
  assert.equal(process.env[voiceKeyName("openai")], "sk-fixture-key");

  const spoken = await speak("Ahoj Martine.");
  assert.equal(spoken.type, "audio/mpeg");
  assert.equal(spoken.audio.toString("utf8"), "ID3spoken");
  assert.match(seen.url, /\/audio\/speech$/);
  assert.equal(seen.auth, "Bearer sk-fixture-key");
  assert.deepEqual({ model: seen.body.model, voice: seen.body.voice, input: seen.body.input }, { model: "gpt-4o-mini-tts", voice: "alloy", input: "Ahoj Martine." });

  // ElevenLabs puts the voice in the path and the key in its own header.
  saveVoiceSettings({ provider: "elevenlabs", model: "eleven_multilingual_v2", voice: "abc123", baseUrl: service.url, key: "el-fixture-key" });
  await speak("Ahoj.");
  assert.match(seen.url, /\/text-to-speech\/abc123$/);
  assert.equal(seen.xi, "el-fixture-key");
  assert.equal(seen.body.model_id, "eleven_multilingual_v2");
});

test("a service has to be named, reachable over TLS, and hold a key", async () => {
  profile();
  const base = { provider: "openai", model: "gpt-4o-mini-tts", voice: "alloy", key: "sk-x" };
  assert.throws(() => saveVoiceSettings({ ...base, baseUrl: "http://api.openai.com/v1" }), /https/);
  assert.throws(() => saveVoiceSettings({ ...base, baseUrl: "https://user:pass@api.openai.com/v1" }), /https/);
  assert.throws(() => saveVoiceSettings({ ...base, baseUrl: "https://api.openai.com/v1", model: " " }), /Name the model/);
  assert.throws(() => saveVoiceSettings({ ...base, baseUrl: "https://api.openai.com/v1", voice: " " }), /Name the voice/);
  assert.throws(() => saveVoiceSettings({ provider: "elevenlabs", model: "m", voice: "v", baseUrl: "https://api.elevenlabs.io/v1" }), /API key/);
});

test("a voice the chosen model cannot speak is refused here, not by OpenAI", async () => {
  const { openaiVoicesFor, OPENAI_VOICE_CHOICES } = await import("../lib/integrations/speak.ts");
  profile();
  const base = { provider: "openai", baseUrl: "https://api.openai.com/v1", key: "sk-fixture-key" };
  // Measured against the real thing: tts-1 answered 400 with exactly this list, for a voice only the newer model has.
  assert.deepEqual(openaiVoicesFor("tts-1"), ["alloy", "ash", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer"]);
  assert.equal(openaiVoicesFor("tts-1-hd").includes("marin"), false);
  assert.equal(openaiVoicesFor("gpt-4o-mini-tts").includes("marin"), true);
  assert.equal(openaiVoicesFor("gpt-4o-mini-tts").includes("cedar"), true);
  assert.deepEqual(Object.keys(OPENAI_VOICE_CHOICES).sort(), ["gpt-4o-mini-tts", "tts-1", "tts-1-hd"]);

  assert.throws(() => saveVoiceSettings({ ...base, model: "tts-1", voice: "marin" }), /tts-1 speaks .*not marin/);
  assert.equal(saveVoiceSettings({ ...base, model: "tts-1", voice: "nova" }).voice, "nova");
  assert.equal(saveVoiceSettings({ ...base, model: "gpt-4o-mini-tts", voice: "cedar" }).voice, "cedar");
  // Another service behind an OpenAI-compatible address has its own voices; only OpenAI's own list is enforced.
  assert.equal(saveVoiceSettings({ ...base, baseUrl: "https://voices.example.com/v1", model: "tts-1", voice: "anything" }).voice, "anything");
});
