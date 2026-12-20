// Opt-in actual packaged desktop + actual local inference. No response stubs,
// seeded assistant/tool history, installed profile, or cloud fallback.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { input, checker, prompt } from "./live-code-fixture.mjs";

if (!process.argv.includes("--run")) { console.log("Prepared only. Wait for package/runtime coordination, then use --run --exe <packaged executable>."); process.exit(0); }
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const argument = name => { const index = process.argv.indexOf(name); return index >= 0 ? process.argv[index + 1] : undefined; };
const executable = realpathSync(resolve(argument("--exe") || join(root, "dist/win-unpacked/Relay AI.exe")));
const bundle = dirname(executable);
assert.ok(existsSync(join(bundle, "resources", "app.asar")) || existsSync(join(bundle, "resources", "app", "package.json")), "Expected a built desktop package");
assert.ok(process.env.SPARK_PLAYWRIGHT_MODULE, "Set SPARK_PLAYWRIGHT_MODULE to the existing automation runtime");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const endpoint = (process.env.SPARK_SMOKE_ENDPOINT || "http://127.0.0.1:18345/v1").replace(/\/$/, "");
assert.ok(new URL(endpoint).protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoint).hostname), "Only the coordinated loopback model is allowed");
const modelResponse = await fetch(endpoint + "/models", { redirect: "error", signal: AbortSignal.timeout(5000) });
assert.equal(modelResponse.status, 200);
const model = (await modelResponse.json()).data?.[0]?.id; assert.ok(typeof model === "string" && model.length, "Actual local runtime must expose its loaded model");
const output = join(root, "tests/.tmp", `packaged-live-code-${Date.now()}`), profile = join(output, "profile"), workspace = join(output, "workspace");
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
writeFileSync(join(workspace, "orders.json"), JSON.stringify(input, null, 2)); writeFileSync(join(workspace, "verify.mjs"), checker);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const fixtureHashes = Object.fromEntries(["orders.json", "verify.mjs"].map(name => [name, hash(readFileSync(join(workspace, name)))]));
const isolated = mkdtempSync(join(tmpdir(), "spark-packaged-live-code-")), copiedBundle = join(isolated, basename(bundle));
const proof = { passed: false, realModel: true, mockedResponses: false, model, endpoint, output, profile, workspace,
  installedProfileUsed: false, bundleCopiedOutsideCheckout: true, fixtures: fixtureHashes, originalAssertions: 8,
  configuration: { contextTokens: 32768, maxOutputTokens: 4096, maxRounds: 12, maxRunSeconds: 360, thinking: false, gpuDisabled: process.platform !== "linux" },
  limitation: "This is a bounded coding task; it does not turn the previous large stress/Continue failure into a pass." };
let app, page, conversationId, runId, diagnostics = "";
const errors = [], started = Date.now();
const appFetch = async (path, options = {}) => page.evaluate(async ({ path, options }) => {
  const response = await fetch(path, { ...options, redirect: "error" });
  const text = await response.text();
  return { status: response.status, text, data: text ? JSON.parse(text) : null };
}, { path, options });
const capture = async filename => {
  if (process.platform === "linux") {
    // Native Wayland windows must stay mapped to produce compositor frames.
    writeFileSync(join(output, filename), await page.screenshot({ timeout: 15000 }));
    return;
  }
  // Hidden Chromium can return its previous compositor frame immediately after
  // toggling details. Force a paint, then capture the settled visible content.
  await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
  await page.waitForTimeout(150);
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, filename), Buffer.from(png, "base64"));
};
const independentCheck = env => new Promise(resolveResult => {
  const child = spawn(process.execPath, ["verify.mjs"], { cwd: workspace, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 30000 });
  let stdout = "", stderr = "", error;
  child.stdout.on("data", value => { stdout = (stdout + value).slice(-8000); }); child.stderr.on("data", value => { stderr = (stderr + value).slice(-8000); });
  child.on("error", value => { error = value.message; });
  child.on("close", (code, signal) => resolveResult({ code, signal, stdout, stderr, ...(error ? { error } : {}) }));
});

