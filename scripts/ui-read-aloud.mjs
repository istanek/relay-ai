import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

/**
 * Automatic speech and compact message actions in the real window. Idle messages have a Copy icon and no manual
 * Read aloud action. Settings still enables speech while a response arrives, with Stop from the first synthesis
 * request onward. tests/fixtures/fake-voice.mjs supplies real WAV playback without a paid provider.
 *
 * Run from a source-only checkout without developer environment files, after building and bundling that checkout:
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-read-aloud.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  assert.equal(existsSync(join(root, file)), false, `Run the speech UI check from a source-only checkout without ${file}.`);
}
assert.ok(process.env.SPARK_PLAYWRIGHT_MODULE, "Set SPARK_PLAYWRIGHT_MODULE to the installed playwright/index.mjs.");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const temp = tempWorkspace();
const errors = [];
let app, server, page, url;
const pendingStreams = [], heldStreams = [];
const speechGates = [];
const spoken = [];
const proof = {};
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function eventually(condition, message, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await condition()) return; await pause(25); }
  assert.fail(message);
}

/** The test, not a timer, decides when this same model response may emit its next delta or finish. */
function heldResponse(first = "") {
  let response, release;
  const done = new Promise(resolve => { release = resolve; });
  const fixture = {
    startedAt: null, finishedAt: null,
    open(stream) {
      response = stream; fixture.startedAt = Date.now();
      stream.on("close", release);
      if (first) fixture.delta(first);
      return done;
    },
    delta(text) {
      assert.ok(response && !fixture.finishedAt, "A held response must be open when its next delta is released.");
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
    },
    finishWithTool(name, args) {
      assert.ok(response && !fixture.finishedAt, "A tool call belongs to an open held response.");
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `speech_tool_${heldStreams.indexOf(fixture)}`,
        type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] })}\n\n`);
      fixture.finish("tool_calls");
    },
    finish(reason = "stop") {
      if (fixture.finishedAt) return;
      fixture.finishedAt = Date.now();
      if (response && !response.destroyed) {
        response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: reason }] })}\n\n`);
        response.end("data: [DONE]\n\n");
      }
      release();
    },
  };
  pendingStreams.push(fixture); heldStreams.push(fixture);
  return fixture;
}

const ANSWER = [
  "## What I found",
  "",
  "The first sentence is short. The second sentence says a little more about what was read, so that the answer is",
  "long enough to be cut into several pieces rather than spoken in one.",
  "",
  "```bash",
  "rm -rf /nothing-should-say-this",
  "```",
  "",
  "A third sentence closes it off with a [link](https://example.com/page) and some **emphasis**.",
].join("\n");

const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Read aloud chat" } }] }));
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.flushHeaders();
  const held = pendingStreams.shift();
  if (held) return held.open(response);
  for (const piece of ANSWER.match(/[\s\S]{1,40}/g)) {
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
  }
  response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
  response.end("data: [DONE]\n\n");
}, { metadata: true });

const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1",
  SPARK_MCP_HIDDEN: "*", SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, LLAMA_MODEL_DIRS: join(temp.path, "external"),
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "NVIDIA test",
  LLM_TEST_MODEL: "", LLM_MODEL: "test-model", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false",
  AGENT_AUTO_LEARN: "false", REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "", IMAGE_GENERATOR_ENDPOINT: "" };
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
    args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  page = await appWindow(app); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
  // Observe clipboard writes at the browser boundary without reading or changing the user's OS clipboard.
  await page.evaluate(() => {
    window.__copiedMessages = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async value => { window.__copiedMessages.push(value); },
    } });
  });
  // Observe the real media element. Playback is not stubbed: a `playing` event must come from Chromium's WAV player.
  await page.evaluate(() => {
    window.__speechMedia = [];
    let sequence = 0;
    const play = HTMLMediaElement.prototype.play, pause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.play = function () {
      if (!this.__speechTestId) {
        this.__speechTestId = ++sequence;
        for (const kind of ["playing", "ended", "error"]) this.addEventListener(kind, () => {
          window.__speechMedia.push({ kind, id: this.__speechTestId, at: Date.now() });
        });
      }
      window.__speechMedia.push({ kind: "play", id: this.__speechTestId, at: Date.now() });
      return play.call(this);
    };
    HTMLMediaElement.prototype.pause = function () {
      window.__speechMedia.push({ kind: "pause", id: this.__speechTestId, at: Date.now(), beforeEnd: !this.ended });
      return pause.call(this);
    };
  });
  page.on("request", request => {
    if (request.url().endsWith("/api/speech/speak") && request.method() === "POST") {
      spoken.push({ text: request.postDataJSON()?.text ?? "", at: Date.now() });
    }
  });
}
async function stop() {
  if (app) { await app.close(); app = null; }
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  server = null;
}

