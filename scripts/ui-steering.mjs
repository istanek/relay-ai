import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

/**
 * Typing while the agent works: the composer stays open, Enter queues the
 * message, the queued chip shows until the agent takes it at its next step, the
 * message appears as a new prompt, and the answer addresses it.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-steering.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, release, releaseAnswer, releaseShort;
const gate = new Promise(resolve => { release = resolve; });
// 2026-11-13: the two requests that carry a taken message are held as well, so the chip is looked at while the run
// still works. It was looked at after the answer, where the end of the run clears the list too (the claim in
// app/page.tsx), and the check passed about every other time on an application that did not take the chip away at
// delivery: in a new chat the stream's handler addressed the list of the chat that was open when the message was
// sent, which had no id yet (since be2471a). With the request held, nothing but the delivery can take the chip away
// except the list's own poll every 1.5 seconds.
const answerGate = new Promise(resolve => { releaseAnswer = resolve; }), shortGate = new Promise(resolve => { releaseShort = resolve; });
const errors = [], requests = [], output = join(root, "tests/.tmp/ui-steering");
const STEER = "Also add a one-line summary at the end.";
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Steering fixture" }, finish_reason: "stop" }] }));
  requests.push(body);
  const lastUser = body.messages.filter(message => message.role === "user").at(-1)?.content;
  if (lastUser === "Explain it in detail.") {
    // Phase 2: an answer that would not end on its own; only "Send now" ends this step.
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = text => response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}

`);
    chunk("A long explanation begins");
    const timer = setInterval(() => chunk(" and continues"), 150);
    response.on("close", () => clearInterval(timer));
    return;
  }
  if (lastUser === "Keep it short.") { await shortGate; return reply(response, { content: "Short version: done." }); }
  if (requests.length === 1) { await gate; return reply(response, { content: "Looking at the workspace first.", calls: [{ name: "list_files", args: {} }] }); }
  const last = body.messages.filter(message => message.role !== "system").at(-1);
  assert.equal(last.role, "user"); assert.equal(last.content, STEER, "the queued message is the newest input of the next request");
  await answerGate;
  return reply(response, { content: "Workspace checked. Summary: nothing to change." });
}, { metadata: true });
try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"), SPARK_DEFAULT_TEAM: "presets",
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18092", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.waitFor();
  mkdirSync(output, { recursive: true });
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(350);
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };
  await box.fill("Check the workspace.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("button", { name: "Stop agent", exact: true }).waitFor();
  // The run holds its first model request: the composer must be open, and Enter must queue.
  assert.equal(await box.isDisabled(), false, "the composer stays open while the agent works");
  await page.getByRole("button", { name: "Queue message", exact: true }).waitFor();
  await box.fill(STEER);
  await box.press("Enter");
  const queued = page.getByRole("list", { name: "Queued messages", exact: true });
  await queued.getByText(STEER, { exact: true }).waitFor();
  assert.equal(await box.inputValue(), "", "the composer clears after queueing");
  await capture("queued.png");
  release();
  // The agent took the message at its next step: it is a prompt of the chat, and the request that carries it is held.
  await page.locator(".sp-prompt .sp-said", { hasText: STEER }).waitFor();
  assert.equal(await queued.count(), 0, "the chip leaves once the agent took the message");
  assert.equal(await page.getByRole("button", { name: "Stop agent", exact: true }).count(), 1, "and the run still works at that moment");
  releaseAnswer();
  await page.getByText("Workspace checked. Summary: nothing to change.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  await capture("delivered.png");
  assert.equal(requests.length, 2);
  // Phase 2: "Send now" interrupts an answer that would otherwise never end, and the task continues with the message.
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await box.fill("Explain it in detail.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText(/A long explanation begins/).waitFor();
  await box.fill("Keep it short.");
  await box.press("Enter");
  await queued.getByText("Keep it short.", { exact: true }).waitFor();
  await capture("send-now.png");
  await page.getByRole("button", { name: "Send now", exact: true }).click();
  await page.locator(".sp-prompt .sp-said", { hasText: "Keep it short." }).waitFor({ timeout: 15000 });
  assert.equal(await queued.count(), 0, "the chip leaves once the interrupted agent took the message");
  releaseShort();
  await page.getByText("Short version: done.", { exact: true }).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  assert.equal(await queued.count(), 0);
  await capture("sent-now.png");
  assert.equal(requests.length, 4); assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ composerOpenWhileRunning: true, queuedChip: true, deliveredAtNextStep: true, sendNowInterruptsStep: true, requests: requests.length, errors }, null, 2));
  console.log("Steering UI passed: open composer while running, queued chip, delivery at the next step, Send now interrupts a step and the task continues.");
} finally {
  release?.(); releaseAnswer?.(); releaseShort?.();
  await app?.close().catch(() => {});
  await provider.close(); temp.cleanup();
}
