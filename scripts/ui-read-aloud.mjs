import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, tempWorkspace } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

/**
 * Reading an answer out loud, in the real window: what the user can do while the voice is still being made, and what
 * the voice is asked to say.
 *
 * Both halves were complaints. The whole answer was synthesised before anything played, so a paid service left the
 * window silent for seconds; and during those seconds the button still said "Read aloud", so there was nothing to
 * press to call it off - clicking it only started a second reading. The voice here is tests/fixtures/fake-voice.mjs
 * with --delay, which is slow on purpose: that is the second this check needs to stand still in.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-read-aloud.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const errors = [];
let app, server, page, url;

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
    args: [join(root, "scripts/ui-shell.cjs")], env: electronEnv });
  page = await appWindow(app); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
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
async function useFakeVoice() {
  const response = await sessionFetch(env, `${url}/api/speech`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "voice", voice: {
      provider: "command", command: process.execPath, stdin: false,
      args: [join(root, "tests/fixtures/fake-voice.mjs"), "--in", "{text_path}", "--out", "{output_path}", "--delay", String(SLOW_MS)],
    } }),
  });
  assert.ok(response.ok, `The voice must be accepted: ${await response.text()}`);
}

const readAloud = () => page.getByRole("button", { name: "Read aloud", exact: true }).last();
const stopReading = () => page.getByRole("button", { name: "Stop reading", exact: true }).last();
const ask = async question => {
  await page.getByLabel("Message", { exact: true }).fill(question);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await readAloud().waitFor({ timeout: 30000 });
};

try {
  await start();
  await useFakeVoice();

  // What the voice is asked to say, as the window asks for it.
  const spoken = [];
  page.on("request", request => {
    if (request.url().endsWith("/api/speech/speak") && request.method() === "POST") spoken.push(request.postDataJSON()?.text ?? "");
  });

  await ask("Read something back to me.");

  await readAloud().click();
  // The point of the whole change: the reading can be called off while it is still being made. The voice takes
  // SLOW_MS, so a Stop that only appeared with the first sound would not be here yet.
  await stopReading().waitFor({ timeout: SLOW_MS - 400 });
  // Read before the screenshot: capturing the window takes about as long as the voice does.
  const asked = spoken.slice();
  assert.equal(asked.length, 1, "One piece is asked for at a time, not the whole answer at once.");
  assert.ok(asked[0].length <= 160, `the first piece is ${asked[0].length} characters, so the first sound does not wait for the rest`);
  assert.doesNotMatch(asked[0], /[`#*]|rm -rf/, "Markdown is read as words, and a fenced command is not read at all.");
  await shot("working.png");

  await stopReading().click();
  await readAloud().waitFor();
  const afterStop = spoken.length;
  await page.waitForTimeout(SLOW_MS + 600);
  assert.equal(spoken.length, afterStop, "Stopping before the first sound asks for nothing more.");

  // Read it through: the pieces follow one another, and every word is asked for once.
  spoken.length = 0;
  await readAloud().click();
  await page.waitForFunction(() => !document.querySelector('.sp-speak[data-state="playing"], .sp-speak[data-state="working"]'), null, { timeout: 60000 });
  assert.ok(spoken.length >= 2, `a long answer is read in pieces, not in one request (${spoken.length})`);
  assert.doesNotMatch(spoken.join(" "), /rm -rf|https:\/\//, "No fenced command and no URL is ever spoken.");
  assert.match(spoken.join(" "), /A third sentence closes it off with a link and some emphasis\./, "The last sentence is read, in words.");

  // Reading a finished answer by itself, which is the setting the composer never sees change.
  spoken.length = 0;
  const answers = await sessionFetch(env, `${url}/api/speech`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "speak-answers", speakAnswers: true }) });
  assert.ok(answers.ok);
  await ask("And this one reads itself.");
  await stopReading().waitFor({ timeout: 15000 });
  assert.ok(spoken.length >= 1, "A finished run starts reading without being asked twice.");
  await stopReading().click();
  await readAloud().waitFor();

  assert.deepEqual(errors, []);
  console.log("UI: read aloud passed");
} finally {
  await stop();
  provider.close();
  temp.cleanup();
}