const output = join(root, "tests/.tmp/ui-read-aloud");
async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}

/** A voice that takes its time, so this check can look at the window while the first piece is still being made. */
const SLOW_MS = 1200;
async function useFakeVoice({ delay = SLOW_MS, duration = 0, fail = false } = {}) {
  const response = await sessionFetch(env, `${url}/api/speech`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "voice", voice: {
      provider: "command", command: process.execPath, stdin: false,
      args: [join(root, "tests/fixtures/fake-voice.mjs"), "--in", "{text_path}", "--out", "{output_path}",
        "--delay", String(delay), "--duration", String(duration), ...(fail ? ["--fail"] : [])],
    } }),
  });
  assert.ok(response.ok, `The voice must be accepted: ${await response.text()}`);
}

/** Make the real local synthesis request, but release its result to the renderer only after the test presses Stop. */
async function holdNextSpeechResponse() {
  let unlock;
  const released = new Promise(resolve => { unlock = resolve; });
  const gate = { responseReady: false, finished: false, failure: null, release: () => unlock() };
  speechGates.push(gate);
  await page.route("**/api/speech/speak", async route => {
    try {
      const response = await route.fetch({ headers: { ...route.request().headers(), "x-spark-desktop-session": env.SPARK_HTTP_TOKEN } });
      assert.equal(response.status(), 200, "The held speech response must come from successful real local synthesis.");
      gate.responseReady = true;
      await released;
      await route.fulfill({ response });
    } catch (failure) { gate.failure = failure; }
    finally { gate.finished = true; }
  }, { times: 1 });
  return gate;
}

async function releaseSpeechResponse(gate) {
  gate.release();
  await eventually(() => gate.finished, "The held synthesis response must be released after Stop.");
  assert.equal(gate.failure, null, "The speech response gate must complete without a fixture error.");
}

const noIdleSpeech = async () => {
  assert.equal(await page.getByRole("button", { name: "Read aloud", exact: true }).count(), 0, "Idle messages never offer manual Read aloud.");
  assert.equal(await page.locator('.sp-speak[data-state="idle"]').count(), 0, "The unused speech action is absent, not disabled.");
};
const stopReading = () => page.getByRole("button", { name: "Stop reading", exact: true }).last();
const send = async question => {
  await page.getByLabel("Message", { exact: true }).fill(question);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
};
const finishedRun = () => page.getByRole("button", { name: "Send message", exact: true }).waitFor({ timeout: 30000 });
const finishedReading = () => page.waitForFunction(() => !document.querySelector('.sp-speak[data-state="playing"], .sp-speak[data-state="working"]'), null, { timeout: 60000 });
const mediaEvents = kind => page.evaluate(kind => window.__speechMedia.filter(event => event.kind === kind), kind);
const resetObservations = async () => { spoken.length = 0; await page.evaluate(() => { window.__speechMedia = []; }); };
const spokenText = () => spoken.map(request => request.text).join(" ").replace(/\s+/g, " ").trim();