try {
  cpSync(bundle, copiedBundle, { recursive: true, dereference: true });
  assert.ok(!realpathSync(copiedBundle).toLowerCase().startsWith(realpathSync(root).toLowerCase() + sep), "Package must run outside the checkout");
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(?:LLM_|LLAMA_|TYPESAFE_|AGENT_|SPARK_|OLLAMA_|X_SEARCH_|IMAGE_GENERATOR_|SEARCH_|REDUCER_)|KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_PATH;
  Object.assign(env, { NODE_ENV: "production", SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, "spark-chat.db"), SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace,
    LLM_ENDPOINTS: "live", LLM_LIVE_URL: endpoint, LLM_LIVE_TYPE: "openai", LLM_LIVE_LABEL: "Actual local packaged coding", LLM_LIVE_KEY: "", LLM_MODEL: model,
    LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "4096", LLM_MAX_ROUNDS: "12", AGENT_MAX_RUN_SECONDS: "360", LLM_ENABLE_THINKING: "false", AGENT_AUTO_LEARN: "false",
    OLLAMA_LAN_DISCOVERY: "false", SPARK_MCP_SERVERS: "", TYPESAFE_ENABLED: "false", IMAGE_GENERATOR_ENDPOINT: "", X_SEARCH_ENDPOINT: "", REDUCER_ENDPOINT: "", REDUCER_MODEL: "", LLAMA_MODEL_DIRS: join(output, "no-managed-models") });
  // The test app must never take ownership of the coordinator's model server.
  const probe = createServer(); await new Promise(resolveReady => probe.listen(0, "127.0.0.1", resolveReady)); env.LLAMA_PORT = String(probe.address().port); await new Promise(resolveClosed => probe.close(resolveClosed));
  app = await _electron.launch({ executablePath: join(copiedBundle, relative(bundle, executable)), args: process.platform === "linux" ? [] : ["--disable-gpu"], cwd: isolated, env, timeout: 60000 });
  app.process().stdout?.on("data", value => { diagnostics = (diagnostics + value).slice(-24000); });
  app.process().stderr?.on("data", value => { diagnostics = (diagnostics + value).slice(-24000); });
  await app.evaluate(({ app, BrowserWindow }) => {
    if (process.platform === "linux") {
      const show = window => { window.showInactive(); window.webContents.setBackgroundThrottling(false); };
      BrowserWindow.getAllWindows().forEach(show); app.on("browser-window-created", (_event, window) => show(window));
      return;
    }
    BrowserWindow.prototype.show = function () {}; BrowserWindow.prototype.showInactive = function () {};
    const hide = window => { window.hide(); window.setSkipTaskbar(true); window.webContents.setBackgroundThrottling(false); };
    BrowserWindow.getAllWindows().forEach(hide); app.on("browser-window-created", (_event, window) => hide(window));
  });
  // firstWindow can be the startup splash, which closes as the backend opens
  // the real app. Follow the packaged app's HTTP window instead.
  const windowDeadline = Date.now() + 60000;
  while (!page && Date.now() < windowDeadline) {
    page = app.windows().find(item => !item.isClosed() && item.url().startsWith("http"));
    if (!page) await new Promise(done => setTimeout(done, 100));
  }
  assert.ok(page, "Packaged main window did not open");
  page.setDefaultTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("button", { name: "New chat", exact: true }).waitFor();
  proof.package = await app.evaluate(({ app }) => ({ isPackaged: app.isPackaged, version: app.getVersion(), arch: process.arch, executable: process.execPath }));
  assert.equal(proof.package.isPackaged, true); assert.equal(proof.package.version, JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version);
  assert.equal((await fetch(new URL(page.url()).origin + "/api/conversations")).status, 401, "Unauthenticated requests must be rejected");
  assert.equal((await appFetch("/api/conversations")).data.conversations.length, 0, "Fresh isolated history required");
  const settings = (await appFetch("/api/agent-settings")).data;
  const configured = await appFetch("/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...settings.settings, revision: settings.revision,
    contextTokens: 32768, maxOutputTokens: 4096, maxRounds: 12, maxRunSeconds: 360, approvalMode: "auto", typeSafeEnabled: false, reducerEndpoint: "", reducerModel: "",
    connections: { ...settings.connections, defaultModel: model, ollamaDiscovery: false, endpoints: [{ id: "live", label: "Actual local packaged coding", baseUrl: endpoint, type: "openai", model, apiKey: "" }] } }) });
  assert.equal(configured.status, 200, configured.text);
  const bots = (await appFetch("/api/bots")).data.bots, coder = bots.find(bot => bot.id === "coder"); assert.ok(coder);
  const savedBot = await appFetch("/api/bots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...coder, endpoint: "live", model, handoffs: false, teammates: [] }) });
  assert.equal(savedBot.status, 200, savedBot.text);
  const created = await appFetch("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Packaged actual local coding", bot_id: coder.id }) });
  assert.equal(created.status, 200); conversationId = created.data.conversation.id; proof.conversationId = conversationId;
  const showBotMenu = async () => {
    const trigger = page.getByRole("button", { name: /^Choose bot:/ });
    if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
    return page.getByRole("navigation", { name: "Bots", exact: true });
  };
  await page.reload(); await (await showBotMenu()).getByRole("button", { name: coder.name, exact: true }).click();
  // 2026-12-19, the redesign: a history row has two buttons of its own, the chat itself (.sp-rail-item,
  // app/ChatHistory.tsx:75) and "Actions for <title>" (.rs-more, app/ChatHistory.tsx:83), where the chat was its only
  // one (0e29acb:app/page.tsx:1577; Rename and Delete stood in a span). The chat's button is named, as it was meant.
  await page.locator(`[data-conversation-id="${conversationId}"] > button.sp-rail-item`).click();
  // The immutable fixtures are identical to live-small-code.mjs. Unlike that
  // direct harness probe, the packaged test asks the real model to record the
  // command contract through its actual tool rather than injecting agent_state.
  const instruction = prompt + " Before writing, record a task contract with a command acceptance check for node verify.mjs expecting the text \"passed\":true. Keep this task with the selected bot; no delegation or handoff.";
  const responseReady = page.waitForResponse(response => response.url().endsWith("/api/chat") && response.request().method() === "POST");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(instruction);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  assert.equal((await responseReady).status(), 200);
  let latest, observedLiveOversight = false, observedWorkingBot = false, priorRequests = -1;
  const deadline = Date.now() + 420000;
  while (Date.now() < deadline) {
    const snapshot = await appFetch(`/api/conversations/${conversationId}`); assert.equal(snapshot.status, 200);
    latest = snapshot.data.runs.at(-1);
    if (latest) {
      runId = latest.id; proof.runId = runId;
      const details = page.locator("details.sp-receipt").last();
      if (await details.count() && await details.getAttribute("open") === null) await details.locator("summary").first().click();
      const measured = await appFetch(`/api/runs/${runId}/task`); assert.equal(measured.status, 200);
      if (measured.data.task?.roundsUsed !== priorRequests) {
        priorRequests = measured.data.task?.roundsUsed; console.log(JSON.stringify({ run: latest.status, measuredRequests: priorRequests, elapsedSeconds: Math.round((Date.now() - started) / 1000) }));
      }
      if (latest.status === "running" && !observedLiveOversight && await page.locator('[aria-label="Live task oversight"]').isVisible()) {
        const panel = page.locator('[aria-label="Live task oversight"]');
        observedLiveOversight = true; proof.liveOversightText = await panel.innerText();
        await panel.scrollIntoViewIfNeeded(); await capture("oversight-running.png");
      }
      if (latest.status === "running" && !observedWorkingBot) {
        const menu = await showBotMenu();
        observedWorkingBot = await menu.getByRole("button", { name: coder.name, exact: true }).getByRole("img", { name: "Bot is working", exact: true }).isVisible();
        await page.getByRole("button", { name: "Close team menu", exact: true }).click();
      }
      if (latest.status !== "running") break;
    }
    await page.waitForTimeout(1000);
  }
  assert.ok(latest, "The actual app must create a run");
  proof.outcome = { status: latest.status, error: latest.error, stats: JSON.parse(latest.stats || "null") };
  proof.receipt = JSON.parse(latest.receipt || "null"); proof.liveOversightObserved = observedLiveOversight; proof.workingBotObserved = observedWorkingBot;
  proof.database = await app.evaluate((_electron, id) => {
    const db = globalThis.sparkChatDb; if (!db) throw new Error("Missing actual app database");
    const run = db.prepare("SELECT id,status,endpoint,model FROM runs WHERE id=?").get(id);
    const attempt = db.prepare("SELECT task_id,attempt_no,state FROM task_attempts WHERE run_id=?").get(id);
    const task = attempt ? db.prepare("SELECT owner_bot_id,state,rounds_used,round_limit,action_started,contract_version FROM agent_tasks WHERE id=?").get(attempt.task_id) : null;
    const operations = db.prepare("SELECT tool,state FROM tool_operations WHERE run_id=? ORDER BY started,id").all(id);
    const usage = db.prepare("SELECT purpose,endpoint,model,prompt_tokens,completion_tokens,quality,error FROM task_usage WHERE run_id=? ORDER BY rowid").all(id);
    return { run, attempt, task, operations, usage };
  }, runId);
  proof.fixturesUnchanged = Object.entries(fixtureHashes).every(([name, digest]) => hash(readFileSync(join(workspace, name))) === digest);
  if (proof.fixturesUnchanged && existsSync(join(workspace, "summarize.mjs"))) proof.independent = await independentCheck(env);
  else proof.independent = { skipped: true, reason: "Original fixtures changed or implementation missing; do not execute a rewritten checker." };
  if (latest.status === "completed") {
    await (await showBotMenu()).getByRole("button", { name: coder.name, exact: true }).getByRole("img", { name: "Bot completed its latest task", exact: true }).waitFor({ timeout: 15000 });
    proof.completedBotObserved = true;
    await page.getByRole("button", { name: "Close team menu", exact: true }).click();
  }
  const finalPanel = page.locator('[aria-label="Live task oversight"]');
  if (await finalPanel.isVisible()) { proof.finalOversightText = await finalPanel.innerText(); await finalPanel.scrollIntoViewIfNeeded(); }
  await capture("oversight-final.png");
  assert.equal(latest.status, "completed", latest.error); assert.equal(proof.fixturesUnchanged, true);
  assert.equal(proof.independent.code, 0, JSON.stringify(proof.independent)); assert.match(proof.independent.stdout, /"passed":true,"checks":8/);
  assert.equal(proof.receipt?.verification?.passed, true, "The actual app must record verification");
  assert.ok(proof.receipt?.contract?.checks.some(check => check.kind === "command" && check.target === "node verify.mjs"), "Original independent checker must remain part of acceptance");
  assert.equal(proof.database.task.owner_bot_id, coder.id); assert.equal(proof.database.attempt.state, "completed");
  assert.ok(proof.database.task.rounds_used > 0 && proof.database.task.rounds_used <= proof.database.task.round_limit);
  assert.equal(proof.database.usage.length, proof.database.task.rounds_used);
  assert.ok(proof.database.usage.every(row => row.endpoint === "live" && row.model === model));
  assert.ok(proof.database.operations.some(row => ["write_file", "edit_file"].includes(row.tool) && row.state === "completed"));
  assert.ok(proof.database.operations.every(row => !["executing", "outcome_unknown"].includes(row.state)));
  assert.equal(observedLiveOversight, true); assert.equal(observedWorkingBot, true); assert.equal(proof.completedBotObserved, true); assert.deepEqual(errors, []); proof.passed = true;
  console.log(`PASS: actual packaged ${proof.package.version} ${proof.package.arch}, ${model}, original eight assertions, persisted task/usage/operations, live oversight. Evidence: ${output}`);
} catch (error) { proof.error = error instanceof Error ? error.message : String(error); process.exitCode = 1; console.error(proof.error); }
finally {
  if (app) {
    if (runId && page) try { await appFetch(`/api/runs/${runId}/stop`, { method: "POST" }); } catch { /* Test-owned app close still cancels remaining work. */ }
    await app.close();
  }
  proof.elapsedSeconds = Math.round((Date.now() - started) / 1000); proof.pageErrors = errors;
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2)); writeFileSync(join(output, "diagnostics.log"), diagnostics);
  const resolved = realpathSync(isolated), base = realpathSync(tmpdir());
  assert.ok(resolved.startsWith(base + sep) && basename(resolved).startsWith("spark-packaged-live-code-"), "Unsafe package cleanup target");
  rmSync(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
