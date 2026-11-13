import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

/**
 * How the chat follows the newest line (app/useStickToBottom.ts), on the long seeded conversation of
 * scripts/ui-scroll-perf.mjs: it opens at the newest line; idle polls and typing never move a reader who scrolled
 * up; the reader's place survives Settings; "Run details" expanded at the bottom opens in place; sending jumps to
 * the newest line and follows the streamed answer; scrolling up during the stream lets go at once, moving focus to
 * an earlier turn (Tab) keeps that turn in view, and returning to the bottom follows again.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node --experimental-strip-types --no-warnings --import ./tests/register.mjs scripts/ui-stick-to-bottom.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const STREAM_PROMPT = "Walk me through the whole plan in detail.";
const STREAM_TEXT = Array.from({ length: 60 }, (_, index) => index % 12 === 0 ? `\n## Part ${index / 12 + 1}\n\n` : `- Step ${index}: the reader follows this line while it is written, and scrolling up lets go of it.\n`).join("") + "\nThat is the whole plan.";
let app;
const errors = [], output = join(root, "tests/.tmp/ui-stick-to-bottom");
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Stick fixture" }, finish_reason: "stop" }] }));
  const asked = body.messages.filter(message => message.role === "user").at(-1)?.content;
  if (typeof asked === "string" && asked.includes(STREAM_PROMPT)) {
    // About 12 characters every 30 ms: a 5-6 second answer, long enough to scroll during it.
    response.writeHead(200, { "content-type": "text/event-stream" });
    let offset = 0;
    const timer = setInterval(() => {
      if (offset >= STREAM_TEXT.length) {
        clearInterval(timer);
        response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 600 } })}\n\ndata: [DONE]\n\n`);
        return;
      }
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: STREAM_TEXT.slice(offset, offset + 12) } }] })}\n\n`);
      offset += 12;
    }, 30);
    response.on("close", () => clearInterval(timer));
    return;
  }
  return reply(response, { content: "Done." });
}, { metadata: true });
try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18096", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model", LLM_CONTEXT_TOKENS: "131072", LLM_MAX_TOKENS: "4096" });
  delete env.ELECTRON_RUN_AS_NODE;
  // The same 38-turn conversation the performance harness uses, written through the app's database functions.
  const seeded = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, join(root, "scripts/ui-scroll-perf.mjs"), "--seed"], { cwd: root, env, encoding: "utf8", timeout: 120000 });
  const seedLine = seeded.stdout?.split(/\r?\n/).find(line => line.startsWith("SEED "));
  assert.ok(seedLine, `seeding failed: ${seeded.stderr || seeded.error}`);
  const seed = JSON.parse(seedLine.slice(5));
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.waitFor();
  // A hidden window produces frames only on demand; a never-acknowledged screencast keeps them flowing so wheel input lands promptly.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 1, maxWidth: 32, maxHeight: 32, everyNthFrame: 100000 });
  mkdirSync(output, { recursive: true });

  const where = () => page.evaluate(() => { const node = document.querySelector(".sp-stream"); return { top: node.scrollTop, distance: node.scrollHeight - node.clientHeight - node.scrollTop, height: node.clientHeight }; });
  const wheel = async (pixels) => {
    const box = await page.locator(".sp-stream").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const notch = pixels > 0 ? 100 : -100;
    for (let moved = 0; Math.abs(moved) < Math.abs(pixels); moved += notch) { await page.mouse.wheel(0, notch); await sleep(16); }
    await sleep(400);
  };
  const proof = {};

  // Opening a long chat lands on its newest line.
  await page.locator(`[data-conversation-id="${seed.conversationId}"] .sp-rail-item`).click();
  await page.waitForFunction(count => document.querySelectorAll(".sp-stream .sp-turn").length >= count, seed.turns, { timeout: 60000 });
  await sleep(1200);
  proof.opened = await where();
  assert.ok(proof.opened.distance <= 2, `opens at the newest line (${proof.opened.distance} px above it)`);

  // A reader who scrolled up is not moved by the 2 s conversation poll or by typing.
  await wheel(-3000);
  const up = await where();
  assert.ok(up.distance > 2500, `the wheel scrolled up (${up.distance} px above the bottom)`);
  await sleep(4500);
  proof.idle = await where();
  assert.ok(Math.abs(proof.idle.top - up.top) <= 2, `idle polls keep the reader's place (${up.top} -> ${proof.idle.top})`);
  await box.click(); await page.keyboard.type("draft while reading", { delay: 30 });
  proof.typing = await where();
  assert.ok(Math.abs(proof.typing.top - up.top) <= 2, `typing keeps the reader's place (${up.top} -> ${proof.typing.top})`);
  await box.fill("");

  // Settings hides the chat; coming back restores the place.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("region", { name: "Settings", exact: true }).waitFor();
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await sleep(500);
  proof.afterSettings = await where();
  assert.ok(Math.abs(proof.afterSettings.top - up.top) <= 2, `the place survives Settings (${up.top} -> ${proof.afterSettings.top})`);

  // Back at the bottom, then "Run details" of the last turn opens in place.
  await wheel(6000);
  const bottom = await where();
  assert.ok(bottom.distance <= 32, `the wheel reached the bottom (${bottom.distance} px)`);
  const summary = page.locator(".sp-stream .sp-turn").last().locator("details.sp-receipt > summary");
  await summary.click();
  await sleep(600);
  proof.details = await page.evaluate(() => {
    const stream = document.querySelector(".sp-stream").getBoundingClientRect(), summary = [...document.querySelectorAll(".sp-stream .sp-turn")].at(-1).querySelector("details.sp-receipt > summary").getBoundingClientRect();
    return { open: [...document.querySelectorAll(".sp-stream .sp-turn")].at(-1).querySelector("details.sp-receipt").open, summaryTop: summary.top, summaryBottom: summary.bottom, streamTop: stream.top, streamBottom: stream.bottom };
  });
  assert.ok(proof.details.open, "Run details opened");
  assert.ok(proof.details.summaryTop >= proof.details.streamTop && proof.details.summaryBottom <= proof.details.streamBottom, `the expanded summary stays in view: ${JSON.stringify(proof.details)}`);
  await summary.click();
  await wheel(6000);

  // Pinned at the bottom, Settings round trip keeps the newest line.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("region", { name: "Settings", exact: true }).waitFor();
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await sleep(500);
  proof.pinnedSettings = await where();
  assert.ok(proof.pinnedSettings.distance <= 2, `a pinned reader is still at the newest line after Settings (${proof.pinnedSettings.distance} px)`);

  // Sending from far up jumps to the newest line and follows the streamed answer.
  await wheel(-4000);
  await box.fill(STREAM_PROMPT);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const keep = page.getByRole("button", { name: /^Continue with / });
  if (await keep.isVisible({ timeout: 1500 }).catch(() => false)) await keep.click();
  await page.getByText("Step 3:", { exact: false }).waitFor();
  // 2026-11-13: the distance is read where a frame is painted. The chat follows in a ResizeObserver, after layout and
  // before paint (app/useStickToBottom.ts), so a reading taken between two frames, as the 12 below are, also counts
  // text that arrived since the last frame and that no reader has been shown yet. The 40 px allowed for that covered
  // a line but not a "## Part" heading, and one run in seven read in such a moment (56 px, the next reading 0).
  // Observers are called in the order they were made, so one made now runs after the application's in the same
  // frame and reads what that frame shows: the newest line, to 2 px, in every frame. The readings between frames
  // stay in the proof.
  await page.evaluate(() => {
    const node = document.querySelector(".sp-stream"), painted = window.paintedDistances = [];
    window.paintedObserver = new ResizeObserver(() => painted.push(node.scrollHeight - node.clientHeight - node.scrollTop));
    window.paintedObserver.observe(document.querySelector(".sp-stream-content"));
  });
  const following = [];
  for (let sample = 0; sample < 12; sample++) { following.push((await where()).distance); await sleep(100); }
  const painted = await page.evaluate(() => { window.paintedObserver.disconnect(); return window.paintedDistances; });
  proof.following = following; proof.paintedFollowing = painted;
  assert.ok(painted.length >= 3, `the answer grew while it was watched: ${painted.length} frames`);
  assert.ok(painted.every(distance => distance <= 2), `follows the answer while it streams: ${painted.join(", ")}`);

  // Scrolling up during the stream lets go at once and nothing pulls the reader back.
  await wheel(-1500);
  const released = await where(), samples = [];
  for (let sample = 0; sample < 15; sample++) { samples.push((await where()).top); await sleep(100); }
  proof.released = { start: released.top, samples };
  assert.ok(samples.every(top => Math.abs(top - released.top) <= 2), `no snap-back while the answer streams: ${released.top} -> ${samples.join(", ")}`);

  // Focus moving to an earlier turn (Tab, a screen reader) scrolls there, and the stream does not pull it away.
  await wheel(8000);
  assert.ok((await where()).distance <= 40, "back at the bottom before the focus check");
  await page.evaluate(() => { const turns = document.querySelectorAll(".sp-stream .sp-turn"); turns[turns.length - 6].querySelector("button").focus(); });
  await sleep(1200);
  proof.focus = await page.evaluate(() => {
    const stream = document.querySelector(".sp-stream").getBoundingClientRect(), focused = document.activeElement.getBoundingClientRect();
    return { inView: focused.bottom > stream.top && focused.top < stream.bottom, distance: document.querySelector(".sp-stream").scrollHeight - document.querySelector(".sp-stream").clientHeight - document.querySelector(".sp-stream").scrollTop };
  });
  assert.ok(proof.focus.inView && proof.focus.distance > 500, `the focused earlier turn stays in view while the answer streams: ${JSON.stringify(proof.focus)}`);

  // Back at the bottom it follows again, to the end of the answer.
  await wheel((await where()).distance + 1500);
  await page.getByText("That is the whole plan.", { exact: false }).waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  await sleep(1800);
  proof.end = await where();
  assert.ok(proof.end.distance <= 2, `following resumed to the end of the answer and its receipt (${proof.end.distance} px)`);
  const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
  writeFileSync(join(output, "end.png"), Buffer.from(data, "base64"));
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
  console.log("Stick-to-bottom UI passed: opens at the newest line, idle polls and typing keep the reader's place, Settings keeps it, Run details opens in place, sending jumps and follows, scrolling up and focus moving up release, returning follows to the end.");
} finally {
  await app?.close().catch(() => {});
  await provider.close?.();
  temp.cleanup();
}
