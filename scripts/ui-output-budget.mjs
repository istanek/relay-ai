import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const errors = [], usedPorts = new Set();
let app, server, page, url;
const source = "<!doctype html>\n<title>Output budget fixture</title>\n" + Array.from({ length: 220 }, (_, i) => `<div>Line ${i}</div>`).join("\n");
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Output limit fixture" }, finish_reason: "stop" }] }));
  if (body.max_tokens < 8000) return reply(response, { content: "I will create a complete HTML file.", finish: "length" });
  if (!body.messages.some(message => message.role === "tool" && message.name === "write_file"))
    return reply(response, { calls: [{ name: "write_file", args: { path: "budget.html", content: source, expected_hash: "" } }] });
  return reply(response, { content: "Created budget.html." });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1",
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "no-models"), AGENT_WORKSPACE: temp.path,
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Test model",
  LLM_TEST_MODEL: "", LLM_MODEL: "test-model", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false",
  REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];

Object.assign(env, { LLM_MAX_TOKENS: "1200", LLM_CONTEXT_TOKENS: "262144" });

async function start() {
  let port;
  do {
    const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
    port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  } while (usedPorts.has(port));
  usedPorts.add(port); url = `http://127.0.0.1:${port}`; Object.assign(env, standaloneSession(url).env);
  let log = "", ready = false;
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
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
}
async function stop() {
  if (app) { await app.close(); app = null; }
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  server = null;
}

const output = join(root, "tests/.tmp/ui-artifacts");
async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
try {
  await start();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Create an HTML file.");
  await page.getByRole("button", { name: "Send message" }).click();
  // Jev is disabled and the fixture supplies no routing choice; this check exercises the current bot's output budget.
  const notice = page.locator(".sp-run-outcome").first();
  await notice.getByText("Response limit reached", { exact: true }).waitFor();
  assert.ok((await notice.textContent()).includes("Generation per response"));
  assert.ok(!(await notice.textContent()).includes("more time"));
  assert.equal(existsSync(join(temp.path, "budget.html")), false);
  await shot("output-limit-explained.png");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Agent", exact: true }).click();
  // Named, because the Agent tab has two <details class="sp-advanced"> now; the budgets are under this one.
  await settings.getByRole("group").filter({ hasText: "Advanced settings" }).locator("> summary").click();
  assert.equal(await settings.getByLabel("Generation per response (tokens)", { exact: true }).inputValue(), "1200");
  await settings.getByRole("button", { name: "Restore recommended limits", exact: true }).click();
  assert.equal(await settings.getByLabel("Generation per response (tokens)", { exact: true }).inputValue(), "16384");
  const saved = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
  await settings.getByRole("button", { name: "Save settings", exact: true }).click();
  assert.equal((await saved).status(), 200);
  // 2026-12-19: this waited for Settings to close by itself after the save. Since the redesign Save settings keeps the
  // section open and its footer says "Settings saved."; Done, which takes Save's place there, closes it (save() and
  // the footer in app/AgentSettings.tsx; the same step in scripts/ui-artifacts.mjs). What this step is about is
  // unchanged: the restored limit is saved and the chat is back before the task is continued.
  await settings.getByText("Settings saved.", { exact: true }).waitFor();
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await settings.waitFor({ state: "hidden" });
  await input.fill("Keep my unrelated draft.");
  await notice.getByRole("button", { name: "View details" }).click();
  await page.getByRole("button", { name: "Continue task", exact: true }).click();
  await page.getByRole("button", { name: "Review budget.html", exact: true }).waitFor();
  assert.equal(readFileSync(join(temp.path, "budget.html"), "utf8"), source);
  assert.equal(await input.inputValue(), "Keep my unrelated draft.");
  // 2026-11-12: this expected no notice at all under the continued run. A completed run that changed files and
  // checked nothing beyond existence or format now says so in a neutral notice, "Finished · output not verified"
  // (runNotice in lib/review/reviewPresentation.ts, since 84d6c2c of 2026-11-05; docs/HARNESS.md section 8), and
  // the fixture writes budget.html without any acceptance check. What this line is about is unchanged: the
  // continued run did not stop at the response limit again, so that is its only notice and it offers no Continue.
  const continued = page.locator(".sp-turn").last(), outcome = continued.locator(".sp-run-outcome");
  await outcome.getByText("Finished · output not verified", { exact: true }).waitFor();
  assert.equal(await outcome.count(), 1);
  assert.equal(await outcome.getAttribute("data-tone"), "neutral");
  assert.equal(await continued.getByText("Response limit reached", { exact: true }).count(), 0);
  assert.equal(await continued.getByRole("button", { name: "Continue task", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Review budget.html", exact: true }).click();
  const review = page.getByRole("complementary", { name: "Code review" });
  await review.getByRole("button", { name: "Current file", exact: true }).click();
  await review.locator(".sp-review-source").waitFor();
  assert.equal(await review.locator(".sp-review-source").textContent(), source);
  const budgets = provider.requests.filter(body => body.stream).map(body => body.max_tokens);
  // Which limit each round asked for, not how many rounds there were. The run that hits the limit now takes two:
  // the cut-off answer, then the harness's own recover_output retry (lib/outputRecovery.ts), which did not exist
  // when this expected exactly [1200, 16384, 16384]. How many rounds the loop takes is the loop's business; what
  // this check is about is that everything before the save used the configured 1,200 and everything after it the
  // restored 16,384.
  const raised = budgets.indexOf(16384);
  assert.ok(raised > 0, `the first run used the configured limit: ${budgets}`);
  assert.deepEqual([...new Set(budgets.slice(0, raised))], [1200], `before the save: ${budgets}`);
  assert.deepEqual([...new Set(budgets.slice(raised))], [16384], `after the save: ${budgets}`);
  await shot("output-limit-recovered.png");
  assert.deepEqual(errors, []);
  console.log("Output budget UI: explicit response-limit notice, 1200-to-16k settings save, Continue task, preserved draft, complete file and code review passed with isolated mock inference.");
} catch (error) {
  console.error({ error: String(error), errors }); throw error;
} finally {
  await stop(); await provider.close(); temp.cleanup();
}
