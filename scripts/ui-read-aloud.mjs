import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, tempWorkspace } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

/**
 * Read-aloud in the real window: completed answers and speech while the same model response is still arriving.
 *
 * Both halves were complaints. The whole answer was synthesised before anything played, so a paid service left the
 * window silent for seconds; and during those seconds the button still said "Read aloud", so there was nothing to
 * press to call it off - clicking it only started a second reading. The voice here is tests/fixtures/fake-voice.mjs
 * with --delay, which is slow on purpose: that is the second this check needs to stand still in.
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
    args: [join(root, "scripts/ui-shell.cjs")], env: electronEnv });
  page = await appWindow(app); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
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

const readAloud = () => page.getByRole("button", { name: "Read aloud", exact: true }).last();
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
const ask = async question => {
  await send(question);
  await finishedRun();
  await readAloud().waitFor({ timeout: 30000 });
};

try {
  await start();
  await useFakeVoice();

  await ask("Read something back to me.");

  const manualGate = await holdNextSpeechResponse();
  await readAloud().click();
  // The renderer cannot receive the audio yet, independent of screenshot or Playwright click timing.
  await stopReading().waitFor({ timeout: 15000 });
  await eventually(() => manualGate.responseReady || manualGate.failure, "The real manual synthesis must finish behind its response gate.");
  assert.equal(manualGate.failure, null);
  const asked = spoken.slice();
  assert.equal(asked.length, 1, "One piece is asked for at a time, not the whole answer at once.");
  assert.ok(asked[0].text.length <= 160, `the first piece is ${asked[0].text.length} characters, so the first sound does not wait for the rest`);
  assert.doesNotMatch(asked[0].text, /[`#*]|rm -rf/, "Markdown is read as words, and a fenced command is not read at all.");
  await shot("working.png");

  assert.equal((await mediaEvents("play")).length, 0, "Stop is available before any manual audio can start.");
  await stopReading().click();
  await readAloud().waitFor();
  const afterStop = spoken.length;
  await releaseSpeechResponse(manualGate);
  await page.waitForTimeout(500);
  assert.equal(spoken.length, afterStop, "Stopping before the first sound asks for nothing more.");
  assert.equal((await mediaEvents("play")).length, 0, "Cancelled manual synthesis never starts late playback.");

  // Read it through: the pieces follow one another, and every word is asked for once.
  spoken.length = 0;
  await readAloud().click();
  await finishedReading();
  assert.ok(spoken.length >= 2, `a long answer is read in pieces, not in one request (${spoken.length})`);
  assert.doesNotMatch(spokenText(), /rm -rf|https:\/\//, "No fenced command and no URL is ever spoken.");
  assert.match(spokenText(), /A third sentence closes it off with a link and some emphasis\./, "The last sentence is read, in words.");

  // This preference changes through Settings' API without reloading the page.
  const answers = await sessionFetch(env, `${url}/api/speech`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "speak-answers", speakAnswers: true }) });
  assert.ok(answers.ok);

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

  // A manual reading owns playback even if this run's automatic-speech preference arrives afterward.
  // Read the real settings first, then gate its renderer result; aborting the hook's fetch remains observable
  // without making the fixture depend on whether Chromium accepts fulfilment of an aborted routed request.
  await useFakeVoice({ delay: 80, duration: 2500 });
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
    const manualText = "I chose to read this sentence manually while settings were loading.";
    const manualBeforeAuto = heldResponse(`${manualText} `);
    await send("Keep my manual reading when automatic settings arrive.");
    await eventually(() => page.evaluate(() => window.__speechSettingsGate.ready), "The automatic speech settings result must wait behind its gate.");
    await page.getByText(manualText, { exact: true }).waitFor();
    assert.equal(spoken.length, 0, "Automatic speech cannot start before its settings arrive.");
    await readAloud().click();
    await eventually(async () => (await mediaEvents("playing")).length === 1, "Manual audio must be playing before the delayed settings result is released.");
    assert.equal(manualBeforeAuto.finishedAt, null, "The manual reading starts while the model response is still open.");
    await page.evaluate(() => window.__speechSettingsGate.release());
    await eventually(() => page.evaluate(() => window.__speechSettingsGate.delivered), "The held automatic settings result must be delivered.");
    await shot("manual-before-auto.png");
    manualBeforeAuto.delta("This later sentence must not restart automatic speech. ");
    manualBeforeAuto.finish();
    await finishedRun();
    await finishedReading();
    assert.equal(spokenText(), manualText, "Late settings, later deltas and completion must not repeat or extend the user's manual reading.");
    assert.equal((await mediaEvents("play")).length, 1, "Late automatic settings must not replace manual playback.");
    assert.equal((await mediaEvents("pause")).some(event => event.beforeEnd), false, "The manual clip ends naturally without an automatic interruption.");
    assert.equal((await mediaEvents("ended")).length, 1);
    proof.manualReadingPreemptsPendingAutoplay = true;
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
  await readAloud().waitFor();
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
  console.log("UI: read aloud passed: real playback before model completion, ordered pieces and final tail, manual reading before delayed automatic settings, Stop across buffered responses and queued turns, navigation, new run, and visible failure.");
} finally {
  for (const gate of speechGates) gate.release();
  for (const stream of heldStreams) stream.finish();
  await stop();
  await provider.close();
  temp.cleanup();
}
