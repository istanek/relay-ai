import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { appWindow } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

/**
 * Dictation, end to end in the real window: the microphone opens, the samples reach the server in the one shape
 * whisper.cpp reads, the transcript lands in the composer, and with no speech runtime installed the failure says so
 * and opens the page that fixes it.
 *
 * The microphone is Chromium's synthetic one (--use-fake-device-for-media-stream), so this check records a tone from
 * a device that does not exist rather than whatever is on the desk of whoever runs it. The permission still goes
 * through the app's own handler (electron/app-permissions.js, applied by scripts/ui-shell.cjs), which is the half of
 * this that matters: the same rule hands over the microphone and refuses the camera.
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const errors = [];
let app, server, page, url;

const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  return response.end(JSON.stringify({ choices: [{ message: { content: "Heard you." }, finish_reason: "stop" }] }));
}, { metadata: true });

const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1",
  SPARK_MCP_HIDDEN: "*", SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, LLAMA_MODEL_DIRS: join(temp.path, "external"),
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "NVIDIA test",
  LLM_TEST_MODEL: "", LLM_MODEL: "test-model", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false",
  REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "", IMAGE_GENERATOR_ENDPOINT: "" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];

async function start() {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  url = `http://127.0.0.1:${port}`;
  let log = "", ready = false;
  Object.assign(env, standaloneSession(url).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], {
    cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", chunk => log += chunk); server.stderr.on("data", chunk => log += chunk);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, url)).ok) { ready = true; break; } } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "The isolated server must start.");
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile") };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"),
    // A microphone that plays a tone, so nothing on this machine is recorded. No fake UI switch: the permission
    // prompt is what the app's own handler answers, and answering it is what this check is for.
    args: ["--use-fake-device-for-media-stream", join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  page = await appWindow(app); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
}
async function stop() {
  if (app) { await app.close(); app = null; }
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  server = null;
}

const output = join(root, "tests/.tmp/ui-dictation");
async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}

/** The WAV the composer posted, pulled out of the multipart body it was posted in. */
function wavFrom(body) {
  const at = body.indexOf(Buffer.from("RIFF", "latin1"));
  assert.ok(at >= 0, "The request must carry a RIFF file.");
  return body.subarray(at);
}

const microphone = () => page.getByRole("button", { name: "Dictate a message", exact: true });
const recordFor = async (ms, name, byKey = false) => {
  if (byKey) await page.keyboard.press("c"); else await microphone().click();
  await page.locator('.sp-dictate[data-state="recording"]').waitFor();
  await page.waitForTimeout(ms);
  if (name) await shot(name);
  if (byKey) await page.keyboard.press("c"); else await page.getByRole("button", { name: "Stop dictating", exact: true }).click();
};