try {
  await start();
  await useFakeVoice();

  const firstPrompt = "Check the message actions.\nCopy this prompt exactly: <hello> & čárky.";
  await send(firstPrompt);
  await finishedRun();
  await page.getByRole("button", { name: "Copy response", exact: true }).last().waitFor();
  await noIdleSpeech();
  assert.equal(spoken.length, 0, "An answer stays silent while automatic reading is off.");
  for (const [label, expected] of [["Copy prompt", firstPrompt], ["Copy response", ANSWER]]) {
    const button = page.getByRole("button", { name: label, exact: true }).last();
    assert.equal(await button.getAttribute("title"), null, "No tooltips: the owner asked for none app-wide; the accessible name is the label.");
    assert.equal(await button.locator('svg[aria-hidden="true"]').count(), 1, "Message Copy uses an icon with an accessible button name.");
    const icon = await button.locator("svg").innerHTML();
    await button.click();
    assert.equal(await page.evaluate(() => window.__copiedMessages.at(-1)), expected, "Copy preserves the exact prompt or Markdown response.");
    await button.getByText("Copied", { exact: true }).waitFor({ state: "attached" });
    assert.notEqual(await button.locator("svg").innerHTML(), icon, "Successful Copy changes its icon to a check.");
    const visibleCopyText = await button.evaluate(node => [...node.querySelectorAll("span")].some(span => {
      const rect = span.getBoundingClientRect();
      return rect.width > 2 && rect.height > 2 && /Copy|Copied/.test(span.textContent ?? "");
    }));
    assert.equal(visibleCopyText, false, "Copy status is available to screen readers without restoring a visible text label.");
  }
  await shot("message-actions.png");
  proof.messageActions = { copyPromptExact: true, copyResponseExact: true, iconsWithAccessibleNames: true,
    copiedCheck: true, noIdleReadAloud: true, clipboardBoundaryOnly: true };

  // Keep the automatic preference reachable through the real Settings UI; configuring the fake voice above is
  // merely a fixture setup and does not start playback or bypass the automatic-speech hook.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Voice", exact: true }).click();
  const automatic = settings.getByRole("checkbox", { name: "Read answers aloud automatically", exact: true });
  assert.equal(await automatic.isChecked(), false);
  await automatic.click();
  await eventually(async () => (await (await sessionFetch(env, `${url}/api/speech`)).json()).speakAnswers === true, "Settings must save automatic reading.");
  await eventually(() => automatic.isChecked(), "The saved automatic-reading preference is reflected in Settings.");
  await settings.getByRole("button", { name: "Close settings", exact: true }).click();
  proof.automaticSettingReachable = true;

  const automaticGate = await holdNextSpeechResponse();
  await send("Read the next answer automatically.");
  // The renderer cannot receive the audio yet, independent of screenshot or Playwright click timing.
  await stopReading().waitFor({ timeout: 15000 });
  await eventually(() => automaticGate.responseReady || automaticGate.failure, "Automatic synthesis must finish behind its response gate.");
  assert.equal(automaticGate.failure, null);
  const asked = spoken.slice();
  assert.equal(asked.length, 1, "One piece is asked for at a time, not the whole answer at once.");
  assert.ok(asked[0].text.length <= 160, `the first piece is ${asked[0].text.length} characters, so the first sound does not wait for the rest`);
  assert.doesNotMatch(asked[0].text, /[`#*]|rm -rf/, "Markdown is read as words, and a fenced command is not read at all.");
  await shot("working.png");

  assert.equal((await mediaEvents("play")).length, 0, "Stop is available before any automatic audio can start.");
  await stopReading().click();
  await finishedReading();
  await noIdleSpeech();
  const afterStop = spoken.length;
  await releaseSpeechResponse(automaticGate);
  await finishedRun();
  await page.waitForTimeout(500);
  assert.equal(spoken.length, afterStop, "Stopping before the first sound asks for nothing more.");
  assert.equal((await mediaEvents("play")).length, 0, "Cancelled automatic synthesis never starts late playback.");
  proof.stopBeforeFirstAudio = true;

  // A fresh automatically read answer runs through in order, omitting fenced code and raw URLs.
  await resetObservations();
  await send("Read this complete answer in order.");
  await finishedRun();
  await eventually(() => spoken.length > 0, "Automatic reading starts for the fresh answer.");
  await finishedReading();
  assert.ok(spoken.length >= 2, `a long answer is read in pieces, not in one request (${spoken.length})`);
  assert.doesNotMatch(spokenText(), /rm -rf|https:\/\//, "No fenced command and no URL is ever spoken.");
  assert.match(spokenText(), /A third sentence closes it off with a link and some emphasis\./, "The last sentence is read, in words.");

  await noIdleSpeech();
  proof.completedAnswerChunks = true;

  await useFakeVoice({ delay: 80 });
  await resetObservations();
  const first = "The opening sentence arrives before the model finishes.",
    second = "The next sentence is read exactly once.", tail = "The final clause has no terminal punctuation";
  const streaming = heldResponse(`${first} `);
  await send("Read as the words arrive.");
  await eventually(() => spoken.length > 0, "Speech synthesis must start while the same model response is held open.");
  assert.equal(streaming.finishedAt, null, "The provider has not finished its response when speech synthesis starts.");
  await eventually(async () => (await mediaEvents("playing")).length > 0, "Real audio must start while the model response is held open.");
  assert.equal(streaming.finishedAt, null, "Audio starts before this model response finishes, not after a completed round.");
  assert.equal(spokenText(), first);
  const firstPlayback = (await mediaEvents("playing"))[0];
  streaming.delta("The next sentence is ");
  await page.waitForTimeout(150);
  assert.equal(spokenText(), first, "An unfinished short sentence waits for its remaining words.");
  streaming.delta("read exactly once. ");
  await eventually(() => spokenText().includes(second), "A following complete sentence must join the active reading.");
  streaming.delta(tail);
  await page.waitForTimeout(150);
  assert.equal(spokenText(), `${first} ${second}`, "A short unfinished tail waits for response completion.");
  await shot("streaming.png");
  streaming.finish();
  await finishedRun();
  await eventually(() => spokenText().includes(tail), "Finishing the response must flush its unpunctuated tail.");
  await finishedReading();
  assert.equal(spokenText(), `${first} ${second} ${tail}`, "Every sentence and the final tail are spoken once, in order.");
  assert.ok(spoken[0].at < streaming.finishedAt && firstPlayback.at < streaming.finishedAt);
  proof.streaming = { firstRequestAt: spoken[0].at, firstPlayingAt: firstPlayback.at, modelFinishedAt: streaming.finishedAt,
    requestedPieces: spoken.map(item => item.text) };

  // Delayed saved settings start automatic reading exactly once, including the already received sentence.
  // Gate only the real settings response; do not invoke playback through an internal hook or a removed action.
  await useFakeVoice({ delay: 80, duration: 1200 });
  await resetObservations();
  await page.evaluate(() => {
    const fetch = window.fetch;
    let release;
    const released = new Promise(resolve => { release = resolve; });
    window.__speechSettingsGate = { ready: false, delivered: false, release, restore: () => { window.fetch = fetch; } };
    window.fetch = async (input, options) => {
      const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
      if (url.pathname !== "/api/speech" || (options?.method ?? "GET") !== "GET") return fetch(input, options);
      window.fetch = fetch;
      const response = await fetch(input, options), body = await response.text();
      if (!response.ok || JSON.parse(body).speakAnswers !== true) throw new Error("The held settings fixture must enable automatic speech.");
      window.__speechSettingsGate.ready = true;
      await released;
      window.__speechSettingsGate.delivered = true;
      return new Response(body, { status: response.status, headers: response.headers });
    };
  });
  try {
    const delayedText = "This sentence arrives while the automatic speech settings are loading.",
      laterText = "The next sentence follows it once.";
    const delayedAutomatic = heldResponse(`${delayedText} `);
    await send("Read automatically once the saved settings arrive.");
    await eventually(() => page.evaluate(() => window.__speechSettingsGate.ready), "The automatic speech settings result must wait behind its gate.");
    await page.getByText(delayedText, { exact: true }).waitFor();
    assert.equal(spoken.length, 0, "Automatic speech cannot start before its settings arrive.");
    await noIdleSpeech();
    await page.evaluate(() => window.__speechSettingsGate.release());
    await eventually(() => page.evaluate(() => window.__speechSettingsGate.delivered), "The held automatic settings result must be delivered.");
    await eventually(async () => (await mediaEvents("playing")).length === 1, "Saved settings start automatic playback of the buffered sentence.");
    assert.equal(delayedAutomatic.finishedAt, null, "Automatic reading starts before the held model response completes.");
    await shot("delayed-automatic-settings.png");
    delayedAutomatic.delta(`${laterText} `);
    delayedAutomatic.finish();
    await finishedRun();
    await eventually(() => spokenText().includes(laterText), "Later text joins automatic reading after delayed settings arrive.");
    await finishedReading();
    assert.equal(spokenText(), `${delayedText} ${laterText}`, "Delayed settings and response completion never duplicate buffered text.");
    assert.equal((await mediaEvents("play")).length, 2, "Each of the two sentences plays once.");
    assert.equal((await mediaEvents("pause")).some(event => event.beforeEnd), false, "The automatic clips end naturally without being restarted.");
    assert.equal((await mediaEvents("ended")).length, 2);
    await noIdleSpeech();
    proof.delayedAutomaticSettings = true;
  } finally {
    await page.evaluate(() => { window.__speechSettingsGate.release(); window.__speechSettingsGate.restore(); delete window.__speechSettingsGate; });
  }

  // Stop is sticky for this response even when additional model deltas and the completion event arrive later.
  await useFakeVoice({ delay: 80 });
  await resetObservations();
  const cancellationGate = await holdNextSpeechResponse();
  const cancelled = heldResponse("This reading can be stopped before the voice is ready. ");
  await send("Stop this reading while the model keeps going.");
  await eventually(() => spoken.length === 1, "The first held sentence must start synthesis.");
  await stopReading().waitFor({ timeout: 15000 });
  await eventually(() => cancellationGate.responseReady || cancellationGate.failure, "The real streaming synthesis must finish behind its response gate.");
  assert.equal(cancellationGate.failure, null);
  assert.equal((await mediaEvents("play")).length, 0, "The gated audio has not reached the renderer when Stop is pressed.");
  await stopReading().click();
  await finishedReading();
  await noIdleSpeech();
  await releaseSpeechResponse(cancellationGate);
  cancelled.delta("Later model deltas must stay silent. This final tail stays silent too");
  cancelled.finish();
  await finishedRun();
  await page.waitForTimeout(500);
  assert.equal(spoken.length, 1, "Stop reading prevents both later deltas and the completed answer from restarting speech.");
  assert.equal((await mediaEvents("play")).length, 0, "A cancelled synthesis cannot start late audio.");
  proof.stopWhileStreaming = true;

  // Same-turn model rounds stay buffered behind the current audio. A queued user message intentionally advances to a
  // fresh UI turn, stopping the old clip before speaking the new reply. Stop suppresses later deltas in either case.
  writeFileSync(join(temp.path, "speech-fixture.txt"), "A local read-only fixture for speech queue cancellation.\n");
  for (const queuedUserTurn of [false, true]) {
    await useFakeVoice({ delay: 80, duration: 8000 });
    await resetObservations();
    const introduction = queuedUserTurn ? "I will check the file before taking the queued message." : "I will read the local speech fixture first.";
    const preamble = heldResponse(`${introduction} `), buffered = heldResponse();
    await send(queuedUserTurn ? "Read the fixture while I queue a follow-up." : "Read the fixture and explain it aloud.");
    await eventually(async () => (await mediaEvents("playing")).length > 0, "The first response must be playing before the next response is buffered.");
    const firstAudioId = (await mediaEvents("playing"))[0].id;
    const queuedText = "Include this queued message in the next response.";
    if (queuedUserTurn) {
      const composer = page.getByRole("textbox", { name: "Message", exact: true });
      await composer.fill(queuedText); await composer.press("Enter");
      await page.getByRole("list", { name: "Queued messages", exact: true }).getByText(queuedText, { exact: true }).waitFor();
    }
    preamble.finishWithTool("read_file", { path: "speech-fixture.txt" });
    await eventually(() => buffered.startedAt !== null, "The tool call must open the next model response while the first audio still plays.");
    const bufferedText = queuedUserTurn ? "The queued follow-up response is buffered behind the earlier speech." : "The next response is buffered behind the tool preamble.";
    buffered.delta(`${bufferedText} `);
    await page.getByText(bufferedText, { exact: true }).waitFor();
    let activeAudioId = firstAudioId, expectedSpeech = introduction, expectedPlays = 1;
    if (queuedUserTurn) {
      await page.locator(".sp-prompt .sp-said", { hasText: queuedText }).waitFor();
      await eventually(async () => (await mediaEvents("playing")).some(event => event.id !== firstAudioId), "The queued turn must begin its own speech before the model finishes that response.");
      const nextAudio = (await mediaEvents("playing")).find(event => event.id !== firstAudioId);
      const priorPause = (await mediaEvents("pause")).find(event => event.id === firstAudioId && event.beforeEnd);
      assert.ok(priorPause && priorPause.at <= nextAudio.at, "Advancing to the queued turn stops the old clip before the new clip plays.");
      assert.equal(buffered.finishedAt, null, "The queued turn reads while its model response is still open.");
      activeAudioId = nextAudio.id; expectedSpeech = `${introduction} ${bufferedText}`; expectedPlays = 2;
    } else {
      assert.equal((await mediaEvents("ended")).some(event => event.id === firstAudioId), false, "The first clip must still be playing when Stop is pressed.");
      assert.equal(spokenText(), introduction, "The next response must remain buffered while the first response is speaking.");
    }
    await stopReading().click();
    await eventually(async () => (await mediaEvents("pause")).some(event => event.id === activeAudioId && event.beforeEnd), "Stop must pause the active clip before it ends.");
    buffered.delta("Text arriving after Stop must stay silent as well. ");
    buffered.finish();
    await finishedRun();
    await page.waitForTimeout(700);
    assert.equal(spokenText(), expectedSpeech, "Stop must suppress buffered successors and all later deltas.");
    assert.equal((await mediaEvents("play")).length, expectedPlays, "No buffered or later response starts playback after Stop.");
    await finishedReading();
    proof[queuedUserTurn ? "stopAcrossQueuedUserTurn" : "stopAcrossBufferedResponses"] = true;
  }

  // Navigating away stops actual playback, and the hidden response's later deltas cannot revive it.
  await useFakeVoice({ delay: 80, duration: 3500 });
  await resetObservations();
  const navigated = heldResponse("This audio is still playing when the chat is left. ");
  await send("Navigate away while this answer is spoken.");
  await eventually(async () => (await mediaEvents("playing")).length > 0, "Navigation fixture must be actively playing.");
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await eventually(async () => (await mediaEvents("pause")).some(event => event.beforeEnd), "Leaving the chat must pause its playing audio.");
  const navigationRequests = spoken.length, navigationPlays = (await mediaEvents("play")).length;
  navigated.delta("Words arriving after navigation must stay silent. ");
  navigated.finish();
  await page.waitForTimeout(700);
  assert.equal(spoken.length, navigationRequests, "A hidden response does not request additional speech.");
  assert.equal((await mediaEvents("play")).length, navigationPlays, "A hidden response cannot start late playback.");
  proof.navigationStopsPlayback = true;

  // Starting a new run in the same chat also stops an older completed answer that is still playing.
  await resetObservations();
  await send("A completed answer may still have speech in flight.");
  await finishedRun();
  await eventually(async () => (await mediaEvents("playing")).length > 0, "The previous completed answer must still be speaking.");
  const replacement = heldResponse();
  await send("Start the next run while the previous answer is spoken.");
  await eventually(() => replacement.startedAt !== null, "The replacement run must reach its model request.");
  await eventually(async () => (await mediaEvents("pause")).some(event => event.beforeEnd), "A new run must pause the previous answer.");
  const replacementRequests = spoken.length, replacementPlays = (await mediaEvents("play")).length;
  await page.waitForTimeout(500);
  assert.equal(spoken.length, replacementRequests, "The previous answer stops requesting pieces when the new run starts.");
  assert.equal((await mediaEvents("play")).length, replacementPlays, "Prefetched audio from the previous run never starts late.");
  replacement.delta("The new run can start its own reading. ");
  await eventually(() => spoken.some(item => item.text.includes("The new run can start its own reading")), "The replacement run can read its own stream.");
  await stopReading().click();
  replacement.finish();
  await finishedRun();
  proof.newRunStopsPlayback = true;

  // Automatic playback failures are visible on the answer and do not retry on every following delta.
  await useFakeVoice({ delay: 0, fail: true });
  await resetObservations();
  const failed = heldResponse("This local voice is intentionally configured to fail. ");
  await send("Show a voice failure while the answer streams.");
  const error = page.locator(".sp-speak-error").last();
  await error.waitFor({ state: "visible", timeout: 15000 });
  assert.ok((await error.textContent()).trim(), "An automatic synthesis failure must have visible error text.");
  assert.equal(failed.finishedAt, null, "The error is visible while its model response is still streaming.");
  failed.delta("More model text must not restart a failed voice. ");
  failed.finish();
  await finishedRun();
  await page.waitForTimeout(500);
  assert.equal(spoken.length, 1, "A failed response is not retried automatically by subsequent deltas or completion.");
  await error.waitFor({ state: "visible" });
  await shot("voice-error.png");
  proof.automaticFailureVisible = true;

  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ ...proof, errors }, null, 2));
  await noIdleSpeech();
  console.log("UI: automatic speech and message icons passed: exact prompt/response Copy payloads, no idle Read aloud, Settings preference, real playback before model completion, ordered pieces and final tail, delayed automatic settings, Stop before first audio and across buffered responses/queued turns, navigation, new run, and visible failure.");
} catch (error) {
  if (app) await shot("failure.png").catch(() => {});
  throw error;
} finally {
  for (const gate of speechGates) gate.release();
  for (const stream of heldStreams) stream.finish();
  await stop();
  await provider.close();
  temp.cleanup();
}
