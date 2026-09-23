import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { fakeProvider, reply, tempWorkspace } from "../tests/helpers.mjs";
import { SESSION_HEADER, sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";
import { checkSidebarResize } from "../tests/sidebar-resize.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const errors = [], usedPorts = new Set();
let app, server, page, url, modelAvailable = true;
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: ["qwen3.6:27b", ...(modelAvailable ? ["xai/xai/grok-4.6"] : [])].map(id => ({ id })) }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Session test" }, finish_reason: "stop" }] }));
  return reply(response, { content: "Keep the agent's context organized in three places:\n\n- **About you** — your background and communication preferences.\n- **Memory** — useful project facts and reusable notes.\n- **Workspace** — the files the agent is working on.\n\nOpen Settings to edit the profile, or browse the workspace in the sidebar. Original notes keep their source chat." });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1",
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
  LLM_ENDPOINTS: "test,nvidia,offline", LLM_NVIDIA_URL: provider.url, LLM_NVIDIA_TYPE: "openai", LLM_NVIDIA_LABEL: "NVIDIA Inference", LLM_OFFLINE_URL: "http://127.0.0.1:1/v1", LLM_OFFLINE_LABEL: "Local (llama.cpp)", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Ollama · Local network", LLM_TEST_TYPE: "openai",
  LLM_TEST_MODEL: "", LLM_MODEL: "qwen3.6:27b", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false",
  REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];

