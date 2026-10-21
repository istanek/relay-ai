import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const errors = [], usedPorts = new Set();
let app, server, page, url, modelAvailable = true;
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: ["first-model", ...(modelAvailable ? ["remember-me"] : [])].map(id => ({ id })) }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Session test" }, finish_reason: "stop" }] }));
  return reply(response, { content: "Session test completed." });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1",
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "no-models"), AGENT_WORKSPACE: temp.path,
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Test provider", LLM_TEST_TYPE: "openai",
  LLM_TEST_MODEL: "", LLM_MODEL: "first-model", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false",
  REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];

async function start() {
  let port;
  do {
    const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
    port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  } while (usedPorts.has(port));
  usedPorts.add(port); url = `http://127.0.0.1:${port}`;
  let log = "", ready = false;
  Object.assign(env, standaloneSession(url).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], {
    cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
  });
  server.stdout.on("data", chunk => log += chunk); server.stderr.on("data", chunk => log += chunk);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, url)).ok) { ready = true; break; } } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "The isolated server must start.");
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile") };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("Test provider"));
}
async function stop() {
  if (app) { await app.close(); app = null; }
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  server = null;
}
async function pick(model) {
  await page.getByRole("button", { name: "Model", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Choose model" });
  await picker.getByLabel("Search models").fill(model);
  // Choosing a model writes it to the active bot (saveBotModel, app/page.tsx); /api/model-choice is only the
  // app-default path and is not touched here, so waiting for it waited for nothing.
  const saved = page.waitForResponse(response => response.url().endsWith("/api/bots") && response.request().method() === "POST");
  await picker.getByRole("option", { name: model, exact: true }).click();
  assert.equal((await saved).status(), 200);
  // Where the choice now lives: on the bot, not in the app default that /api/models reports as savedChoice.
  const owner = (await (await sessionFetch(env, `${url}/api/bots`)).json()).bots.find(bot => bot.id === "spark");
  assert.deepEqual({ endpoint: owner.endpoint, model: owner.model }, { endpoint: "test", model });
}
async function open(id) {
  await page.locator(`[data-conversation-id="${id}"] > .sp-rail-item`).click();
  await page.waitForFunction(() => document.querySelector("textarea.sp-input")?.disabled === false);
}
async function assertDraft(text, attachment = false) {
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), text);
  assert.equal(await page.getByRole("button", { name: "Remove notes.txt", exact: true }).count(), attachment ? 1 : 0);
}
try {
  await start();
  const create = async title => (await (await sessionFetch(env, `${url}/api/conversations`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) })).json()).conversation;
  const first = await create("First draft"), second = await create("Second draft");
  await page.reload();
  await pick("remember-me");
  await open(first.id);
  const input = () => page.getByRole("textbox", { name: "Message", exact: true });
  const draftA = "Rozepsaná zpráva v prvním chatu.\nDruhý řádek zůstane také.", draftB = "Druhý chat má vlastní text.", draftNew = "Text v novém chatu.";
  await input().fill(draftA);
  await page.locator('input[type="file"]').setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Attachment for the first chat.") });
  await page.getByRole("button", { name: "Remove notes.txt", exact: true }).waitFor();
  await open(first.id); await assertDraft(draftA, true);
  await open(second.id); await assertDraft(""); await input().fill(draftB);
  await open(first.id); await assertDraft(draftA, true);
  await open(second.id); await assertDraft(draftB);
  await page.getByRole("button", { name: "New chat", exact: true }).click(); await assertDraft(""); await input().fill(draftNew);
  await page.getByRole("button", { name: "New chat", exact: true }).click(); await assertDraft(draftNew);
  await open(first.id); await assertDraft(draftA, true);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Session test completed.", { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector("textarea.sp-input")?.disabled === false);
  await open(first.id); await assertDraft("");
  await open(second.id); await assertDraft(draftB);
  await page.getByRole("button", { name: "New chat", exact: true }).click(); await assertDraft(draftNew);
  console.log("Drafts: repeated chat clicks, cross-chat navigation, New chat, attachments and clearing only the sent draft passed.");

  // This test deliberately leaves a conflicting browser cache. The durable
  // preference must win even when the renderer is reloaded on the same origin.
  await page.evaluate(() => localStorage.setItem("spark-chat.choice", JSON.stringify({ endpoint: "test", model: "first-model" })));
  await page.reload();
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("remember-me"));
  // A disabled browser store must not prevent the database save either.
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error("Test: browser storage disabled"); }; });
  await pick("first-model"); await pick("remember-me");
  const previousUrl = url; await stop(); await start(); assert.notEqual(url, previousUrl);
  assert.match(await page.getByRole("button", { name: "Model", exact: true }).textContent(), /remember-me/);
  modelAvailable = false; await page.reload();
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("remember-me"));
  assert.doesNotMatch(await page.getByRole("button", { name: "Model", exact: true }).textContent(), /first-model/);
  assert.deepEqual(errors, []);
  console.log("Model preference: durable saves, conflicting/disabled localStorage, app restart on a different port and unavailable saved model passed.");
} finally {
  await stop(); await provider.close(); temp.cleanup();
}
