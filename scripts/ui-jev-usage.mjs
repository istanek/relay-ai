// 2026-11-12: the loader, as in ui-diagnostics-tools.mjs. seed() imports lib/*.ts into this process, and Node alone
// does not resolve the extensionless imports between those sources (scripts/README.md). The check was run by hand
// with `--import ./tests/register.mjs`; ui-checks.mjs starts it as plain `node`, where it stopped with
// ERR_MODULE_NOT_FOUND for lib/harness/contract before it opened the app.
import "../tests/register.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

// Real isolated desktop UI; seeded metadata exercises presentation independently of probabilistic judgments.
// No real Jev requests, private profile, prompts or credentials. Capture only the app's own webContents.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const build = buildDirectory(root, ".next-preview");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-jev-usage"); mkdirSync(output, { recursive: true });
const errors = [];
let app, server, page, log = "";
const provider = await fakeProvider((_body, response, _n, request) => {
  assert.equal(request.method, "GET", "This fixture never sends inference.");
  response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
}, { metadata: true });
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", SPARK_CHAT_DB: join(temp.path, "test.db"),
  SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
  LLAMA_MODEL_DIRS: join(temp.path, "no-models"), OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
  SPARK_DEFAULT_TEAM: "presets", SPARK_MCP_HIDDEN: "*", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url,
  LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture", LLM_MODEL: "fixture-model" });

async function seed() {
  // Imports see only isolated profile settings, even if the invoking terminal carried app configuration.
  for (const name of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete process.env[name];
  Object.assign(process.env, env);
  const store = await import("../lib/storage/db.ts"), coordinator = await import("../lib/team/taskCoordinator.ts"), usage = await import("../lib/review/jevUsage.ts");
  const chat = store.createConversation("Jev usage fixture").id, childChat = store.createConversation("Usage worker fixture").id;
  const now = Date.now(), parent = "jev-usage-parent", worker = "jev-usage-worker";
  for (const [id, conversationId] of [[parent, chat], [worker, childChat]]) {
    store.insertRun({ id, conversation_id: conversationId, workspace: temp.path, endpoint: "test", model: "fixture-model", status: "running", started: now - 10000, ended: null, error: "", stats: "" });
    coordinator.bindRunToTask(id, id === worker ? { parentRunId: parent } : {});
  }
  const record = (runId, purpose, outcome) => {
    const id = usage.beginJevRequest({ runId, purpose, model: "jev-fixture" });
    if (outcome) usage.finishJevRequest(id, outcome);
  };
  record(parent, "start_task_route", { inputTokens: 1200, outputTokens: 0, durationMs: 250 });
  record(parent, "start_checkable", { outputTokens: 3, durationMs: 300 });
  record(worker, "semantic_review", { error: "HTTP_503", durationMs: 700 });
  record(worker, "semantic_review", { inputTokens: 8000, outputTokens: 10, durationMs: 1200 });
  // Unbound preflight failures belong to the week's real dispatch count, but not to this task.
  record(undefined, "start_task_route", { error: "TimeoutError", durationMs: 80 });
  record(undefined, "plan_review");
  store.addMessage(chat, "user", "Show the recorded Jev usage.", { runId: parent });
  store.addMessage(chat, "assistant", "Fixture answer. Open Run details to inspect usage.", { runId: parent });
  for (const id of [worker, parent]) store.finishRun(id, "completed");
  const receipt = { status: "completed", objective: "Usage fixture", userRequest: "Show usage", workspace: temp.path,
    changes: [], commands: [], sources: [], failures: [], contract: null, verification: null, semanticReview: null, stats: null,
    jevUsage: usage.jevUsageForRun(parent) };
  store.saveReceipt(parent, receipt);
  store.closeDb();
  return { chat, parent };
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function capture(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, name), Buffer.from(png, "base64"));
}

