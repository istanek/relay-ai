import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";


/**
 * The task panel as a user gets it (owner's decision of 2026-12-18, said again for the redesigned interface on
 * 2026-12-19): neither a prompt nor a chat with an earlier run opens the Team view, and Session stands beside the chat
 * whenever Team is closed, until its own control hides it for that chat ("urcite session nech default at je neco
 * videt, nechci vsechno zavrene"). The header's Team button opens the map; left open it stays open for the next task. The
 * choice at its foot, "Open Team with chats and new tasks", opens it with every task and saved chat and is stored.
 * The profile here has no environment override; the other checks that look at the panel set the choice for their own
 * profile (SPARK_TEAM_VIEW_ON_TASK=open). The answers here leave no file. A chat whose last run left a picture or a
 * document opens with that on Files, in Session's place, and Team still closed: scripts/ui-conversation-reset.mjs.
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
  const session = page.getByRole("complementary", { name: "Session", exact: true });
  const panel = page.locator(".sp-task-panel"), teamButton = page.getByRole("button", { name: "Team", exact: true });
  const teamTab = page.getByRole("tab", { name: "Team", exact: true });
  const choice = page.getByRole("checkbox", { name: "Open Team with chats and new tasks", exact: true });
  const answer = number => page.locator(".sp-reply").filter({ hasText: `Fixture answer ${number}.` });
  const map = panel.locator('.sp-team-view[data-graph="true"] .sp-team-map');
  const closeTeam = async () => {
    await panel.getByRole("button", { name: "Close task panel", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    assert.equal(await teamButton.getAttribute("aria-pressed"), "false");
  };
  const fresh = page.getByRole("button", { name: "New chat", exact: true });
  const setAutomatic = async value => {
    await choice.setChecked(value);
    await page.waitForFunction(async on => (await (await fetch("/api/ui-preferences")).json()).preferences.teamViewOnTask === on, value);
  };
  let sent = 0, hidden = false;
  /** Sends a request and looks at the panel while the task works and after its answer. */
  const task = async (open, why) => {
    sent++;
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(`Request ${sent}: answer in one sentence.`);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    const stay = page.getByRole("button", { name: /^Stay with / });
    const working = page.getByRole("button", { name: "Stop agent", exact: true });
    await stay.or(working).first().waitFor();
    if (await stay.isVisible()) await stay.click();
    await working.waitFor();
    await teamButton.waitFor();
    assert.equal(await working.isVisible(), true);
    assert.equal(await panel.count(), open ? 1 : 0, `${why} (while the task works)`);
    if (!open && !hidden) await session.waitFor();
    await answer(sent).waitFor();
    await page.waitForTimeout(300);
    assert.equal(await panel.count(), open ? 1 : 0, `${why} (after the answer)`);
    if (open) {
      assert.equal(await teamTab.getAttribute("aria-selected"), "true");
      await map.locator(".sp-team-node").waitFor();
      assert.equal(await session.count(), 0, "Session and Team share the same side pane");
    } else if (hidden) assert.equal(await session.count(), 0, "a hidden Session stays hidden");
    else await session.waitFor();
  };

  // A new profile: the choice is off, an empty chat shows Session, and a prompt does not open the Team view.
  assert.equal((await get("/api/ui-preferences")).preferences.teamViewOnTask, false);
  await session.waitFor();
  await capture("new-session.png");
  await task(false, "a prompt does not open the Team view");
  await capture("closed-after-prompt.png");
  const id = (await get("/api/conversations")).conversations[0].id;
  const history = page.locator(`[data-conversation-id="${id}"] > button[data-navigate]`);
  /** Leaves the chat and comes back to it, as a user who opens a saved chat does. */
  const reopen = async () => { await fresh.click(); await session.waitFor(); await history.click(); await answer(sent).waitFor(); };
  await reopen();
  await page.waitForTimeout(300);
  assert.equal(await panel.count(), 0, "a chat with an earlier run opens with the Team view closed");
  await session.waitFor();

  // Agents in the sidebar opens the page of all agents. Team in the header opens the graph for the current run.
  await page.getByRole("button", { name: "Agents", exact: true }).click();
  const roster = page.getByRole("region", { name: "All agents", exact: true });
  await roster.getByRole("heading", { name: "Agents", exact: true }).waitFor();
  assert.equal(await panel.count(), 0);
  await roster.getByRole("button", { name: "Back to chat", exact: true }).click();
  await teamButton.click();
  await map.waitFor();
  assert.equal(await teamTab.getAttribute("aria-selected"), "true");
  assert.equal(await choice.isChecked(), false);
  await panel.getByRole("button", { name: "Show timeline", exact: true }).click();
  await panel.getByRole("list", { name: "Activity timeline", exact: true }).getByText("Task owner", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "Show map", exact: true }).click();
  await map.waitFor();
  await capture("opened-by-button.png");

  // Left open, it stays open on Team for the next task; closed, it stays closed.
  await task(true, "a panel the user left open stays open");
  await closeTeam();
  await session.waitFor();
  await task(false, "a panel the user closed stays closed");

  // Session can be hidden for this chat: it stays hidden for the next task, and coming back to the chat shows it again.
  await session.getByRole("button", { name: "Hide session panel", exact: true }).click();
  await session.waitFor({ state: "detached" });
  hidden = true;
  await task(false, "a hidden Session leaves the chat alone for the next task");
  await reopen();
  hidden = false;
  await session.waitFor();

  // The choice opens Team with a task and with a saved chat, and is stored.
  await teamButton.click();
  await setAutomatic(true);
  await closeTeam();
  await task(true, "with the choice on a prompt opens the Team view");
  await capture("choice-on.png");
  await closeTeam();
  await reopen();
  await map.waitFor();
  await capture("reopened-chat.png");

  // Turned off again, a prompt and a saved chat leave a closed panel closed.
  await setAutomatic(false);
  await closeTeam();
  await task(false, "with the choice off again a prompt does not open it");
  await reopen();
  await page.waitForTimeout(300);
  assert.equal(await panel.count(), 0, "the saved off also applies to a chat with an earlier run");

  // On a compact display a map the choice opened must not cover the message field without an explicit request.
  await teamButton.click();
  await setAutomatic(true);
  await closeTeam();
  await task(true, "the choice opens Team again before the window gets small");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .find(window => window.webContents.getURL().startsWith("http")).setContentSize(720, 520));
  await panel.waitFor({ state: "detached" });
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.waitFor();
  await composer.fill("Preserve this unsent draft");
  await teamButton.click();
  await map.waitFor();
  await closeTeam();
  await composer.waitFor();
  assert.equal(await composer.inputValue(), "Preserve this unsent draft");
  assert.equal((await get("/api/ui-preferences")).preferences.teamViewOnTask, true, "closing once cannot reset the saved choice");

  assert.equal(requests.length, sent); assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ sessionOnNewChat: true, closedByDefault: true,
    closedWithHistory: true, sessionBesideClosedTeam: true, sessionHiddenStaysHidden: true, openedByButton: true,
    staysAsLeft: true, choiceStored: true, choiceOpensHistory: true,
    compactChatKeepsDraft: true, requests: requests.length, errors }, null, 2));
  console.log("Session stands beside the chat while Team is closed and can be hidden. Team stays closed until its button or the stored choice opens it, supports the timeline and stays as it was left.");
} finally {
  await app?.close().catch(() => {});
  await provider.close(); temp.cleanup();
}
