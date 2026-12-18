import assert from "node:assert/strict";
import { createServer } from "node:net";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appWindow, buildDirectory, fakeProvider, jevAnswers, reply, launchFolder } from "../tests/helpers.mjs";

/** A coding worker's real browser in electron/main.js (not the browserless ui-shell).
 * Isolated source checkout/profile/workspace, loopback mock models and mock Jev.
 * The worker creates HTML, opens it, types/clicks using observed refs and reopens
 * it to verify localStorage. The parent reads the source and runs its own checks.
 * No browser CLI, live provider, external page or desktop capture is involved.
 * SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=<fresh build> node scripts/ui-coding-browser.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  assert.equal(existsSync(join(root, file)), false, `Use an isolated source checkout without ${file}.`);
}
assert.ok(process.env.SPARK_PLAYWRIGHT_MODULE, "Set SPARK_PLAYWRIGHT_MODULE.");
assert.ok(process.env.SPARK_BUILD_DIR, "Select the fresh built and bundled production server.");
const output = join(root, "tests/.tmp", `ui-coding-browser-${Date.now()}`);
const workspace = join(output, "workspace"), profile = join(output, "profile");
mkdirSync(workspace, { recursive: true }); mkdirSync(profile, { recursive: true });
const html = `<!doctype html><html><head><title>Coding browser fixture</title></head><body>
<h1>My tasks</h1><label for="task">Task name</label><input id="task"><button id="add">Add task</button>
<p id="status"></p><ul id="items"></ul>
<script>
const tasks = JSON.parse(localStorage.getItem('coding-browser-tasks') || '[]');
const input = document.getElementById('task');
function render() { document.getElementById('items').replaceChildren(...tasks.map(task => { const row = document.createElement('li'); row.textContent = task; return row; })); document.getElementById('status').textContent = 'Tasks: ' + tasks.length; }
document.getElementById('add').onclick = () => { if (!input.value.trim()) return; tasks.push(input.value.trim()); localStorage.setItem('coding-browser-tasks', JSON.stringify(tasks)); input.value = ''; render(); };
render();
</script></body></html>\n`;
// A real source syntax check; interaction and persistence are tested in Chromium below.
writeFileSync(join(workspace, "check.cjs"), "const fs = require('node:fs'); const vm = require('node:vm'); const assert = require('node:assert/strict'); const html = fs.readFileSync('tasks.html', 'utf8'); const script = html.match(/<script>([\\s\\S]*?)<\\/script>/); assert.ok(script); new vm.Script(script[1]);\n");
const bot = (id, name, model, description) => ({ id, name, model, description, avatar: name[0], color: "#a78bfa",
  instructions: "Use the task's original checks and the built-in browser for real page interaction.", endpoint: "test", handoffs: true,
  teammates: ["spark", "coder"].filter(value => value !== id) });
const team = [bot("spark", "Spark fixture", "main-model", "Coordinates specialists and independently reviews software."),
  bot("coder", "Mia fixture", "worker-model", "Builds applications and tests their behavior in the browser.")];
const seed = new DatabaseSync(join(profile, "spark-chat.db"));
seed.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
seed.prepare("INSERT INTO settings(key,value) VALUES('bot_profiles',?)").run(JSON.stringify(team));
seed.close();
// 2026-11-12: the contract as set_task_contract takes it since efe5ef3 of 2026-11-10 (docs/HARNESS.md, section 3):
// requirements with their kind and their own checks. The old acceptance and checks lists are refused with
// "set_task_contract.requirements is required", and without a contract no worker starts. A behavior is proven only
// by a check that uses the page (section 4), so each of the two has a browser check with the steps the worker tries.
// A coding coordinator may not author a command check (contractToolDefinitions(false) in
// lib/review/taskContractTools.ts), so the syntax check is the workspace's own project test, which the harness
// discovers and runs with every verification (section 9); the receipt is asked for its result below.
writeFileSync(join(workspace, "package.json"), JSON.stringify({ private: true, scripts: { test: "node check.cjs" } }));
const addTask = [{ action: "fill", selector: "#task", value: "Buy milk" }, { action: "click", selector: "#add" }];
const contract = { objective: "Create and test a persistent task list", requirements: [
  { requirement: "Adding a named task changes the page", kind: "behavior", checks: [
    { kind: "file_exists", target: "tasks.html", description: "The application exists" },
    { kind: "browser", target: "tasks.html", description: "A named task appears in the list", steps: addTask,
      assertion: "text_contains", selector: "#items", expected: "Buy milk" }] },
  { requirement: "Saved tasks survive reopening the page", kind: "behavior", checks: [
    { kind: "browser", target: "tasks.html", description: "The task is still counted after the page is loaded again", steps: [...addTask, { action: "reload" }],
      assertion: "text_contains", selector: "#status", expected: "Tasks: 1" }] }] };
let releaseBrowser;
const browserGate = new Promise(resolve => { releaseBrowser = resolve; });
const observations = [], calls = [], errors = [], providerErrors = [], routes = [], browserQueries = [];
let mainRound = 0, workerRound = 0, opened = false, app, page;
const refIn = (result, label) => {
  const match = new RegExp(`\\[(e\\d+)\\] ${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).exec(result?.page ?? "");
  assert.ok(match, `Missing ${label} in ${JSON.stringify(result)}`); return match[1];
};
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: ["main-model", "worker-model"].map(id => ({ id })) }));
  if (request.url.endsWith("/systemone")) {
    const values = {};
    if (body.questions.task_route) {
      const worker = body.state.bots.find(item => item.description === team[1].description);
      assert.ok(worker?.code_option); values.task_route = { choice: worker.code_option, p: .99 }; routes.push(worker.code_option);
    }
    return response.end(JSON.stringify(jevAnswers(body, values)));
  }
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Coding browser fixture" }, finish_reason: "stop" }] }));
  try {
    const tools = body.tools?.map(tool => tool.function.name) ?? [];
    let action;
    if (body.model === "worker-model") {
      // 2026-11-12: a worker's verify_task that passes ends its batch (closeVerifiedWorkerBatch in
      // lib/agent/runLoopCompletion.ts, 47c23ac of 2026-11-07), and the closing turn that asks for its summary is sent
      // without tools (prepareClosing; docs/HARNESS.md, sections 8 and 10). The browser is required wherever the
      // worker still acts: every request up to its verify_task.
      assert.ok(workerRound > 6 || tools.includes("browser"), "The delegated coding worker must receive the built-in browser tool.");
      assert.ok(!tools.includes("dispatch_coding_worker"), "The child remains a bounded worker.");
      const results = body.messages.filter(message => message.role === "tool").map(message => JSON.parse(message.content));
      const result = results.at(-1);
      if (workerRound > 1 && workerRound < 6) observations.push(result);
      switch (workerRound++) {
        case 0: action = { name: "write_file", args: { path: "tasks.html", content: html, expected_hash: "" } }; break;
        case 1: action = { name: "browser", args: { action: "open", url: "tasks.html" } }; break;
        case 2:
          assert.match(result.page, /Tasks: 0/); opened = true; await browserGate;
          action = { name: "browser", args: { action: "fill", ref: refIn(result, "textbox: Task name"), value: "Buy milk" } }; break;
        case 3:
          // A fresh snapshot supplies the refs for the next operation, even if fill returned only a delta.
          action = { name: "browser", args: { action: "snapshot" } }; break;
        case 4: action = { name: "browser", args: { action: "click", ref: refIn(result, "button: Add task") } }; break;
        case 5:
          assert.match(result.changed, /Buy milk/); assert.match(result.changed, /Tasks: 1/);
          action = { name: "browser", args: { action: "open", url: "tasks.html" } }; break;
        case 6:
          observations.push(result); assert.match(result.page, /Buy milk/); assert.match(result.page, /Tasks: 1/);
          action = { name: "verify_task", args: {} }; break;
        default:
          assert.equal(result.passed, true, JSON.stringify(result));
          calls.push({ model: body.model, action: "answer" });
          return reply(response, { content: "Worker checked the actual page: adding Buy milk updated the DOM and survived reopening. The source syntax check passed." });
      }
    } else {
      assert.equal(body.model, "main-model"); assert.ok(tools.includes("dispatch_coding_worker"));
      action = [{ name: "set_task_contract", args: contract },
        { name: "dispatch_coding_worker", args: { title: "Build and browser-test task list", prompt: "Create tasks.html. Use the built-in browser to add Buy milk and reopen the page to verify persistence. Run the inherited checks." } },
        { name: "read_file", args: { path: "tasks.html" } }, { name: "verify_task", args: {} }][mainRound++];
      if (!action) {
        calls.push({ model: body.model, action: "answer" });
        return reply(response, { content: "Parent independently reviewed tasks.html and reran its syntax check. The worker's real browser evidence confirms the task persisted after reopening." });
      }
    }
    calls.push({ model: body.model, action: action.name, ...(action.name === "browser" ? { browserAction: action.args.action } : {}) });
    return reply(response, { calls: [action] });
  } catch (error) { providerErrors.push(String(error)); return reply(response, { content: `Fixture failed: ${error.message}` }); }
}, { metadata: true });
const freePort = () => new Promise(resolve => { const server = createServer(); server.listen(0, "127.0.0.1", () => { const port = server.address().port; server.close(() => resolve(port)); }); });
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-browser"), SPARK_CHAT_PROFILE: profile,
  SPARK_CHAT_DB: join(profile, "spark-chat.db"), SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: join(profile, "agent"),
  SPARK_DEFAULT_TEAM: "presets", SPARK_MCP_HIDDEN: "*", AGENT_WORKSPACE: workspace, SPARK_TEAM_VIEW_ON_TASK: "open", AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false",
  TYPESAFE_ENABLED: "true", TYPESAFE_BASE_URL: provider.url, TYPESAFE_API_KEY: "isolated-fixture-key", LLAMA_MODEL_DIRS: join(output, "no-models"), LLAMA_PORT: String(await freePort()),
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "main-model",
  LLM_CONTEXT_TOKENS: "65536", LLM_MAX_TOKENS: "2048", LLM_MAX_ROUNDS: "24", SPARK_TASK_MAX_ROUNDS: "40", AGENT_MAX_RUN_SECONDS: "180" });
delete env.ELECTRON_RUN_AS_NODE;
const launcher = join(output, "launch.cjs");
writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
const proof = { application: "electron/main.js", buildDirectory: env.SPARK_BUILD_DIR, provider: "loopback mock", browserTarget: "workspace/tasks.html", passed: false };
const until = async (predicate, description, timeout = 90000) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    assert.deepEqual(providerErrors, []); const value = await predicate(); if (value) return value;
    assert.ok(Date.now() < deadline, `Timed out: ${description}`); await new Promise(resolve => setTimeout(resolve, 100));
  }
};
try {
  const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { const url = new URL(request.url()); if (url.pathname === "/api/browser" || url.pathname === "/api/browser/frame") browserQueries.push(Object.fromEntries(url.searchParams)); });
  const api = path => page.evaluate(async path => { const response = await fetch(path, { cache: "no-store" }); if (!response.ok) throw new Error(`API ${path}: ${response.status}`); return response.json(); }, path);
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  assert.equal(await app.evaluate(() => globalThis.__sparkChatBrowser?.version), 1);
  assert.equal((await api("/api/capabilities")).capabilities.find(item => item.id === "browser").ready, true);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Build a task list application in tasks.html and test actual browser interaction and persistence.");
  // 2026-11-12: a route that hands the code to another bot waits for the user's choice before a chat or a run exists
  // (needsRoutingConfirmation in app/page.tsx since b6a576e of 2026-10-13, Release 1.8.0; the coding dialog's wording
  // is 6e84537 of 2026-11-10; docs/CODING-ORCHESTRATION.md, "Selection"). Send used to be followed by POST /api/chat
  // at once, so the wait for it ran out with the dialog open. The button is matched by shape, as the other checks do.
  const [response] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/api/chat") && response.request().method() === "POST"),
    (async () => {
      await page.getByRole("button", { name: "Send message", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Choose who writes the code", exact: true });
      await dialog.waitFor();
      assert.deepEqual(calls, [], "No model works on the task while the choice of who writes the code is pending.");
      const proposal = await dialog.textContent();
      for (const member of team) assert.ok(proposal.includes(member.name) && proposal.includes(member.model), `The choice names ${member.name} and its model.`);
      await dialog.getByRole("button", { name: / writes it, .+ reviews$/ }).click();
    })(),
  ]);
  assert.equal(response.status(), 200);
  const submitted = response.request().postDataJSON(); assert.equal(submitted.codingTask, true); assert.equal(submitted.model, "main-model");
  await until(() => opened, "the delegated worker opens its workspace file through the native bridge");
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => ({ offscreen: window.webContents.isOffscreen(), url: window.webContents.getURL() })));
  assert.equal(windows.filter(window => window.offscreen && /tasks\.html$/.test(window.url)).length, 1, "A real offscreen browser loaded the worker's HTML.");
  await page.getByRole("tab", { name: "Browser" }).click();
  const panel = page.getByRole("complementary", { name: "Agent browser", exact: true });
  await panel.getByRole("heading", { name: "Coding browser fixture", exact: true }).waitFor();
  await panel.getByRole("img", { name: "Live view of Coding browser fixture", exact: true }).waitFor();
  proof.workerBrowserVisibleInParentChat = true;
  const pendingParent = (await api(`/api/conversations/${submitted.conversationId}`)).runs.at(-1);
  const pendingChild = (await api(`/api/runs/${pendingParent.id}/workers`)).workers[0];
  assert.ok(browserQueries.some(query => query.conversationId === pendingChild.conversation_id && query.runId === pendingChild.id), "The visible parent panel requests the actual child session.");
  await page.getByRole("button", { name: "Close task panel", exact: true }).click();
  await panel.waitFor({ state: "hidden" });
  const queriesBeforeReopen = browserQueries.length;
  await page.getByRole("button", { name: "Agent browser", exact: true }).click();
  await panel.getByRole("img", { name: "Live view of Coding browser fixture", exact: true }).waitFor();
  assert.ok(browserQueries.slice(queriesBeforeReopen).some(query => query.conversationId === pendingChild.conversation_id && query.runId === pendingChild.id), "Reopening retains the child's session target.");
  proof.closeAndReopenChildBrowser = true;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const livePng = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => !window.webContents.isOffscreen()).webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
  writeFileSync(join(output, "coding-worker-browser-live.png"), Buffer.from(livePng, "base64"));
  proof.nativeBrowserOpened = true; releaseBrowser();
  const finished = await until(async () => {
    const snapshot = await api(`/api/conversations/${submitted.conversationId}`), run = snapshot.runs.at(-1);
    return run && run.status !== "running" ? { run, snapshot } : null;
  }, "the parent completes independent review", 120000);
  assert.equal(finished.run.status, "completed", finished.run.error);
  const receipt = (await api(`/api/runs/${finished.run.id}/receipt`)).receipt;
  assert.equal(receipt.verification.passed, true); assert.deepEqual(receipt.jevReview, { applicability: "not_applicable", reason: "coding_orchestration" });
  // 2026-11-12: the syntax check is no longer a contract check whose failure fails the verification above, so say it ran.
  assert.ok(receipt.verification.results.some(result => result.passed && result.evidence?.script === "node check.cjs" && result.evidence.exitCode === 0),
    "The parent's verification ran the workspace's own syntax check of the actual page.");
  const workers = (await api(`/api/runs/${finished.run.id}/workers`)).workers;
  assert.equal(workers.length, 1); assert.equal(workers[0].status, "completed");
  const child = await api(`/api/conversations/${workers[0].conversation_id}`);
  const browserCalls = child.messages.flatMap(message => message.toolCalls ?? []).filter(call => call.name === "browser");
  assert.equal(browserCalls.length, 5); assert.ok(browserCalls.every(call => call.state === "done"));
  assert.deepEqual(calls.filter(call => call.model === "main-model").map(call => call.action), ["set_task_contract", "dispatch_coding_worker", "read_file", "verify_task", "answer"]);
  assert.equal(routes.length, 1); assert.deepEqual(errors, []);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(window => window.webContents.isOffscreen()).length), 0, "Worker and parent completion clean up browser windows.");
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  await page.getByText(/^Parent independently reviewed tasks\.html and reran/).waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => !window.webContents.isOffscreen()).webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
  writeFileSync(join(output, "coding-browser-complete.png"), Buffer.from(png, "base64"));
  Object.assign(proof, { passed: true, runId: finished.run.id, workerRunId: workers[0].id, nativeBrowserOpened: true, addedTaskObserved: true,
    persistenceAfterReopen: true, parentSourceReview: true, parentVerificationPassed: true, sessionsCleanedUp: true, calls, observations });
  console.log(`PASS: actual coding delegation exposes the native browser, observes DOM changes and persistence, independently reviews source, verifies and cleans up. Evidence: ${output}`);
} catch (error) { proof.error = String(error.stack ?? error); throw error; }
finally {
  releaseBrowser();
  if (app) await app.close().catch(error => console.error(String(error)));
  await provider.close();
  writeFileSync(join(output, "proof.json"), JSON.stringify({ ...proof, providerErrors, pageErrors: errors, calls }, null, 2));
}
