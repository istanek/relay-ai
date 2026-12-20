import electronPath from "electron";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { SESSION_HEADER, sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const errors = [], usedPorts = new Set();
let app, server, page, url;
const source = 'export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n';
const markup = '<img src=x onerror="window.codeExecuted = true">';
const responseText = 'Created a small greeting helper in **greet.ts**.\n\n```typescript\n' + source + '```\n\nHere is a Python example:\n\n```python\nprint("hello")\n```\n\nHTML is shown as code:\n\n```html\n' + markup + '\n```';
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Code review fixture" }, finish_reason: "stop" }] }));
  if (!body.messages.some(message => message.role === "tool" && message.name === "write_file"))
    return reply(response, { calls: [{ name: "write_file", args: { path: "greet.ts", content: source, expected_hash: "" } }] });
  return reply(response, { content: responseText });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1",
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "no-models"), AGENT_WORKSPACE: temp.path,
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Test model",
  LLM_TEST_MODEL: "", LLM_MODEL: "test-model", OLLAMA_LAN_DISCOVERY: "false", SPARK_TEAM_VIEW_ON_TASK: "open", TYPESAFE_ENABLED: "false",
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
  app = await _electron.launch({ executablePath: electronPath, args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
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
  writeFileSync(join(temp.path, "long.ts"), Array.from({ length: 1100 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join("\n"));
  await start();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Create a greeting helper.");
  await page.getByRole("button", { name: "Send message" }).click();
  await page.locator(".sp-reply").filter({ hasText: "HTML is shown as code:" }).waitFor();
  await page.waitForFunction(() => !document.querySelector("textarea.sp-input").disabled);
  const chat = (await (await sessionFetch(env, url + "/api/conversations")).json()).conversations[0];
  const row = page.locator('[data-conversation-id="' + chat.id + '"] .sp-rail-item');
  const panel = page.getByRole("complementary", { name: "Code review", exact: true });
  const close = page.getByRole("button", { name: "Close task panel" });
  const code = panel.locator(".sp-review-source");
  const blocks = page.locator(".sp-code");
  // The Team map keeps its selection while automatic previews wait in Files. File utilities live in More file actions.
  const fileAction = async name => {
    const menu = panel.locator("details.sp-reader-actions");
    const trigger = menu.getByLabel("More file actions", { exact: true });
    if (!await menu.evaluate(node => node.open)) await trigger.click();
    await menu.getByRole("button", { name, exact: true }).click();
    if (await menu.evaluate(node => node.open)) await trigger.press("Escape");
  };
  await page.getByRole("tab", { name: "Team", exact: true, selected: true }).waitFor();
  await page.getByRole("tab", { name: /^Files\b/ }).click();
  await panel.waitFor();
  await close.click();
  await panel.waitFor({ state: "detached" });
  assert.equal(await blocks.count(), 3);
  await input.fill("Keep this unsent draft while I review.");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: async value => { window.copiedCode = value; }
  } }));
  await blocks.first().getByRole("button", { name: "Copy code", exact: true }).click();
  assert.equal(await page.evaluate(() => window.copiedCode), source);
  assert.equal(await panel.count(), 0, "Copy must not open review");
  await blocks.first().locator("pre").click();
  await panel.waitFor();
  assert.equal(await code.textContent(), source);
  assert.ok(await panel.locator(".hljs-keyword").count());
  const lineOffset = await panel.evaluate(node => {
    function top(element) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let text; while ((text = walker.nextNode()) && !text.textContent.trim()) { /* first printed character */ }
      const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 1); return range.getBoundingClientRect().top;
    }
    return top(node.querySelector(".sp-review-source code")) - top(node.querySelector(".sp-review-gutter"));
  });
  assert.ok(Math.abs(lineOffset) < 1, "Code must align with its line numbers");
  const left = await page.locator(".sp-panel").boundingBox(), right = await panel.boundingBox();
  assert.ok(right.x >= left.x + left.width - 1 && right.width >= 320, "Review is beside the chat");
  assert.equal(await input.inputValue(), "Keep this unsent draft while I review.");
  await shot("code-review-light.png");
  await panel.getByRole("button", { name: "Copy reviewed code" }).click();
  assert.equal(await page.evaluate(() => window.copiedCode), source);
  await close.click();
  assert.equal(await input.inputValue(), "Keep this unsent draft while I review.");

  // Opening another code block replaces the panel without appending panels.
  await blocks.nth(1).getByRole("button", { name: "Open code review" }).click();
  assert.equal(await code.textContent(), 'print("hello")\n');
  await blocks.nth(2).getByRole("button", { name: "Open code review" }).click();
  assert.equal(await panel.count(), 1);
  assert.equal(await code.textContent(), markup + "\n");
  assert.equal(await code.locator("img,script").count(), 0);
  assert.equal(await page.evaluate(() => window.codeExecuted), undefined);
  await close.press("Escape");
  assert.equal(await panel.count(), 0);

  // The changed-file button uses the run's folder even after the default changes.
  const other = join(temp.path, "other");
  mkdirSync(other); writeFileSync(join(other, "greet.ts"), "WRONG WORKSPACE");
  const changedRoot = await sessionFetch(env, url + "/api/workspace", { method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify({ folder: other }) });
  assert.equal(changedRoot.status, 200);
  await page.getByRole("button", { name: "Review greet.ts", exact: true }).click();
  await panel.getByRole("button", { name: "Current file", exact: true }).click();
  await code.waitFor();
  assert.equal(await code.textContent(), source);
  assert.equal(await panel.locator(".sp-review-notice").count(), 0);
  writeFileSync(join(temp.path, "greet.ts"), source + "// Updated after the run\n");
  await fileAction("Refresh code file");
  await panel.getByText("This file has changed since this run. Showing its current contents.").waitFor();
  assert.equal(await code.textContent(), source + "// Updated after the run\n");

  // Settings preserves both the draft and the open review; theme reaches the code.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  const saved = page.waitForResponse(response => response.url().endsWith("/api/ui-preferences") && response.request().method() === "PATCH");
  await settings.getByRole("button", { name: "Dark", exact: true }).click(); assert.equal((await saved).status(), 200);
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await panel.waitFor();
  assert.equal(await input.inputValue(), "Keep this unsent draft while I review.");
  await shot("code-review-dark.png");
  await close.click();
  await page.getByRole("button", { name: /^Working folder: / }).click();
  await page.getByRole("menuitem", { name: "Show files", exact: true }).click();
  // The folder and document share one Files tab. Choosing a file goes directly to its reader.
  const workspace = page.getByRole("region", { name: "Workspace", exact: true });
  await page.getByRole("tab", { name: "Files", selected: true, exact: true }).waitFor();
  // The row carries the size beside the name now ("long.ts 30 kB"), so an exact name no longer matches it.
  await workspace.getByRole("button", { name: "long.ts" }).click();
  await panel.getByRole("heading", { name: "long.ts", exact: true }).waitFor();
  await workspace.waitFor({ state: "hidden" });
  await panel.getByText("Lines 1–1000 of 1100", { exact: true }).waitFor();
  assert.ok((await code.textContent()).startsWith("export const line1 = 1;"));
  await panel.getByRole("button", { name: "Next lines" }).click();
  await panel.getByText("Lines 1001–1100 of 1100", { exact: true }).waitFor();
  assert.ok((await code.textContent()).startsWith("export const line1001 = 1001;"));
  assert.ok((await panel.locator(".sp-review-gutter").textContent()).startsWith("1001\n"));
  await fileAction("Copy visible lines");
  assert.equal(await page.evaluate(() => window.copiedCode), await code.textContent());
  assert.equal(await panel.getByRole("button", { name: "Next lines" }).isDisabled(), true);
  await panel.getByRole("button", { name: "Previous lines" }).click();
  await panel.getByText("Lines 1–1000 of 1100", { exact: true }).waitFor();

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 740));
  assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth));
  assert.ok(await page.locator(".sp-shell").evaluate(node => node.scrollWidth <= node.clientWidth));
  await shot("code-review-narrow.png");
  await panel.getByRole("button", { name: "Next lines" }).click();
  await panel.getByText("Lines 1001–1100 of 1100", { exact: true }).waitFor();
  writeFileSync(join(temp.path, "long.ts"), "export const shorter = true;\n");
  await fileAction("Refresh code file");
  await panel.getByText("Lines 1–2 of 2", { exact: true }).waitFor();
  assert.equal(await code.textContent(), "export const shorter = true;\n");
  await close.click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 1000));

  // Closing/changing targets aborts a pending file request instead of replacing another snippet.
  let release, entered;
  const waiting = new Promise(resolve => { release = resolve; });
  const requested = new Promise(resolve => { entered = resolve; });
  await page.route("**/api/workspace?file=*", async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), [SESSION_HEADER]: env.SPARK_HTTP_TOKEN } });
    entered(); await waiting; await route.fulfill({ response }).catch(() => {});
  });
  await page.getByRole("button", { name: "Review greet.ts", exact: true }).click();
  await panel.getByRole("button", { name: "Current file", exact: true }).click();
  await requested;
  await panel.getByText("Reading file…", { exact: true }).waitFor();
  await blocks.nth(1).getByRole("button", { name: "Open code review" }).click();
  release(); await page.unrouteAll({ behavior: "wait" });
  assert.equal(await code.textContent(), 'print("hello")\n');

  await page.getByRole("button", { name: "New chat", exact: true }).click();
  assert.equal(await panel.count(), 0);
  await row.click();
  assert.equal(await input.inputValue(), "Keep this unsent draft while I review.");
  // Missing files produce a recoverable error with a functioning close control.
  await page.route("**/api/workspace?file=*", route => route.fulfill({ status: 400, json: { error: "The file was moved or deleted." } }));
  await page.getByRole("button", { name: "Review greet.ts", exact: true }).click();
  await panel.getByRole("button", { name: "Current file", exact: true }).click();
  await panel.getByRole("alert").filter({ hasText: "The file was moved or deleted." }).waitFor();
  await close.click();
  assert.deepEqual(errors, []);
  console.log("Code review: side panel, correct snippets, escaped HTML, copy, close/Escape, draft preservation, pinned workspace, changed-file warning, pagination, late-response cancellation, missing files, dark theme and narrow layout passed.");
} catch (error) {
  console.error({ error: String(error), errors }); throw error;
} finally {
  await stop(); await provider.close(); temp.cleanup();
}
