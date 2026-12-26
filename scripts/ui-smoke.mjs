import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { SESSION_HEADER, sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const playwrightPath = process.env.SPARK_PLAYWRIGHT_MODULE;
if (!playwrightPath) throw new Error("Set SPARK_PLAYWRIGHT_MODULE to the installed playwright/index.mjs path.");
const { _electron } = await import(pathToFileURL(playwrightPath).href);
const temp = tempWorkspace();
let app, server, page;
let serverLog = "";
const errors = [];
const model = await fakeProvider((body, response, _count, req) => {
  if (req.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Harness smoke test" }, finish_reason: "stop" }] }));
  const current = body.messages.findLast(message => message.role === "user")?.content || "";
  if (current.includes("Save profile:")) {
    const previous = body.messages.findLast(message => message.role === "tool" && message.name === "user_profile");
    if (!previous) return reply(response, { calls: [{ name: "user_profile", args: { action: "read" } }] });
    const result = JSON.parse(previous.content);
    if (!result.saved) return reply(response, { calls: [{ name: "user_profile", args: { action: "update", content: result.document.content + "\nCall the user Jana.\n", expected_hash: result.document.sha256 } }] });
    return reply(response, { content: "Saved your name in About you." });
  }
  if (current.includes("Slow task")) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Partial progress preserved" } }] })}\n\n`);
    return;
  }
  // Independent delivery checks now reject the old mock's success after a failed
  // create-only write. The second chat must read the existing file before replacing it.
  const secondChat = current.includes("in another chat");
  if (secondChat && !body.messages.some(message => message.role === "tool" && message.name === "read_file")) {
    return reply(response, { calls: [{ name: "read_file", args: { path: "ui-result.txt" } }] });
  }
  if (!body.messages.some(message => message.role === "tool" && message.name === "write_file")) {
    return reply(response, { calls: [{ name: "write_file", args: {
      path: "ui-result.txt", content: secondChat ? "Second chat verified" : "UI smoke verified", expected_hash: secondChat ? "last_read" : "",
    } }] });
  }
  if (current === "Create ui-result.txt" && !body.messages.some(message => message.role === "tool" && message.name === "memory")) return reply(response, { calls: [{ name: "memory", args: { action: "remember", scope: "global", key: "Interests", value: "Enjoys basketball and building AI projects." } }] });
  return reply(response, { content: secondChat ? "Updated ui-result.txt and verified its contents." : "Created ui-result.txt and verified its contents." });
}, { metadata: true });
smoke: try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const env = { ...process.env, HOSTNAME: "127.0.0.1", PORT: String(port), NODE_ENV: "production",
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), AGENT_WORKSPACE: temp.path, LLAMA_MODEL_DIRS: join(temp.path, "no-models"),
    LLM_ENDPOINTS: "test", LLM_TEST_URL: model.url, LLM_TEST_LABEL: "Test model", LLM_TEST_TYPE: "openai", LLM_TEST_KEY: "", LLM_TEST_MODEL: "",
    LLM_MODEL: "test-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024", SPARK_TEAM_VIEW_ON_TASK: "open", TYPESAFE_ENABLED: "false", X_SEARCH_ENDPOINT: "", REDUCER_ENDPOINT: "", REDUCER_MODEL: "", OLLAMA_LAN_DISCOVERY: "false",
    // 2026-11-12: a model server on this machine gets one request at a time unless its connection says otherwise
    // (lib/models/inferenceAdmission.ts, commit a43e354 of 2026-11-04; docs/reports/LOCAL-INFERENCE-BUDGET-2026-11-04.md).
    // "Slow task" below keeps its response open while another chat completes, so without this the other chat stays at
    // "Waiting for model slot". The fixture stands for a server provisioned for two requests at once, as
    // tests/harness.test.mjs provisions its own for two simultaneous streams.
    LLM_TEST_MAX_CONCURRENT_REQUESTS: "2" };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(name)) delete env[name];
  const url = `http://127.0.0.1:${port}`;
  Object.assign(env, standaloneSession(url).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", chunk => serverLog += chunk); server.stderr.on("data", chunk => serverLog += chunk);
  let ready = false;
  for (let count = 0; count < 100; count++) {
    if (server.exitCode !== null) throw new Error(`UI server exited: ${serverLog}`);
    try { if ((await sessionFetch(env, url)).ok) { ready = true; break; } } catch { /* Startup in progress. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "UI server did not become ready.");
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "electron-profile") };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv, timeout: 30000 });
  page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message));
  page.on("crash", () => errors.push("Renderer crashed"));
  const settingsBounds = await page.getByRole("button", { name: "Settings", exact: true }).boundingBox();
  const modelBounds = await page.getByLabel("Model", { exact: true }).boundingBox();
  assert.ok(settingsBounds.x < modelBounds.x && settingsBounds.y > modelBounds.y + 200);
  const header = page.locator(".sp-topbar");
  // The header keeps the agent, the model and the folder directly accessible. The agents' settings are on the Agents page.
  const options = header.getByLabel("Chat options", { exact: true });
  for (const control of [
    header.getByRole("button", { name: /^Choose bot:/ }), options, header.getByRole("button", { name: "Model", exact: true }),
    page.getByRole("button", { name: "New chat", exact: true })
  ]) {
    assert.equal(await control.isVisible(), true, "the primary bot, options, model and new-chat controls stay visible");
  }
  await options.click();
  const sessionToggle = header.getByRole("button", { name: /^(?:Show|Hide) session panel$/ });
  await sessionToggle.waitFor();
  assert.equal(await header.getByRole("button", { name: "Agent settings", exact: true }).count(), 0, "Chat options hold what belongs to the chat");
  await page.keyboard.press("Escape"); await sessionToggle.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".sp-workspace-location").count(), 0);
  const chip = header.getByRole("button", { name: /^Working folder: / });
  await chip.waitFor(); await chip.click();
  const folderMenu = page.getByRole("menu", { name: "Working folder", exact: true });
  await folderMenu.filter({ hasText: temp.path }).waitFor();
  await page.keyboard.press("Escape"); await folderMenu.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Model", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Choose model", exact: true });
  await picker.getByLabel("Search models").fill("test-model");
  await picker.getByRole("option", { name: "test-model", exact: true }).waitFor();
  await picker.getByLabel("Search models").fill("no-matching-model"); await picker.getByText("No matching models.").waitFor();
  await picker.getByLabel("Search models").fill("test-model");
  await picker.getByLabel("Search models").press("ArrowDown"); await page.keyboard.press("Enter");
  await picker.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("region", { name: "Settings", exact: true });
  // Saving keeps the selected section open. Confirm success before leaving via Done.
  const saveSettings = async () => {
    await dialog.getByRole("button", { name: "Save settings", exact: true }).click();
    await dialog.getByRole("status").filter({ hasText: "Settings saved." }).waitFor();
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  const profileSaved = dialog.locator(".sp-agent-profile").getByRole("status").filter({ hasText: "Saved." });
  const settingsSection = name => dialog.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: new RegExp(`^${name}\\b`) });
  const headingBox = await dialog.getByRole("heading", { name: "Connections", exact: true }).boundingBox();
  const tabsBox = await dialog.getByRole("navigation", { name: "Settings sections" }).boundingBox();
  assert.ok(headingBox.x - (tabsBox.x + tabsBox.width) >= 20, "Settings navigation needs room before the content");
  let downloaded = false, scanFails = false;
  await page.route("**/api/local-models", route => route.fulfill(scanFails ? { status: 500, json: { error: "Could not scan the model folder." } } : { json: {
    models: [{ file: "C:/models/initial.gguf", name: "initial.gguf", bytes: 1024, architecture: "test", trainedContext: 32768, loaded: false },
      ...(downloaded ? [{ file: "C:/models/new-download.gguf", name: "new-download.gguf", bytes: 2048, architecture: "test", trainedContext: 32768, loaded: false }] : [])],
    server: { running: false, ours: false, pid: null, port: 8080, model: null, baseUrl: "http://127.0.0.1:8080/v1", loading: null, error: null }
  } }));
  await page.route("**/api/model-recommendations*", route => route.fulfill({ status: 503, json: { error: "Catalog disabled in this isolated smoke test." } }));
  await dialog.getByRole("button", { name: "Local models", exact: true }).click();
  await dialog.locator(".sp-local-list").waitFor();
  await dialog.getByText("initial.gguf", { exact: true }).waitFor();
  downloaded = true;
  await dialog.getByRole("button", { name: "Refresh local models", exact: true }).click();
  await dialog.getByText("new-download.gguf", { exact: true }).waitFor();
  scanFails = true;
  await dialog.getByRole("button", { name: "Refresh local models", exact: true }).click();
  await dialog.getByRole("alert").filter({ hasText: "Could not scan the model folder." }).waitFor();
  assert.equal(await dialog.getByText("new-download.gguf", { exact: true }).isVisible(), true);
  scanFails = false;
  await dialog.getByRole("button", { name: "Refresh local models", exact: true }).click();
  await dialog.getByRole("alert").waitFor({ state: "hidden" });
  // A status poll that starts while a scan is failing must not hide the scan's error. The page asks the local server
  // for its status every ten seconds, and on the stage of 3.2.0 that poll met the failing Refresh above in both runs of
  // the whole suite: no alert, 62 of 63 (2026-12-17). Here the poll is started on purpose while the scan's answer is
  // held back, so the order is the same on every computer.
  let releaseScan; const scanHeld = new Promise(resolve => { releaseScan = resolve; });
  const holdScan = async route => { await scanHeld; await route.fallback(); };
  await page.route("**/api/local-models", holdScan);
  scanFails = true;
  const scanAsked = page.waitForRequest(request => new URL(request.url()).pathname === "/api/local-models" && !new URL(request.url()).search);
  await dialog.getByRole("button", { name: "Refresh local models", exact: true }).click(); await scanAsked;
  const statusAsked = page.waitForRequest(request => request.url().endsWith("/api/local-models?status=1"));
  await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); }); await statusAsked;
  releaseScan();
  await dialog.getByRole("alert").filter({ hasText: "Could not scan the model folder." }).waitFor();
  assert.equal(await dialog.getByText("new-download.gguf", { exact: true }).isVisible(), true);
  await page.unroute("**/api/local-models", holdScan);
  scanFails = false;
  await dialog.getByRole("button", { name: "Refresh local models", exact: true }).click();
  await dialog.getByRole("alert").waitFor({ state: "hidden" });
  await page.unroute("**/api/local-models");
  if (process.env.SPARK_UI_LOCAL_ONLY === "1") {
    assert.deepEqual(errors, []);
    console.log("Local models: refresh discovers a new download, preserves the list on error and recovers on retry.");
    break smoke;
  }
  await dialog.getByRole("button", { name: "Agent", exact: true }).click();
  assert.equal(await dialog.getByLabel("Context window", { exact: true }).evaluate(node => node.tagName), "SELECT");
  assert.deepEqual(await dialog.getByLabel("Context window", { exact: true }).locator("option").allTextContents(), ["32k", "64k", "128k", "256k", "512k", "1M"]);
  assert.equal(await dialog.getByLabel("Tool rounds per attempt (0 = Auto)", { exact: true }).isVisible(), false);
  assert.equal(await dialog.getByText("Fallback model (optional)").count(), 0);
  await settingsSection("Connections").click();
  await dialog.getByLabel("Add connection", { exact: true }).selectOption("nvidia");
  const nvidia = dialog.getByRole("region", { name: "NVIDIA Inference", exact: true });
  await nvidia.locator("summary").filter({ hasText: "Advanced options" }).click();
  assert.equal(await nvidia.getByLabel("Base URL", { exact: true }).inputValue(), "https://inference-api.nvidia.com/v1");
  assert.equal(await nvidia.getByLabel("Model ID (optional)", { exact: true }).inputValue(), "xai/xai/grok-4.6");
  await nvidia.getByRole("button", { name: "Remove connection" }).click();
  await dialog.locator(".sp-connection-heading").first().click();
  await dialog.getByRole("button", { name: "Test connection", exact: true }).click();
  await dialog.getByText("Connected · 1 models available", { exact: true }).waitFor();
  console.log("UI: NVIDIA preset and connection test passed");
  // Web and X Search now share Search. Jev and its key have their own Answer checks section.
  await settingsSection("Search").click();
  await dialog.getByRole("button", { name: "Use NVIDIA Inference", exact: true }).click();
  assert.equal(await dialog.getByLabel("X Search connection", { exact: true }).inputValue(), "nvidia");
  assert.equal(await dialog.getByLabel("X Search model", { exact: true }).inputValue(), "xai/xai/grok-4.6");
  await dialog.getByLabel("API key for X Search", { exact: true }).fill("ui-nvidia-placeholder");
  await dialog.getByRole("button", { name: "Use NVIDIA Inference", exact: true }).click();
  assert.equal(await dialog.getByLabel("X Search connection", { exact: true }).locator("option").count(), 3, "reusing NVIDIA must not duplicate the connection");
  await settingsSection("Connections").click();
  assert.equal(await dialog.getByRole("region", { name: "NVIDIA Inference", exact: true }).getByLabel("API key", { exact: true }).inputValue(), "ui-nvidia-placeholder");
  await dialog.getByRole("region", { name: "NVIDIA Inference", exact: true }).getByRole("button", { name: "Remove connection" }).click();
  await settingsSection("Search").click();
  assert.equal(await dialog.getByLabel("X Search connection", { exact: true }).inputValue(), "");
  // Use the local mock connection for persistence checks, never contact NVIDIA.
  await dialog.getByLabel("X Search connection", { exact: true }).selectOption("test");
  await dialog.getByLabel("API key for X Search", { exact: true }).fill("ui-x-placeholder");
  await dialog.getByLabel("X Search connection", { exact: true }).selectOption("");
  await dialog.getByLabel("Search provider", { exact: true }).selectOption("google-cse");
  await dialog.getByLabel("Google Search API key", { exact: true }).fill("ui-google-placeholder");
  await dialog.getByLabel("Search engine ID (cx)", { exact: true }).fill("engine:demo");
  await dialog.getByLabel("Search provider", { exact: true }).selectOption("google");
  await dialog.getByLabel("Serper API key", { exact: true }).fill("ui-serper-placeholder");
  await dialog.getByLabel("Search provider", { exact: true }).selectOption("duckduckgo");
  await settingsSection("Answer checks").click();
  await dialog.getByLabel("TypeSafe API key", { exact: true }).fill("ui-placeholder-secret");
  await dialog.getByLabel("Use Jev", { exact: true }).check();
  const output = join(root, "tests/.tmp/ui-artifacts"); mkdirSync(output, { recursive: true });
  // Capture only this test application's own surface, never the desktop.
  const screenshot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "settings.png"), Buffer.from(screenshot, "base64"));
  console.log("UI: settings surface captured");
  await saveSettings();
  console.log("UI: settings saved");
  const saved = await (await sessionFetch(env, `${url}/api/agent-settings`)).json();
  assert.equal(saved.connections.endpoints.find(endpoint => endpoint.id === "test").keyConfigured, true);
  assert.ok(!JSON.stringify(saved).includes("ui-x-placeholder"));
  assert.equal(saved.connections.googleKeyConfigured, true); assert.equal(saved.connections.serperKeyConfigured, true);
  assert.ok(!JSON.stringify(saved).includes("ui-google-placeholder")); assert.ok(!JSON.stringify(saved).includes("ui-serper-placeholder"));
  assert.equal(saved.typeSafeKeyConfigured, true); assert.ok(!JSON.stringify(saved).includes("ui-placeholder-secret"));
  assert.ok(readFileSync(join(temp.path, "config.env"), "utf8").includes("TYPESAFE_API_KEY=ui-placeholder-secret"));
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settingsSection("Answer checks").click();
  assert.equal(await dialog.getByLabel("TypeSafe API key", { exact: true }).inputValue(), "");
  await dialog.getByRole("button", { name: "Remove saved key", exact: true }).click();
  await saveSettings();
  assert.equal((await (await sessionFetch(env, `${url}/api/agent-settings`)).json()).typeSafeKeyConfigured, false);
  console.log("UI: key replacement and removal passed");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await dialog.getByRole("button", { name: "Identity & memory", exact: true }).click();
  await dialog.getByLabel("SOUL.md", { exact: true }).fill("# Spark\nSpeak Czech and finish your work.");
  await dialog.getByRole("button", { name: "Save SOUL.md", exact: true }).click();
  await profileSaved.waitFor();
  await dialog.getByRole("button", { name: "About you", exact: true }).click();
  await dialog.getByLabel("USER.md", { exact: true }).fill("# About the user\n\nPreferred language: Czech.\n");
  await dialog.getByRole("button", { name: "Shared instructions", exact: true }).click();
  assert.equal(await dialog.getByLabel("SOUL.md", { exact: true }).inputValue(), "# Spark\nSpeak Czech and finish your work.");
  await dialog.getByRole("button", { name: "About you", exact: true }).click();
  assert.match(await dialog.getByLabel("USER.md", { exact: true }).inputValue(), /Preferred language: Czech/);
  await dialog.getByRole("button", { name: "Save USER.md", exact: true }).click();
  await profileSaved.waitFor();
  await dialog.getByRole("button", { name: "Memory", exact: true }).click();
  await dialog.getByLabel("Memory topic").fill("Preferred stack"); await dialog.getByLabel("Memory note").fill("Use TypeScript in this project.");
  await dialog.getByRole("button", { name: "Add note", exact: true }).click();
  await dialog.locator(".sp-memory-list").getByText("Use TypeScript in this project.", { exact: true }).waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const memoryShot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "memory.png"), Buffer.from(memoryShot, "base64"));
  await dialog.getByRole("button", { name: "Done", exact: true }).click(); await dialog.waitFor({ state: "hidden" });
  assert.match(readFileSync(join(temp.path, "agent/SOUL.md"), "utf8"), /Speak Czech/);
  assert.match(readFileSync(join(temp.path, "agent/MEMORY.md"), "utf8"), /TypeScript/);
  await page.locator("textarea").fill("Create ui-result.txt");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Created ui-result.txt and verified its contents.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  assert.equal(readFileSync(join(temp.path, "ui-result.txt"), "utf8"), "UI smoke verified");
  // The owner chose the Team map as the first view of each chat with a run.
  await page.getByRole("heading", { name: "Team map", exact: true }).waitFor();
  assert.equal(await page.getByRole("tab", { name: "Team", exact: true }).getAttribute("aria-selected"), "true");
  assert.equal(await page.locator(".sp-tool-activity").count(), 0, "The old activity strip is replaced by the team panel.");
  await page.locator(".sp-receipt > summary").click();
  await page.getByRole("list", { name: "Tool history" }).last().getByText("Writing a file", { exact: true }).waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const activityShot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "activity.png"), Buffer.from(activityShot, "base64"));
  await page.locator(".sp-receipt > summary").click();
  assert.ok(model.requests.some(body => body.stream && JSON.stringify(body.messages).includes("Use TypeScript in this project.")));
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await dialog.getByRole("button", { name: "Identity & memory", exact: true }).click();
  await dialog.getByRole("button", { name: "Memory", exact: true }).click();
  const interests = dialog.locator(".sp-memory-list article").filter({ has: page.getByText("Interests", { exact: true }) });
  await dialog.getByRole("button", { name: "About you", exact: true }).click();
  await dialog.getByLabel("USER.md", { exact: true }).fill("# About the user\n\nPreferred language: Czech.\nKeep explanations brief.\n");
  await dialog.getByRole("button", { name: "Memory", exact: true }).click();
  await interests.getByRole("button", { name: "Copy to About you", exact: true }).click();
  await dialog.getByRole("alert").filter({ hasText: "Save your changes in About you" }).waitFor();
  await dialog.getByRole("button", { name: "About you", exact: true }).click();
  assert.match(await dialog.getByLabel("USER.md", { exact: true }).inputValue(), /Keep explanations brief/);
  await dialog.getByRole("button", { name: "Save USER.md", exact: true }).click();
  await profileSaved.waitFor();
  await dialog.getByRole("button", { name: "Memory", exact: true }).click();
  const source = interests.getByRole("button", { name: "Source chat", exact: true });
  const sourceBox = await source.boundingBox(), dateBox = await interests.locator("time").boundingBox();
  assert.ok(sourceBox.x - (dateBox.x + dateBox.width) >= 10, "Source chat must be spaced from its date");
  assert.ok(await interests.locator(".sp-memory-actions").evaluate(node => parseFloat(getComputedStyle(node).gap) >= 8));
  await interests.getByRole("button", { name: "Copy to About you", exact: true }).click();
  await interests.getByRole("button", { name: "Copied to About you", exact: true }).waitFor();
  assert.equal(await interests.getByRole("button", { name: "Copied to About you", exact: true }).isDisabled(), true);
  await source.waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const notesShot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "memory-notes.png"), Buffer.from(notesShot, "base64"));
  await dialog.getByRole("button", { name: "About you", exact: true }).click();
  const copiedProfile = await dialog.getByLabel("USER.md", { exact: true }).inputValue();
  assert.match(copiedProfile, /Preferred language: Czech/); assert.match(copiedProfile, /Enjoys basketball/);
  assert.match(copiedProfile, /Keep explanations brief/);
  assert.equal(copiedProfile.split("Enjoys basketball").length, 2);
  await dialog.getByRole("button", { name: "Task history", exact: true }).click();
  await dialog.locator(".sp-journal-entry").waitFor();
  await dialog.getByLabel("Search chat history").fill("verified"); await dialog.getByRole("button", { name: "Search history", exact: true }).click();
  await dialog.locator(".sp-history-hit").first().waitFor();
  await dialog.getByRole("button", { name: "Done", exact: true }).click(); await dialog.waitFor({ state: "hidden" });
  await page.locator("summary").filter({ hasText: "Run details" }).click();
  // 2026-11-12: the link was "Download full run record" until commit 4564d36 of 2026-11-02 named it for what the file
  // is for (app/RunReceiptView.tsx); docs/TESTING.md and docs/releases/TESTING-2.6.0.md call it by the same name.
  await page.getByRole("link", { name: "Download diagnostic run record", exact: true }).waitFor();
  console.log("UI: file action and receipt passed");
  const firstId = (await (await sessionFetch(env, `${url}/api/conversations`)).json()).conversations[0].id;
  const firstRow = page.locator(`[data-conversation-id="${firstId}"]`);
  // The requested history readability update enlarged chat labels from 13px to 14px
  // and added a visible marker to the selected chat. Check both after renaming.
  await firstRow.getByRole("button", { name: /^Actions for / }).click();
  await firstRow.getByRole("button", { name: /^Rename / }).click();
  await page.getByLabel("Chat name", { exact: true }).fill("Research notes and personal agent setup");
  await page.getByRole("button", { name: "Save chat name", exact: true }).click();
  await firstRow.getByText("Research notes and personal agent setup", { exact: true }).waitFor();
  const chatLabel = firstRow.locator(".sp-rail-item");
  assert.equal(await chatLabel.evaluate(node => getComputedStyle(node).fontSize), "14px");
  assert.equal(await chatLabel.getAttribute("aria-current"), "page");
  assert.equal(await chatLabel.evaluate(node => getComputedStyle(node, "::before").width), "3px");
  await firstRow.getByRole("button", { name: "Actions for Research notes and personal agent setup", exact: true }).click();
  await firstRow.getByRole("button", { name: /^Rename / }).click();
  await page.getByLabel("Chat name", { exact: true }).fill("Do not save this"); await page.getByLabel("Chat name", { exact: true }).press("Escape");
  assert.equal((await (await sessionFetch(env, `${url}/api/conversations/${firstId}`)).json()).conversation.title, "Research notes and personal agent setup");
  // Jev outcomes of a stored run (step R), from a response fixture that leaves the database unchanged. Favorable judgments on
  // excerpts complete the run as "Jev: not verified": a badge with its reason in Run details, no review banner and no Continue. A run
  // stored needs_review for that review before step R reads the same and keeps its Continue. An abstention leaning toward a
  // problem (the request fit unclear at 0.35, 65 % against it) needs review, with a banner naming where it leans: a receipt
  // with probabilities only stored no lean margin, so it reads at step R's 0.60 as it ended, not at today's 0.70.
  const partialTip = "Favorable judgments on excerpts; the complete evidence was not checked.";
  const leanReason = "Jev could not decide, but leans toward a problem: Addresses your request (leaning Flagged).";
  let fixture = "partial";
  // 2026-12-19: maxRetries, for the reason scripts/ui-design.mjs gives where it routes the same request (2026-11-12):
  // this fetch is the check's own, from Node, over a connection Playwright keeps open between the openings of the chat,
  // and the server closes an idle one 6 s after its last answer. "route.fetch: read ECONNRESET" at this line ended the
  // check in two of its four runs of 2026-12-19, both of them whole runs of the suite. One retry, of that error only,
  // as a browser repeats a GET whose idle connection the server had just closed. No connection of the app's is involved.
  await page.route(`**/api/conversations/${firstId}`, async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), [SESSION_HEADER]: env.SPARK_HTTP_TOKEN }, maxRetries: 1 }), value = await response.json();
    const run = value.runs[0], receipt = JSON.parse(run.receipt);
    receipt.semanticReview = { status: "uncertain", coverage: "excerpted", probabilities: { addresses_request: fixture === "leaning" ? .35 : .98, unsupported_completion: .02 }, model: "jev-fixture", ms: 1, detail: "Jev saw excerpted evidence.", inputHash: "fixture", usage: null };
    // As the server stores each run: no error when completed, the review's reason when it needs review.
    [run.status, run.error] = { partial: ["completed", ""], stored: ["needs_review", "Jev saw excerpted evidence."], leaning: ["needs_review", leanReason] }[fixture];
    run.receipt = JSON.stringify(receipt);
    await route.fulfill({ json: value });
  });
  // A review's reason is never repeated as an error line.
  // 2026-11-12: Run details builds what is inside it (the badge's reason, the steps, an error line) only while it is open
  // and releases it on collapse, so that a long run's rows are not kept in the page (app/RunReceiptView.tsx, commit
  // 5aecc14 of 2026-11-05). Closed, the reason and an error line are absent, not hidden, so counting them in the DOM no
  // longer works whatever the details' state: both are read after the details are opened. The badge, the banner and
  // Continue are outside the details and are counted as before.
  const badge = page.locator(".sp-receipt > summary .sp-review-note"), outcome = page.locator(".sp-run-outcome");
  const openReceipt = async () => {
    const details = page.locator("details.sp-receipt").last();
    if (await details.getAttribute("open") === null) await details.locator(":scope > summary").click();
    await details.locator(".sp-review-reason").waitFor();
  };
  const reviewState = async () => { await openReceipt(); return [await badge.getAttribute("data-tone"), await page.locator(".sp-receipt .sp-review-reason").textContent(), await outcome.count(), await page.locator(".sp-run-result .sp-continue").count(), await page.locator(".sp-run-error-detail").count()]; };
  await firstRow.locator(".sp-rail-item").click(); await badge.filter({ hasText: "Jev: not verified" }).waitFor();
  // 2026-11-12: this expected no banner at all on the completed run. A completed run that changed files and recorded no
  // acceptance check results now says so in a neutral notice, "Finished · output not verified" (runNotice in
  // lib/review/reviewPresentation.ts, since 84d6c2c of 2026-11-05; docs/HARNESS.md), and this run wrote ui-result.txt
  // without a check, so it carries that notice whatever Jev said. What the line is about is unchanged: Jev's abstention
  // adds no banner of its own (no "Review needed") and no Continue, so that neutral notice is the only one.
  assert.deepEqual(await reviewState(), ["unverified", partialTip, 1, 0, 0], "completed: the badge with its reason, no review banner, no Continue");
  assert.deepEqual([await outcome.getAttribute("data-tone"), await outcome.locator("strong").innerText()], ["neutral", "Finished · output not verified"], "the only banner says the file was not checked; it is not a review banner");
  fixture = "leaning"; await firstRow.locator(".sp-rail-item").click(); await badge.filter({ hasText: "Jev: possible concern" }).waitFor();
  assert.deepEqual(await reviewState(), ["warning", "Leans toward a problem: Addresses your request (leaning Flagged). Some inputs were shortened or omitted. Check the answer before relying on it.", 1, 1, 0]);
  assert.deepEqual([await outcome.getAttribute("data-tone"), await outcome.locator("strong").innerText()], ["warning", "Review needed"]);
  await outcome.getByText(leanReason, { exact: false }).waitFor();
  fixture = "stored"; await firstRow.locator(".sp-rail-item").click(); await badge.filter({ hasText: "Jev: not verified" }).waitFor();
  assert.deepEqual(await reviewState(), ["unverified", partialTip, 0, 1, 0], "stored needs_review before step R: the same badge, no banner, Continue kept");
  await page.unroute(`**/api/conversations/${firstId}`); await firstRow.locator(".sp-rail-item").click();
  await page.getByRole("button", { name: /^Working folder: / }).click();
  await page.getByRole("menuitem", { name: "Show files", exact: true }).click();
  // Files and the reader now share the task panel. Check the full path before the reader takes its place.
  const explorer = page.getByRole("tabpanel").getByRole("region", { name: "Workspace", exact: true });
  await explorer.locator("footer details summary").click();
  assert.ok((await explorer.locator("footer details p").first().innerText()).includes(temp.path));
  // Each row carries its size now, so its text is the file name and its size, and an exact name
  // matches nothing. Filtering on the name keeps it off another file without pinning a size that changes.
  await explorer.getByRole("button").filter({ hasText: "ui-result.txt" }).click();
  const review = page.getByRole("complementary", { name: "Code review", exact: true });
  await review.getByRole("region", { name: "Code content", exact: true }).locator("pre code").filter({ hasText: "UI smoke verified" }).waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const workspaceShot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "workspace.png"), Buffer.from(workspaceShot, "base64"));
  await page.getByRole("button", { name: "Close task panel", exact: true }).click();
  await review.waitFor({ state: "hidden" });
  await page.locator("textarea").fill("Slow task"); await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Partial progress preserved", { exact: true }).waitFor();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  assert.ok((await (await sessionFetch(env, `${url}/api/conversations/${firstId}`)).json()).runs.some(run => run.status === "running"));
  await page.locator("textarea").fill("Update ui-result.txt in another chat");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Updated ui-result.txt and verified its contents.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  assert.equal(readFileSync(join(temp.path, "ui-result.txt"), "utf8"), "Second chat verified");
  assert.equal(await page.getByText("Partial progress preserved", { exact: true }).count(), 0);
  await page.locator(`[data-conversation-id="${firstId}"] .sp-rail-item`).click();
  await page.getByText("Partial progress preserved", { exact: true }).waitFor();
  console.log("UI: background run survives New chat while another agent completes; reopening restores it");
  await page.getByRole("button", { name: "Stop agent", exact: true }).click();
  await page.locator(".sp-run-outcome").last().waitFor();
  await page.locator(".sp-receipt").last().locator(":scope > summary").click();
  await page.getByRole("button", { name: "Continue task", exact: true }).waitFor();
  console.log("UI: Stop passed");
  await page.reload(); await page.locator(`[data-conversation-id="${firstId}"] .sp-rail-item`).click();
  await page.getByText("Partial progress preserved", { exact: true }).waitFor();
  await page.locator(".sp-receipt").last().locator(":scope > summary").click();
  await page.getByRole("button", { name: "Continue task", exact: true }).waitFor();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await page.locator("textarea").fill("Save profile: Call me Jana and save that in About you.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Saved your name in About you.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await dialog.getByRole("button", { name: "Identity & memory", exact: true }).click();
  await dialog.getByRole("button", { name: "About you", exact: true }).click();
  assert.match(await dialog.getByLabel("USER.md", { exact: true }).inputValue(), /Call the user Jana/);
  assert.match(await dialog.getByLabel("USER.md", { exact: true }).inputValue(), /Enjoys basketball/);
  await dialog.getByRole("button", { name: "Done", exact: true }).click(); await dialog.waitFor({ state: "hidden" });
  console.log("UI: agent profile writes are visible in About you; X key is editable in research settings");
  assert.deepEqual(errors, []);
  await page.getByRole("button", { name: "Model", exact: true }).click();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const modelShot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "models.png"), Buffer.from(modelShot, "base64"));
  console.log(JSON.stringify({ passed: true, checks: ["settings + memory spacing", "searchable model picker + keyboard", "context presets", "local models in Settings", "NVIDIA Inference + direct X key", "connection test", "Google API + Serper settings", "key save/remove", "secret omitted on read", "soul + memory save and use", "agent writes About you + copy old notes", "automatic journal + history search", "tool activity history", "chat rename", "Jev not verified + possible concern display", "file action", "workspace path + preview", "receipt", "background chats", "Stop", "reload recovery"], screenshot: join(output, "memory-notes.png") }));
} catch (error) {
  console.error(JSON.stringify({ error: String(error), errors, dom: page ? (await page.locator("body").innerText({ timeout: 1000 }).catch(() => "")).slice(-7000) : "", serverLog: serverLog.slice(-4000) }));
  throw error;
} finally {
  if (app) await app.close();
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await model.close(); temp.cleanup();
}
