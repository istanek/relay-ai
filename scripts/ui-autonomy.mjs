import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

// Fully isolated fixtures: no real API keys, chats or paid model requests.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, server, page, url;
const errors = [], output = join(root, "tests/.tmp/ui-autonomy");
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Autonomy fixture" }, finish_reason: "stop" }] }));
  const worker = body.messages.some(message => message.role === "system" && message.content.includes("You are a delegated research/review worker"));
  if (worker) return reply(response, { content: "Verified fixture evidence from a delegated worker." });
  const writing = body.messages.some(message => message.role === "user" && message.content === "Approval fixture");
  // 2026-11-12: every delegated task names its recipient. Since d3a68c8 (2026-11-03) delegate_tasks requires
  // tasks[].bot_id ("spark" is the task's own bot: a deliberate self-consultation); a call without it is refused
  // with "delegate_tasks.tasks[].bot_id is required.", no worker starts and the run still ends "completed".
  if (!body.messages.some(message => message.role === "tool")) return reply(response, { calls: writing
    ? [{ name: "write_file", args: { path: "approved.txt", content: "Approved fixture content", expected_hash: "" } }]
    : [{ name: "delegate_tasks", args: { tasks: [{ bot_id: "spark", title: "Review A", prompt: "Read fixture A" }, { bot_id: "spark", title: "Review B", prompt: "Read fixture B" }] } }] });
  return reply(response, { content: writing ? "Saved approved.txt after approval." : "Synthesized the findings from both workers." });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "no-models"), AGENT_WORKSPACE: temp.path,
  SPARK_MCP_SERVERS: "", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Test", LLM_MODEL: "test-model", LLM_TEST_MODEL: "", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", TYPESAFE_BASE_URL: provider.url, AGENT_AUTO_LEARN: "false", REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "", IMAGE_GENERATOR_ENDPOINT: "", LLM_MAX_ROUNDS: "12", LLM_CONTEXT_TOKENS: "32768" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];

