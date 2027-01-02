import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

/**
 * A bot creates its own scheduled task from the chat: the confirmation card
 * shows the owner, timing and prompt; Create task puts it into that bot's Tasks;
 * Don't schedule sends the decline back to the model and the run goes on.
 * A follow-up the bot sets for its own chat says so on the card, and its run starts in that chat by itself.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-schedule-task.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app;
const errors = [], requests = [], output = join(root, "tests/.tmp/ui-schedule-task");
const call = { name: "schedule_task", args: { name: "Hourly X check", prompt: "Check X.com for NVIDIA news from the last hour and summarize it in Czech with sources.", every_minutes: 60 } };
// The bot's follow-up in its own chat (in_this_chat): a task that runs once, now, in the chat it is scheduled from.
const followUp = { name: "schedule_task", args: { name: "Vendor reply", prompt: "Check whether the vendor replied and report.", start_at: "now", in_this_chat: true } };
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Schedule fixture" }, finish_reason: "stop" }] }));
  requests.push(body);
  const tools = body.messages.filter(message => message.role === "tool").map(message => message.content).join("\n");
  const said = body.messages.filter(message => message.role === "user").map(message => typeof message.content === "string" ? message.content : JSON.stringify(message.content));
  if (said.at(-1)?.includes("Uprav task")) {
    assert.ok(body.tools.some(tool => tool.function?.name === "schedule_task"));
    if (/"status":"updated"/.test(tools)) return reply(response, { content: "Updated the same schedule." });
    const id = tools.match(/"status":"listed","tasks":\[\{"id":"([^"]+)"/)?.[1];
    return reply(response, { calls: [{ name: "schedule_task", args: id
      ? { action: "update", task_id: id, name: "Daily X check", every_minutes: 1440 } : { action: "list" } }] });
  }
  // The follow-up's own run: the task's instructions are the chat's latest message.
  if (said.at(-1)?.includes(followUp.args.prompt)) return reply(response, { content: "The vendor has not replied yet." });
  if (said.some(text => text.includes("vendor"))) {
    return /"status":"created"/.test(tools) ? reply(response, { content: "I will look again in this chat." }) : reply(response, { content: "I will come back to this.", calls: [followUp] });
  }
  if (/"status":"created"/.test(tools)) return reply(response, { content: "Scheduled the hourly check; the first run is due in an hour." });
  if (/declined this schedule/.test(tools)) return reply(response, { content: "Understood, no schedule was created. Tell me what to change." });
  return reply(response, { content: "I will set up the hourly check.", calls: [call] });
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
  const send = async text => {
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    // The local specialist heuristic may offer Scout for an X.com request; the fixture keeps Spark.
    await page.getByRole("button", { name: "Continue with Spark", exact: true }).click({ timeout: 4000 }).catch(() => {});
  };

  await send("Check X.com every hour for NVIDIA news and summarize it for me.");
  const create = page.getByRole("button", { name: "Create task", exact: true });
  await create.waitFor();
  const card = page.getByRole("region", { name: "Approval required" });
  assert.match(await card.innerText(), /Schedule this recurring task\?/);
  assert.match(await card.innerText(), /Spark's Tasks/);
  assert.match(await card.innerText(), /Hourly X check/);
  assert.match(await card.innerText(), /Every hour · first run /);
  assert.match(await card.innerText(), /Check X\.com for NVIDIA news from the last hour/);
  assert.equal((await get("/api/tasks")).tasks.length, 0, "Nothing is created before the decision");
  await capture("confirmation.png");
  await create.click();
  await page.getByText("Scheduled the hourly check; the first run is due in an hour.", { exact: true }).waitFor();
  const { tasks } = await get("/api/tasks");
  assert.equal(tasks.length, 1); assert.equal(tasks[0].bot_id, "spark"); assert.equal(tasks[0].name, "Hourly X check"); assert.equal(tasks[0].interval_minutes, 60); assert.equal(tasks[0].model, "fixture-model");
  assert.ok(tasks[0].next_run > Date.now() + 55 * 60000, "The first run is one interval from now");
  // The owner wants edits in place. Rename this schedule before the next request uses the old name.
  await send("Uprav task Hourly X check na denní a přejmenuj ho na Daily X check.");
  const update = card.getByRole("button", { name: "Update task", exact: true });
  await update.waitFor();
  assert.match(await card.innerText(), /Current task · Hourly X check/);
  assert.match(await card.innerText(), /Daily X check/);
  assert.equal((await get("/api/tasks")).tasks[0].interval_minutes, 60);
  await capture("edit-schedule.png");
  await update.click();
  await page.getByText("Updated the same schedule.", { exact: true }).waitFor();
  const changed = (await get("/api/tasks")).tasks;
  assert.deepEqual(changed.map(task => [task.id, task.interval_minutes, task.prompt]), [[tasks[0].id, 1440, tasks[0].prompt]]);
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await page.getByRole("heading", { name: "Daily X check", exact: true }).waitFor();
  await capture("tasks-panel.png");

  // Declining is an answer for the model, not the end of the run.
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  await send("Check X.com every hour for NVIDIA news and summarize it for me.");
  await page.getByRole("button", { name: "Don't schedule", exact: true }).waitFor();
  await page.getByRole("button", { name: "Don't schedule", exact: true }).click();
  await page.getByText("Understood, no schedule was created. Tell me what to change.", { exact: true }).waitFor();
  assert.equal((await get("/api/tasks")).tasks.length, 1, "A decline creates nothing");
  const conversations = (await get("/api/conversations")).conversations;
  assert.equal(conversations.length, 2); assert.ok(conversations.every(chat => chat.lastRunStatus === "completed"), JSON.stringify(conversations.map(chat => chat.lastRunStatus)));
  assert.equal(requests.length, 7); assert.deepEqual(errors, []);

  // A follow-up in the bot's own chat: the card says where it runs, and the run starts in this chat by itself.
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  await send("Remind me tomorrow to check whether the vendor replied about the invoice.");
  await create.waitFor();
  const here = await card.innerText();
  assert.match(here, /Schedule this task\?/); assert.match(here, /Once · first run .* · in this chat/);
  assert.match(here, /It runs in this chat, with what was said here before it; pause, edit or delete it there\./);
  await capture("confirmation-in-this-chat.png");
  await create.click();
  await page.getByText("I will look again in this chat.", { exact: true }).waitFor();
  // The scheduler starts the run on one of its next ticks, once the bot's own run has ended; the open chat shows it.
  await page.getByText("The vendor has not replied yet.", { exact: true }).waitFor({ timeout: 45000 });
  let reminder;
  for (let i = 0; i < 100; i++) {
    reminder = (await get("/api/tasks")).tasks.find(task => task.name === "Vendor reply");
    if (reminder?.history[0]?.status === "completed") break;
    await page.waitForTimeout(200);
  }
  const chats = (await get("/api/conversations")).conversations, mine = chats.find(chat => !conversations.some(old => old.id === chat.id));
  assert.equal(chats.length, 3, "The follow-up opened no chat of its own");
  assert.deepEqual([reminder.same_chat, reminder.chat_id, reminder.history.length, reminder.history[0].status, reminder.history[0].conversation_id, reminder.enabled],
    [1, mine.id, 1, "completed", mine.id, 0]);
  assert.equal(requests.length, 10); assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ confirmationCard: true, taskCreatedForOwner: true, declineContinuesRun: true, followUpInSameChat: true,
    requests: requests.length, errors }, null, 2));
  console.log("Schedule UI passed: confirmation card, task in the owner's Tasks, decline continues the run, a follow-up runs in its own chat.");
} finally {
  await app?.close().catch(() => {});
  await provider.close(); temp.cleanup();
}
