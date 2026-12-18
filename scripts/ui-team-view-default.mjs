import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";


/**
 * The task panel as a user gets it (owner's decision, 2026-12-18): a prompt does not open the Team view. The header's
 * Team button opens it; left open it stays open on Team for the next task, closed it stays closed; the choice at the
 * foot of the Team view, "Open this view when a task starts", brings the earlier behaviour back and is stored.
 * The other desktop checks that look at the panel set that choice for their own profile (SPARK_TEAM_VIEW_ON_TASK).
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-team-view-default.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app;
const errors = [], requests = [], output = join(root, "tests/.tmp/ui-team-view-default");
// Each answer takes a moment, so the panel can be looked at while the task works.
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Team view fixture" }, finish_reason: "stop" }] }));
  requests.push(body);
  const number = requests.length;
  setTimeout(() => reply(response, { content: `Fixture answer ${number}.` }), 1500);
}, { metadata: true });

try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18089", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  const get = async path => page.evaluate(async path => (await fetch(path)).json(), path);
  mkdirSync(output, { recursive: true });
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(350);
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };
  const panel = page.locator(".sp-task-panel"), teamButton = page.getByRole("button", { name: "Team", exact: true });
  const teamTab = page.getByRole("tab", { name: "Team", exact: true });
  const choice = page.getByRole("checkbox", { name: "Open this view when a task starts", exact: true });
  let sent = 0;
  /** Sends a request and looks at the panel while the task works and after its answer. */
  const task = async (open, why) => {
    sent++;
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(`Request ${sent}: answer in one sentence.`);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await page.getByRole("button", { name: /^Continue with /, exact: false }).click({ timeout: 1500 }).catch(() => {});
    await teamButton.waitFor();
    await page.waitForTimeout(700);
    assert.equal(await panel.count(), open ? 1 : 0, `${why} (while the task works)`);
    await page.getByText(`Fixture answer ${sent}.`, { exact: true }).waitFor();
    await page.waitForTimeout(300);
    assert.equal(await panel.count(), open ? 1 : 0, `${why} (after the answer)`);
  };

  assert.equal((await get("/api/ui-preferences")).preferences.teamViewOnTask, undefined, "the choice is off in a new profile");
  await task(false, "a prompt does not open the Team view");
  await capture("closed-after-prompt.png");

  // The header's Team button opens it, on Team, and the choice at its foot is off.
  await teamButton.click();
  await panel.waitFor();
  assert.equal(await teamTab.getAttribute("aria-selected"), "true");
  await choice.waitFor();
  assert.equal(await choice.isChecked(), false);
  await capture("opened-by-button.png");
  // Left open, it stays open on Team for the next task; closed, it stays closed.
  await task(true, "a panel the user left open stays open");
  assert.equal(await teamTab.getAttribute("aria-selected"), "true");
  await page.getByRole("button", { name: "Close task panel", exact: true }).click();
  await panel.waitFor({ state: "detached" });
  await task(false, "a panel the user closed stays closed");

  // The choice brings the earlier behaviour back, and is stored.
  await teamButton.click();
  await choice.check();
  await page.waitForFunction(async () => (await (await fetch("/api/ui-preferences")).json()).preferences.teamViewOnTask === true);
  await page.getByRole("button", { name: "Close task panel", exact: true }).click();
  await panel.waitFor({ state: "detached" });
  await task(true, "with the choice on a prompt opens the Team view");
  assert.equal(await teamTab.getAttribute("aria-selected"), "true");
  await capture("choice-on.png");
  // Turned off again, the next prompt leaves a closed panel closed.
  await choice.uncheck();
  await page.waitForFunction(async () => (await (await fetch("/api/ui-preferences")).json()).preferences.teamViewOnTask === undefined);
  await page.getByRole("button", { name: "Close task panel", exact: true }).click();
  await panel.waitFor({ state: "detached" });
  await task(false, "with the choice off again a prompt does not open it");

  assert.equal(requests.length, sent); assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ closedByDefault: true, openedByButton: true, staysAsLeft: true, choiceStored: true, requests: requests.length, errors }, null, 2));
  console.log("Team view default UI passed: closed after a prompt, opened by the Team button, kept as left, and the stored choice opens it with a task.");
} finally {
  await app?.close().catch(() => {});
  await provider.close(); temp.cleanup();
}