try {
  await start();
  await microphone().waitFor();

  let posted = null;
  await page.route("**/api/speech/transcribe", async route => {
    posted = route.request().postDataBuffer();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ text: "ahoj, tohle je diktát", ms: 120, seconds: 1, language: "auto" }) });
  });

  await page.getByLabel("Message", { exact: true }).fill("Poznámka:");
  await recordFor(1200, "recording.png");
  await page.waitForFunction(() => document.querySelector("textarea.sp-input")?.value?.includes("ahoj, tohle je diktát"));
  assert.equal(await page.getByLabel("Message", { exact: true }).inputValue(), "Poznámka: ahoj, tohle je diktát",
    "The transcript is added to the draft, not put in place of it.");

  assert.ok(posted, "The recording must have been posted.");
  const wav = wavFrom(posted);
  assert.equal(wav.toString("latin1", 0, 4), "RIFF");
  assert.equal(wav.toString("latin1", 8, 12), "WAVE");
  assert.equal(wav.toString("latin1", 12, 16), "fmt ");
  assert.equal(wav.readUInt16LE(20), 1, "PCM");
  assert.equal(wav.readUInt16LE(22), 1, "mono");
  assert.equal(wav.readUInt32LE(24), 16000, "16 kHz");
  assert.equal(wav.readUInt16LE(34), 16, "16-bit");
  const samples = wav.readUInt32LE(40) / 2;
  assert.ok(samples > 16000 * 0.5, `a second of recording is more than ${samples} samples`);
  // The fake device plays a tone, so the samples must not be silence: a graph that never ran would be all zeroes.
  let loudest = 0;
  for (let at = 44; at + 1 < wav.length; at += 2) loudest = Math.max(loudest, Math.abs(wav.readInt16LE(at)));
  assert.ok(loudest > 1000, `the recording carries audio (peak ${loudest})`);
  console.log(`Dictation passed: ${(samples / 16000).toFixed(1)}s of 16 kHz mono PCM reached the server, transcript appended to the draft.`);
  await shot("dictated.png");

  // Now the real route, with nothing installed in this profile: the failure has somewhere to send you.
  await page.unroute("**/api/speech/transcribe");
  await page.getByLabel("Message", { exact: true }).fill("");
  // The same recording from the keyboard. C is a letter while the composer has focus, so Escape steps out of an
  // empty box first - which is the way back to the shortcut, and the thing worth checking about it.
  await page.getByLabel("Message", { exact: true }).press("Escape");
  await page.waitForFunction(() => document.activeElement?.tagName !== "TEXTAREA");
  await recordFor(700, undefined, true);
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("heading", { name: "Voice", exact: true }).waitFor();
  await settings.getByText("Not installed yet.", { exact: true }).waitFor();
  for (const model of ["base", "small", "large-v3-turbo"]) {
    assert.ok((await settings.getByLabel("Speech model", { exact: true }).textContent())?.includes(model), model);
  }
  await settings.getByLabel("Speech model", { exact: true }).selectOption("large-v3-turbo");
  await settings.getByText(/about as long as the recording/).waitFor();
  await settings.getByLabel("Spoken language", { exact: true }).selectOption("cs");
  await page.waitForFunction(() => document.querySelector('select[aria-label="Spoken language"]')?.value === "cs");
  // Ending the recording where the sentence ends is on by default and can be turned off; the detector itself is
  // lib/client/endpointing.ts and is measured there, because Chromium's fake microphone plays an unbroken tone and never
  // falls silent for it to notice.
  const silence = settings.getByLabel("Stop when I stop speaking", { exact: true });
  assert.equal(await silence.isChecked(), true);
  // click, not uncheck: the box is controlled by the saved setting, so it stays checked until the POST answers.
  await silence.click();
  await page.waitForFunction(() => document.querySelector('input[aria-label="Stop when I stop speaking"]')?.checked === false);
  // The redesign keeps Voice mounted behind the other sections while Settings is open, where main mounted it anew on
  // every return, and it read its state once for the whole time. It reads again each time it is shown
  // (app/useReadWhenShown.ts): a language saved from outside while Connections is shown is in the select on return,
  // after one read, and the speech model picked above, which is not installed, is still picked.
  const voiceReads = [];
  page.on("request", request => {
    const asked = new URL(request.url());
    if (request.method() === "GET" && asked.pathname === "/api/speech" && asked.searchParams.get("voices") === "1") voiceReads.push(asked.href);
  });
  await settings.getByRole("button", { name: "Connections", exact: true }).click();
  await settings.getByRole("heading", { name: "Connections", exact: true }).waitFor();
  const saveOutside = async body => {
    const outside = await sessionFetch(env, `${url}/api/speech`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(outside.ok, `${JSON.stringify(body)} must be saved from outside the page: ${outside.status}`);
  };
  await saveOutside({ action: "language", language: "de" });
  // The voice provider is saved from outside too. Nobody touched the voice form, so on return its select shows the
  // provider saved now and the section has no unsaved change: left on the provider saved before, the select was an
  // unsaved change nobody made, which Save settings then wrote back over the one saved elsewhere.
  await saveOutside({ action: "voice", voice: { provider: "windows" } });
  await settings.getByRole("button", { name: "Voice", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('select[aria-label="Spoken language"]')?.value === "de");
  assert.equal(voiceReads.length, 1, "A return to the section reads its state once.");
  assert.equal(await settings.getByLabel("Speech model", { exact: true }).inputValue(), "large-v3-turbo", "The read on return keeps the model that was picked and is not installed");
  assert.equal(await silence.isChecked(), false);
  assert.equal(await settings.getByLabel("Voice provider", { exact: true }).inputValue(), "windows", "A voice form nobody touched follows the provider saved now");
  assert.equal(await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Voice", exact: true }).count(), 1,
    "A provider saved elsewhere is not an unsaved change of this section");
  await shot("voice-read-on-return.png");
  // No voice again, as the steps below found it.
  await saveOutside({ action: "voice", voice: { provider: "off" } });
  await page.reload();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settings.getByRole("button", { name: "Voice", exact: true }).click();
  assert.equal(await silence.isChecked(), false, "and the choice is kept");
  await shot("voice-settings.png");
  console.log("A missing runtime opens Settings > Voice, which offers all three models and keeps the spoken language.");

  // Reading an answer out loud, through the synthesiser Windows ships - the one provider that needs no download,
  // which is why it is here rather than a mock: what comes back is real audio made by this machine.
  // Reading answers without being asked is a choice, and it is kept.
  const aloud = settings.getByLabel("Read answers aloud automatically", { exact: true });
  assert.equal(await aloud.isChecked(), false, "off until somebody turns it on");
  await aloud.click();
  await page.waitForFunction(() => document.querySelector('input[aria-label="Read answers aloud automatically"]')?.checked === true);

  // 2026-12-19: the redesigned Settings > Voice (840a18e8, app/SpeechSettings.tsx) words three things anew, and the
  // steps below follow it word for word: a saved voice answers "Voice saved." where it said "Saved." (save()), the
  // button that plays the voice is "Save and test" where it was "Test" (it saved first before as well), and a voice
  // that played answers "Voice saved and tested." where it said "Played. Save the voice to keep it." (tryVoice()).
  await settings.getByLabel("Voice provider", { exact: true }).selectOption("windows");
  await settings.getByRole("button", { name: "Save voice", exact: true }).click();
  await settings.getByText("Voice saved.", { exact: true }).waitFor();
  // A service wants a key, and refuses without one rather than failing later at the first answer.
  await settings.getByLabel("Voice provider", { exact: true }).selectOption("openai");
  await settings.getByRole("button", { name: "Save voice", exact: true }).click();
  await settings.getByText(/Add the API key/).waitFor();
  assert.equal(await settings.getByLabel("Voice API key", { exact: true }).getAttribute("type"), "password");
  await settings.getByLabel("Voice provider", { exact: true }).selectOption("windows");
  await settings.getByRole("button", { name: "Save voice", exact: true }).click();
  await settings.getByText("Voice saved.", { exact: true }).waitFor();
  // 2026-11-12: counted as the body arrives, not read from content-length. The route still sets that header
  // (app/api/speech/speak/route.ts), but Next 16.4 (in since 4724101, 2026-11-04) drops content-length from what a
  // route handler returns (FORBIDDEN_HEADERS in next/dist/server/send-response.js) and sends the body chunked, so the
  // header this read was gone and the count was 0 while the audio played. Not the body itself: the page reads it as
  // a blob and Playwright cannot have it twice (response.body() comes back empty). The figure is what the network
  // stack received for the body, so it includes the few bytes of chunk framing.
  const spoken = page.waitForResponse(response => response.url().endsWith("/api/speech/speak") && response.request().method() === "POST");
  await settings.getByRole("button", { name: "Save and test", exact: true }).click();
  await settings.getByText("Voice saved and tested.", { exact: true }).waitFor();
  const answer = await spoken;
  assert.equal(answer.status(), 200);
  assert.equal(answer.headers()["content-type"], "audio/wav", "the Windows synthesiser writes a WAV file");
  const spokenBytes = (await answer.request().sizes()).responseBodySize;
  assert.ok(spokenBytes > 20_000, `the synthesiser returned audio (${spokenBytes} bytes)`);
  await shot("voice-settings-speaking.png");
  console.log(`A voice reads answers: ${Math.round(spokenBytes / 1024)} kB of audio from the Windows synthesiser.`);

  await page.reload();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settings.getByRole("button", { name: "Voice", exact: true }).click();
  assert.equal(await settings.getByLabel("Voice provider", { exact: true }).inputValue(), "windows", "the voice is kept");

  // The same permission that opened the microphone must not open the camera.
  const camera = await page.evaluate(async () => {
    try { const stream = await navigator.mediaDevices.getUserMedia({ video: true }); for (const track of stream.getTracks()) track.stop(); return "allowed"; }
    catch (error) { return error.name; }
  });
  assert.equal(camera, "NotAllowedError", "The camera is refused by the same handler that allows the microphone.");
  console.log("The camera is refused.");

  assert.deepEqual(errors, []);
} catch (error) { if (app && page) await shot("test-failure.png").catch(() => {}); console.error({ error: String(error), errors }); throw error; }
finally { await stop(); await provider.close(); temp.cleanup(); }