async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve)); url = `http://127.0.0.1:${port}`; Object.assign(env, standaloneSession(url).env);
  let log = "";
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], { cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", data => log += data); server.stderr.on("data", data => log += data);
  for (let i = 0; i < 100; i++) { if (server.exitCode !== null) throw new Error(log); try { if ((await sessionFetch(env, url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile") }; delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
  await sessionFetch(env, url + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) });
  await page.reload(); await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Preserve this draft");
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await page.getByRole("button", { name: "Back to chat", exact: true }).click();
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "Preserve this draft");
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await page.getByRole("heading", { name: "Tasks", exact: true }).last().waitFor();
  // Tasks must unmount when Settings opens, including when discovery was delayed.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settingsView = page.getByRole("region", { name: "Settings", exact: true });
  await settingsView.waitFor();
  assert.equal(await page.getByLabel("Autonomous tasks", { exact: true }).count(), 0);
  await settingsView.getByRole("button", { name: "Back to chat", exact: true }).click();
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  let releaseModels; const discovery = new Promise(resolve => releaseModels = resolve);
  await page.route("**/api/models", async route => { await discovery; await route.continue(); });
  await page.reload(); await page.getByRole("button", { name: "Tasks", exact: true }).click();
  // The redesign keeps the editor in a modal, with secondary schedule actions and history in each row's disclosure.
  await page.getByRole("button", { name: "New task", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New task", exact: true });
  await editor.waitFor();
  const taskName = editor.getByLabel("Task name", { exact: true });
  assert.equal(await taskName.evaluate(input => document.activeElement === input), true);
  assert.equal(await editor.getByRole("combobox", { name: /^Connection/ }).inputValue(), "");
  await taskName.fill("Draft during discovery");
  await taskName.press("Escape");
  // A second Escape answers the question as Keep editing does and the dialog stays showing with the draft; a third asks
  // again (useTaskDialog in app/TaskEditor.tsx). Before b5f6fd19 the browser closed the dialog on the second press while
  // the editor stayed mounted: the draft was out of reach and New task did nothing.
  const discardQuestion = editor.getByRole("alert").filter({ hasText: /^Discard unsaved changes\?$/ });
  await discardQuestion.waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await editor.isVisible(), true);
  assert.equal(await editor.evaluate(dialog => dialog.open && dialog.matches(":modal")), true);
  await discardQuestion.waitFor({ state: "detached" });
  assert.equal(await taskName.inputValue(), "Draft during discovery");
  await taskName.press("Escape");
  await editor.getByRole("button", { name: "Keep editing", exact: true }).click();
  assert.equal(await taskName.inputValue(), "Draft during discovery");
  releaseModels();
  await page.waitForFunction(() => document.querySelector('.sp-task-fields input[list]')?.value === "test-model");
  assert.equal(await page.getByRole("combobox", { name: /^Connection/ }).inputValue(), "test");
  assert.equal(await page.getByLabel("Task name", { exact: true }).inputValue(), "Draft during discovery");
  await page.unroute("**/api/models");
  let failPoll = true;
  await page.route("**/api/tasks", async route => {
    if (route.request().method() === "GET" && failPoll) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Transient task poll fixture" }) });
    await route.continue();
  });
  await page.getByRole("alert").filter({ hasText: "Transient task poll fixture" }).waitFor();
  failPoll = false;
  await page.getByRole("alert").filter({ hasText: "Transient task poll fixture" }).waitFor({ state: "detached" });
  await page.unroute("**/api/tasks");
  await page.getByLabel("Task name", { exact: true }).fill("Scheduled research");
  await page.getByLabel("Instructions", { exact: true }).fill("Research and compare fixture findings.");
  await page.getByRole("button", { name: "Create task", exact: true }).click();
  const card = page.locator(".sp-task-card").filter({ has: page.getByRole("heading", { name: "Scheduled research", exact: true }) });
  await card.waitFor();
  await card.getByRole("button", { name: "More · Scheduled research", exact: true }).click();
  await card.getByRole("button", { name: "Pause schedule", exact: true }).click();
  await card.getByRole("status").filter({ hasText: "Paused" }).waitFor();
  await page.reload(); await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await card.getByRole("button", { name: "Run now", exact: true }).click();
  await card.getByRole("status").filter({ hasText: "Completed" }).waitFor({ timeout: 30000 });
  await shot("tasks-dark.png");
  await card.getByRole("button", { name: "More · Scheduled research", exact: true }).click();
  await card.locator("summary").filter({ hasText: "Recent runs" }).click();
  await card.getByRole("button", { name: /completed$/ }).click();
  await page.getByText("Synthesized the findings from both workers.", { exact: true }).waitFor();
  await page.locator(".sp-receipt > summary").click();
  await page.getByLabel("Delegated workers", { exact: true }).waitFor();
  assert.equal(await page.locator(".sp-workers details").count(), 2);
  await page.locator(".sp-workers summary").first().click();
  await page.getByText("Verified fixture evidence from a delegated worker.", { exact: true }).first().waitFor();
  await shot("workers-dark.png");
  const payload = await (await sessionFetch(env, url + "/api/tasks")).json();
  assert.equal(payload.tasks[0].history.length, 1);
  const workers = await (await sessionFetch(env, url + "/api/runs/" + payload.tasks[0].history[0].id + "/workers")).json();
  assert.equal(workers.workers.length, 2); assert.ok(workers.workers.every(worker => worker.status === "completed"));
  const manualCreate = await sessionFetch(env, url + "/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "create", name: "Paused repeat", prompt: "Manual fixture research", endpoint: "test", model: "test-model", next_run: Date.now() + 3600000, interval_minutes: 15 }) });
  const manualTask = (await manualCreate.json()).tasks.find(task => task.name === "Paused repeat");
  await sessionFetch(env, url + "/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pause", id: manualTask.id }) });
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  const manualCard = page.locator(".sp-task-card").filter({ has: page.getByRole("heading", { name: "Paused repeat", exact: true }) });
  await manualCard.getByRole("button", { name: "Run now", exact: true }).click();
  await manualCard.getByRole("button", { name: "More · Paused repeat", exact: true }).click();
  await manualCard.locator("summary").filter({ hasText: "Recent runs (1)" }).waitFor({ timeout: 30000 });
  await manualCard.getByRole("status").filter({ hasText: "Paused" }).waitFor({ timeout: 30000 });
  const manualSaved = (await (await sessionFetch(env, url + "/api/tasks")).json()).tasks.find(task => task.id === manualTask.id);
  assert.equal(manualSaved.enabled, 0); assert.equal(manualSaved.run_requested, 0); assert.equal(manualSaved.next_run, manualTask.next_run);
  const settings = await (await sessionFetch(env, url + "/api/agent-settings")).json();
  const saved = await sessionFetch(env, url + "/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...settings.settings, revision: settings.revision, approvalMode: "ask" }) });
  assert.equal(saved.status, 200, await saved.text());
  const created = await sessionFetch(env, url + "/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "create", name: "Approval check", prompt: "Approval fixture", endpoint: "test", model: "test-model", next_run: Date.now(), interval_minutes: 0 }) });
  assert.equal(created.status, 200);
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  const approvalCard = page.locator(".sp-task-card").filter({ has: page.getByRole("heading", { name: "Approval check", exact: true }) });
  await approvalCard.getByRole("button", { name: "Review approval", exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await page.locator(".sp-task-card").first().getByRole("heading").innerText(), "Approval check");
  await shot("task-awaiting-approval.png");
  await approvalCard.getByRole("button", { name: "Review approval", exact: true }).click();
  await page.getByRole("button", { name: "Approve once", exact: true }).click();
  await page.getByText("Saved approved.txt after approval.", { exact: true }).waitFor();
  assert.equal(readFileSync(join(temp.path, "approved.txt"), "utf8"), "Approved fixture content");
  await sessionFetch(env, url + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "light" }) });
  await page.reload(); await page.getByRole("button", { name: "Tasks", exact: true }).click(); await approvalCard.waitFor();
  await shot("tasks-light.png");
  await card.getByRole("button", { name: "More · Scheduled research", exact: true }).click();
  await card.getByRole("button", { name: "Delete task", exact: true }).click();
  await card.getByRole("button", { name: "Confirm delete", exact: true }).click();
  await card.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("PASS: durable schedule creation/pause/run-now, automatic background execution, delegated worker records, task approvals, history navigation, deletion, delayed model discovery, transient polling recovery, Settings navigation, paused manual runs and both themes.");
} catch (error) { if (app) await shot("failure.png").catch(() => {}); throw error; }
finally {
  if (app) await app.close(); if (server?.exitCode === null) { const stopped = once(server, "exit"); server.kill(); await stopped; } await provider.close(); temp.cleanup();
}