try {
  const fixture = await seed();
  const socket = createServer(); await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  Object.assign(env, standaloneSession(base).env, { PORT: String(port) });
  server = spawn(process.execPath, [join(root, build, "standalone/server.js")],
    { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ }
    await wait(100);
  }
  assert.ok(ready, "The isolated server starts."); delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")],
    cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  // 2026-12-19: the redesigned history row has two direct buttons, the chat itself (data-navigate) and "Actions for
  // <title>" (app/ChatHistory.tsx:75-87), where it had one. The chat is the one opened, as before; the redesign's own
  // checks name it the same way (ui-diagnostics-tools.mjs, ui-run-activity.mjs, ui-conversation-reset.mjs).
  await page.locator(`[data-conversation-id="${fixture.chat}"] > button[data-navigate]`).click();
  await page.locator(".sp-receipt > summary").first().click();
  const runUsage = page.locator('details[aria-label="Jev usage"]');
  await runUsage.locator(":scope > summary").filter({ hasText: "4 requests" }).waitFor();
  assert.equal(await runUsage.getAttribute("open"), null, "Usage starts collapsed.");
  await runUsage.locator(":scope > summary").click();
  const text = await runUsage.innerText();
  assert.match(text, /4 requests · 3 received · 1 failed/);
  assert.match(text, /Whole task, including workers and Continue/);
  assert.match(text, /9,200 \(partial\)/); assert.match(text, /13 \(partial\)/); assert.match(text, /2\.5 s/);
  assert.match(text, /Token usage reported for 2 of 4 requests/);
  const table = runUsage.getByRole("table", { name: "Jev usage by purpose", exact: true });
  const routing = table.getByRole("row", { name: /^Task routing/ });
  assert.equal(await routing.locator("td").nth(2).innerText(), "0", "A provider-reported zero stays zero.");
  assert.match(await table.getByRole("row", { name: /^Task checkability/ }).innerText(), /Not reported/);
  for (const theme of ["dark", "light"]) {
    await sessionFetch(env, base + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme }) });
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await runUsage.scrollIntoViewIfNeeded(); await capture(`jev-usage-${theme}.png`);
  }
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Diagnostics", exact: true }).click();
  const diagnostics = page.getByRole("region", { name: "Diagnostics", exact: true });
  const week = diagnostics.locator('details[aria-label="Jev usage"]');
  await week.locator(":scope > summary").filter({ hasText: "6 requests" }).waitFor();
  assert.equal(await week.getAttribute("open"), null);
  await week.locator(":scope > summary").click();
  const weekText = await week.innerText();
  assert.match(weekText, /6 requests · 3 received · 2 failed · 1 unfinished/);
  assert.match(weekText, /interrupted before their result was recorded/);
  assert.match(weekText, /2\.5 s \(partial\)/); assert.match(weekText, /Token usage reported for 2 of 6/);
  assert.match(weekText, /Earlier requests may be missing/); assert.match(weekText, /overlapping calls can exceed elapsed time/);
  await week.scrollIntoViewIfNeeded(); await capture("jev-usage-week.png");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 760));
  await week.scrollIntoViewIfNeeded();
  assert.equal(await diagnostics.evaluate(element => element.scrollWidth > element.clientWidth + 1), false, "Usage remains within the settings column.");
  await capture("jev-usage-narrow.png");
  const report = await (await sessionFetch(env, base + "/api/diagnostics")).json();
  assert.equal(report.jevUsage.summary.requests, 6); assert.equal(report.jevUsage.summary.inputTokens, 9200);
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ taskRequests: 4, weekRequests: 6, scopesLabelled: true, missingUsageDistinctFromZero: true,
    retriesAndFailuresCounted: true, partialUsageLabelled: true, historyCaveatVisible: true, darkLightAndNarrow: true, errors }, null, 2));
  console.log("Jev usage UI passed: task vs week, retries and pending, partial usage, unknown vs zero, collapsed details, dark/light and narrow layouts.");
} finally {
  await app?.close().catch(() => {});
  if (server && server.exitCode === null) { server.kill(); await Promise.race([once(server, "exit"), wait(4000)]); }
  await provider.close();
  writeFileSync(join(output, "server.log"), log);
  temp.cleanup();
}