async function start() {
  let port;
  do {
    const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
    port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  } while (usedPorts.has(port));
  usedPorts.add(port); url = `http://127.0.0.1:${port}`; Object.assign(env, standaloneSession(url).env);
  let log = "", ready = false;
  server = spawn(process.execPath, [join(root, process.env.SPARK_BUILD_DIR || ".next", "standalone/server.js")], {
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
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], env: electronEnv });
  page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("Ollama · Local network"));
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
async function preferences() { return (await (await sessionFetch(env, url + "/api/ui-preferences")).json()).preferences; }
async function saveAction(action) {
  const saved = page.waitForResponse(response => response.url().endsWith("/api/ui-preferences") && response.request().method() === "PATCH");
  await action(); assert.equal((await saved).status(), 200);
}
try {
  await start(); await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 820));
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Help me organize my agent workspace.");
  await page.getByRole("button", { name: "Send message" }).click();
  await page.locator(".sp-reply").filter({ hasText: "Original notes keep their source chat." }).waitFor();
  await page.waitForFunction(() => !document.querySelector("textarea.sp-input").disabled);
  await checkSidebarResize({ page, app, preferences, saveAction, shot });
  const chat = (await (await sessionFetch(env, url + "/api/conversations")).json()).conversations[0];
  let failure = false;
  await page.route("**/api/conversations/" + chat.id, async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), [SESSION_HEADER]: env.SPARK_HTTP_TOKEN } }), data = await response.json(), run = data.runs[0], receipt = JSON.parse(run.receipt);
    run.status = failure ? "failed" : "needs_review"; run.error = failure ? "Test provider disconnected." : "The review was inconclusive.";
    receipt.semanticReview = { status: "uncertain", coverage: "complete", probabilities: { addresses_request: .5, unsupported_completion: .15 }, detail: "Jev could not verify this result.", model: "fixture", ms: 1, inputHash: "fixture", usage: null };
    run.receipt = JSON.stringify(receipt);
    data.messages.find(message => message.role === "assistant").toolCalls = [{ id: "review-fixture", name: "review_answer", state: "error", detail: "Review unavailable" }];
    await route.fulfill({ json: data });
  });
  const row = page.locator('[data-conversation-id="' + chat.id + '"] .sp-rail-item');
  await row.click(); await page.locator('.sp-run-outcome[data-tone="warning"]').waitFor();
  assert.equal(await page.locator(".sp-run-outcome").count(), 1);
  assert.equal(await page.getByText("Failed", { exact: true }).count(), 0);
  assert.equal(await page.locator(".sp-receipt[open]").count(), 0);
  assert.equal(await page.locator(".sp-page-title").evaluate(node => getComputedStyle(node).fontSize), "13px");
  await shot("design-light.png");
  await page.getByRole("button", { name: "View details" }).click();
  await page.getByText("The review was inconclusive.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Hide details" }).click();
  failure = true; await row.click(); await page.locator('.sp-run-outcome[data-tone="error"]').waitFor();
  assert.equal(await page.locator(".sp-run-outcome").count(), 1);
  assert.equal(await page.locator(".sp-error").count(), 0);
  failure = false; await row.click(); await page.locator('.sp-run-outcome[data-tone="warning"]').waitFor();

  assert.equal(await page.locator(".sp-connected, .sp-tools").count(), 0);
  await input.fill("Draft stays here while I edit Settings.");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.locator(".sp-connection-heading").first().waitFor();
  assert.equal(await settings.locator(".sp-connection-editor").count(), 0);
  await settings.locator(".sp-connection-heading").first().click();
  await settings.getByLabel("Name", { exact: true }).fill("My local models");
  await settings.locator(".sp-connection-heading").nth(1).click();
  assert.equal(await settings.locator(".sp-connection-editor").count(), 1);
  await settings.locator(".sp-connection-heading").first().click();
  assert.equal(await settings.getByLabel("Name", { exact: true }).inputValue(), "My local models");
  assert.equal(await settings.getByLabel("Base URL", { exact: true }).isVisible(), false);
  assert.equal(await settings.getByRole("button", { name: "Save settings", exact: true }).isVisible(), true);
  await shot("design-settings.png");
  // Opening the model picker while Settings is open remains possible.
  await page.getByRole("button", { name: "Model", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Choose model" });
  const groupNames = await picker.getByRole("group").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")));
  assert.equal(groupNames.at(-1), "Local (llama.cpp)");
  assert.equal(await picker.getByRole("option").count(), 0);
  await picker.getByLabel("Search models").fill("grok");
  await saveAction(() => picker.getByRole("button", { name: "Pin xai/xai/grok-4.6 on NVIDIA Inference", exact: true }).click());
  await saveAction(() => picker.getByRole("button", { name: "Pin xai/xai/grok-4.6 on Ollama · Local network", exact: true }).click());
  assert.equal((await preferences()).pinnedModels.length, 2, "pins identify a connection and model together");
  await picker.getByLabel("Search models").fill("");
  assert.equal(await picker.getByRole("listbox", { name: "Pinned models", exact: true }).getByRole("option").count(), 2);
  await shot("design-models.png");
  await saveAction(() => picker.getByRole("button", { name: "Unpin xai/xai/grok-4.6 on Ollama · Local network", exact: true }).click());
  await picker.getByLabel("Search models").press("Escape");
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await saveAction(() => settings.getByRole("button", { name: "Dark", exact: true }).click());
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  assert.match(await (await sessionFetch(env, url)).text(), /data-theme="dark"/, "the first HTML render already has the saved theme");
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  assert.equal(await input.inputValue(), "Draft stays here while I edit Settings.");
  await input.fill(""); await shot("design-dark.png");
  await page.reload();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  assert.equal((await preferences()).pinnedModels.length, 1);
  await page.getByRole("button", { name: "Model", exact: true }).click();
  await picker.getByRole("listbox", { name: "Pinned models", exact: true }).getByRole("option").waitFor();
  await picker.getByRole("listbox", { name: "Pinned models", exact: true }).getByRole("option").click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await saveAction(() => settings.getByRole("button", { name: "System", exact: true }).click());
  await page.emulateMedia({ colorScheme: "dark" });
  assert.equal(await page.locator("html").evaluate(node => getComputedStyle(node).colorScheme), "dark");
  await page.emulateMedia({ colorScheme: "light" });
  assert.equal(await page.locator("html").evaluate(node => getComputedStyle(node).colorScheme), "light");
  await saveAction(() => settings.getByRole("button", { name: "Light", exact: true }).click());
  await settings.getByRole("button", { name: "Connections", exact: true }).click();
  await settings.locator(".sp-connection-heading").nth(1).click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 740));
  assert.ok(await settings.locator(".sp-settings-card").evaluate(node => node.scrollWidth <= node.clientWidth));
  await shot("design-narrow.png");
  assert.deepEqual(errors, []);
  console.log("Design: light/dark/system appearance, persisted pins per connection, collapsed settings with retained edits, hidden capability strip, isolated warning/error states, draft preservation and narrow layout passed. App-only screenshots saved.");
} catch (error) {
  console.error({ error: String(error), errors }); throw error;
} finally {
  await stop(); await provider.close(); temp.cleanup();
}
