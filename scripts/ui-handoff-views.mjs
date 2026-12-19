import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { activeBot, selectBot } from "./bot-menu-driver.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, recipientCalls = 0;
const errors = [], requests = [], output = join(root, "tests/.tmp/ui-handoff-views");
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "source-model" }, { id: "recipient-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Shared task fixture" }, finish_reason: "stop" }] }));
  requests.push(body);
  // The first request to Picaso is an ordinary turn; the transfer happens in the second one, so the recipient's view has something to hide.
  if (body.model === "source-model" && !/Original shared fixture request/.test(JSON.stringify(body.messages))) return reply(response, { content: "Earlier reply from Picaso." });
  if (body.model === "source-model") return reply(response, { content: "I will hand this task to Mia.", calls: [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: "Mia will implement the requested fixture." } }] });
  recipientCalls++;
  assert.match(JSON.stringify(body.messages), /Original shared fixture request/);
  assert.match(JSON.stringify(body.messages), /approved and completed/);
  if (recipientCalls === 1) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    return response.end('data: {"choices":[{"delta":{"reasoning_content":"Interrupted fixture thought"}}]}\n\n');
  }
  return reply(response, { content: "Mia completed the shared fixture after recovery." });
}, { metadata: true });

try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"), SPARK_DEFAULT_TEAM: "presets",
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18088", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "source-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  const get = async path => page.evaluate(async path => (await fetch(path)).json(), path);
  const post = async (path, body) => { const result = await page.evaluate(async ({ path, body }) => { const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { ok: response.ok, data: await response.json() }; }, { path, body }); assert.ok(result.ok, JSON.stringify(result.data)); return result.data; };
  const { bots } = await get("/api/bots");
  await post("/api/bots", { ...bots.find(bot => bot.id === "spark"), name: "Picaso", endpoint: "test", model: "source-model", teammates: ["coder"] });
  await post("/api/bots", { ...bots.find(bot => bot.id === "coder"), name: "Mia", endpoint: "test", model: "recipient-model" });
  await page.reload();
  await activeBot(page, "Picaso").waitFor();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Earlier fixture request.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Earlier reply from Picaso.", { exact: true }).waitFor();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Original shared fixture request.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("button", { name: "Transfer to Mia", exact: true }).waitFor();
  assert.equal(await activeBot(page, "Picaso").isVisible(), true);
  assert.equal(recipientCalls, 0, "No transfer before confirmation");
  await page.getByRole("button", { name: "Transfer to Mia", exact: true }).click();
  await page.getByText("Mia completed the shared fixture after recovery.", { exact: true }).waitFor();
  assert.equal(await activeBot(page, "Mia").isVisible(), true);
  assert.equal(await page.locator('.sp-bot-response[data-bot-id="spark"]').count(), 0);
  assert.equal(await page.locator('.sp-bot-response[data-bot-id="coder"]').count(), 1);
  // The recipient's view starts where Mia took over: the earlier turn stays in Picaso's history, and the banner says so.
  assert.equal(await page.getByText("Earlier reply from Picaso.", { exact: true }).count(), 0);
  assert.equal(await page.getByText("Earlier fixture request.", { exact: true }).count(), 0);
  assert.equal(await page.getByText("Original shared fixture request.", { exact: true }).count(), 1, "The request that led to the transfer stays visible");
  await page.getByText(/1 earlier turn stays in Picaso's history./).waitFor();
  const chat = (await get("/api/conversations")).conversations[0]; assert.equal(chat.bot_id, "coder"); assert.ok(chat.handoffBotIds.includes("spark"));
  mkdirSync(output, { recursive: true });
  const capture = async name => {
    // A hidden native window can retain an old compositor frame. Wake only
    // this app surface before retaining the actual capture, never the desktop.
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(350);
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };
  await capture("recipient.png");
  await selectBot(page, "Picaso"); await page.getByRole("button", { name: "Open Mia task", exact: true }).waitFor();
  assert.equal(await page.getByText("Mia completed the shared fixture after recovery.", { exact: true }).count(), 0);
  assert.equal(await page.getByText("Earlier reply from Picaso.", { exact: true }).count(), 1, "The sender's history keeps its own turns");
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).count(), 0);
  await capture("sender.png");
  await page.getByRole("button", { name: "Open Mia task", exact: true }).click();
  await page.getByText("Mia completed the shared fixture after recovery.", { exact: true }).waitFor();
  await page.reload(); await activeBot(page, "Mia").waitFor();
  // A history row holds two buttons since the redesign: the one that opens the chat (data-navigate) and "Actions for <title>"
  // (app/ChatHistory.tsx). The row is opened by the first, as before.
  await page.locator(`[data-conversation-id="${chat.id}"] > button[data-navigate]`).click();
  await page.getByText("Mia completed the shared fixture after recovery.", { exact: true }).waitFor();
  assert.equal(await page.getByText("Earlier reply from Picaso.", { exact: true }).count(), 0, "Reloaded from the database, the recipient's view still starts at the takeover");
  await page.getByRole("button", { name: "View Picaso history", exact: true }).click();
  await page.getByRole("button", { name: "Open Mia task", exact: true }).waitFor();
  assert.equal((await get("/api/conversations")).conversations.length, 1, "Views must not duplicate the task or reset its budget");
  assert.equal(recipientCalls, 2); assert.equal(requests.length, 4); assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ autoOpenedRecipient:true, separatedViews:true, reopenedHistory:true, originalContextPreserved:true, oneBoundedRecovery:true, requests:requests.length, errors }, null, 2));
  console.log("Handoff UI passed: confirmation, automatic recipient view from the takeover turn, source link, reload, original context and bounded stream recovery.");
} finally {
  await app?.close().catch(() => {});
  await provider.close(); temp.cleanup();
}
