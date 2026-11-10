import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appWindow, buildDirectory, fakeProvider, jevAnswers, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

// Use an isolated source-only checkout and its fresh build/bundle. This never calls a live model.
const root = resolve(process.env.SPARK_UI_APP_ROOT || dirname(dirname(fileURLToPath(import.meta.url))));
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  assert.equal(existsSync(join(root, file)), false, `Run from an isolated source-only checkout without ${file}.`);
}
assert.ok(process.env.SPARK_PLAYWRIGHT_MODULE, "Set SPARK_PLAYWRIGHT_MODULE to the installed playwright/index.mjs.");
assert.ok(process.env.SPARK_BUILD_DIR, "Select the freshly built bundle with SPARK_BUILD_DIR.");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const temp = tempWorkspace(), workspace = join(temp.path, "workspace"), output = join(root, "tests/.tmp/ui-coding-orchestration");
const workerPreviewOnly = process.argv.includes("--worker-preview-only");
const codingTimelineOnly = process.argv.includes("--coding-timeline-only");
const shortCheck = workerPreviewOnly || codingTimelineOnly;
mkdirSync(workspace, { recursive: true });
const source = "module.exports = 42;\n", resultPath = join(workspace, "result.cjs");
writeFileSync(join(workspace, "check.cjs"), "require('node:assert/strict').equal(require('./result.cjs'), 42); console.log('FIXTURE_MODULE_CHECK_PASSED');\n");
writeFileSync(join(workspace, "package.json"), JSON.stringify({ private: true, scripts: { test: "node check.cjs" } }));
writeFileSync(join(workspace, "todo.html"), "<!doctype html><html><body><h1>Todo preview fixture</h1></body></html>\n");
const contract = {
  objective: "Produce a module exporting 42 and independently verify it", scope: ["result.cjs"], constraints: [], decisions: [], risks: [],
  acceptance: ["The module exports the number 42", ...(shortCheck ? Array.from({ length: 11 }, (_, index) => `Review scroll fixture criterion ${index + 1}: keep the recorded module implementation and its original checks visible. Retain the original acceptance evidence and display the main review separately from the worker's implementation.`) : [])],
  checks: [{ kind: "file_exists", target: "result.cjs", description: "Result exists" },
    { kind: "file_contains", target: "result.cjs", expected: "module.exports = 42", description: "Module exports the requested number" }],
};
const errors = [], providerErrors = [], calls = [], intentCalls = [], fallbackCalls = [], chatRequests = [], conversationRequests = [], routingRequests = [], proof = {}, held = { started: false, closed: false };
const heldIntent = { started: false, released: false, release: null };
const descriptions = { main: "Coordinates specialists and independently reviews software.", worker: "Builds and debugs software applications.",
  colleague: "Explains mathematics and physics.", specialist: "Writes reports and edits prose." };
const parentDispatchText = "I am handing the implementation to Fixture worker. I will review the result afterward.";
const parentReviewText = "The worker has returned. I am reading the saved source before accepting the task.";
let app, server, page, url, main, worker, colleague, specialist, normalRound = 0, cancelRound = 0, workerRound = 0, followRound = 0, followWorkerRound = 0;
function optionFor(body, role, kind = "job") {
  const row = body.state.bots.find(bot => bot.description === descriptions[role]);
  assert.ok(row?.[`${kind}_option`], `The permitted ${role} role has a ${kind} option.`);
  return row[`${kind}_option`];
}
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: ["test-model", "main-model", "worker-model", "specialist-model"].map(id => ({ id })) }));
  if (request.url.endsWith("/systemone")) {
    const question = body.state.user_request;
    const values = {};
    if (body.questions.task_route) {
      intentCalls.push({ question, at: Date.now() });
      if (question.includes("ROUTING_OUTAGE")) { response.writeHead(503); return response.end("{}"); }
      let choice = "stay";
      if (/aplication|CANCEL_WORKER|NAV_CANCEL/i.test(question)) choice = optionFor(body, "worker", "code");
      if (question.includes("SPECIALIST_REPORT")) choice = optionFor(body, "specialist");
      if (question.includes("ROUTING_UNCERTAIN")) choice = "unclear";
      if (question.includes("CONTINUE_CODE")) {
        assert.ok(body.questions.task_route.criteria.continue_code);
        assert.deepEqual(body.state.current_coding_task, { orchestratorBotId: main.id, workerBotId: worker.id });
        choice = "continue_code";
      }
      if (question.includes("DIRECT_CURRENT")) choice = "stay";
      values.task_route = { choice, p: .99 };
      if (choice === "continue_code") values.task_route = {
        type: "choice", choice, confidence: .79,
        probabilities: Object.fromEntries(Object.keys(body.questions.task_route.criteria).map(option => [option, option === choice ? .84 : option === "stay" ? .16 : 0])),
      };
      if (question.includes("NAV_CANCEL")) {
        heldIntent.started = true;
        heldIntent.release = () => { heldIntent.released = true; if (!response.destroyed) response.end(JSON.stringify(jevAnswers(body, values))); };
        return;
      }
    }
    return response.end(JSON.stringify(jevAnswers(body, values)));
  }
  if (!body.stream) {
    if (body.messages?.some(message => message.role === "system" && String(message.content).startsWith("Classify the next user task"))) {
      assert.equal(body.tools, undefined, "A fallback routing decision cannot execute tools.");
      fallbackCalls.push({ model: body.model, at: Date.now() });
    }
    // Intentionally invalid classification JSON: the unavailable fallback must stay in the selected chat.
    return response.end(JSON.stringify({ choices: [{ message: { content: "Coding orchestration fixture" }, finish_reason: "stop" }] }));
  }
  try {
    const cancelling = JSON.stringify(body.messages).includes("CANCEL_WORKER");
    const following = JSON.stringify(body.messages).includes("CONTINUE_CODE");
    const call = { model: body.model, cancelling, following, at: Date.now(), action: "" }; calls.push(call);
    if (body.model === "specialist-model") {
      call.action = "specialist_answer";
      return reply(response, { content: "The writing specialist delivers the requested solar-power report." });
    }
    if (body.model === "test-model") {
      call.action = "ordinary_answer";
      return reply(response, { content: "The selected colleague answers this request directly." });
    }
    const currentRequest = body.messages.findLast(message => message.role === "user")?.content;
    if (body.model === "worker-model" && typeof currentRequest === "string" && currentRequest.includes("HOSTED_CURRENT")) {
      call.action = "direct_worker_answer";
      return reply(response, { content: "The coding worker answers directly without starting the review team." });
    }
    if (body.model === "worker-model") {
      assert.ok(body.tools?.some(tool => tool.function.name === "write_file"));
      assert.ok(!body.tools?.some(tool => ["dispatch_coding_worker", "delegate_tasks", "set_task_contract"].includes(tool.function.name)));
      if (cancelling) {
        call.action = "held_worker_stream"; held.started = true;
        response.writeHead(200, { "content-type": "text/event-stream" }); response.flushHeaders();
        response.on("close", () => { held.closed = true; });
        return;
      }
      const actions = following ? [
        { name: "read_file", args: { path: "result.cjs" } },
        { name: "verify_task", args: {} },
      ] : [
        { name: "write_file", args: { path: "result.cjs", content: source, expected_hash: "" } },
        { name: "verify_task", args: {} },
      ];
      const action = actions[following ? followWorkerRound++ : workerRound++];
      call.action = action?.name || "worker_answer";
      return reply(response, action ? { calls: [action], ...(action.name === "write_file" ? { content: "I am building result.cjs in the coding workspace now." } : {}) }
        : { content: following ? "Worker checked the existing module for the contextual follow-up." : "Worker created result.cjs and executed the inherited checks. [Worker source](result.cjs)" });
    }
    assert.equal(body.model, "main-model", "Code task must use the selected orchestrator model, not the composer's previous model.");
    if (!cancelling && !following && normalRound === 0) assert.ok(!JSON.stringify(body.messages).includes("PRIOR_CHAT_SENTINEL_72af"), "Automatic routing must not send earlier chat content to the coding models.");
    assert.ok(body.tools?.some(tool => tool.function.name === "dispatch_coding_worker"));
    assert.ok(!body.tools?.some(tool => ["write_file", "edit_file"].includes(tool.function.name)), "The orchestrator delegates source edits to its coding worker.");
    const actions = [
      { name: "set_task_contract", args: contract },
      { name: "dispatch_coding_worker", args: { title: cancelling ? "Cancellation fixture" : "Create the answer module",
        prompt: cancelling ? "CANCEL_WORKER: wait for cancellation. Do not change any file." : following ? "CONTINUE_CODE: inspect result.cjs and run the inherited checks. Keep its working implementation." : "Create result.cjs exporting 42. Run the inherited checks. The main bot will review the result." } },
      // Reproduce the reported mistake: attempting tests without first reading the worker's output.
      { name: "verify_task", args: {} },
      { name: "read_file", args: { path: "result.cjs" } },
      { name: "verify_task", args: {} },
    ];
    const action = actions[cancelling ? cancelRound++ : following ? followRound++ : normalRound++];
    call.action = action?.name || "parent_answer";
    return reply(response, action ? { calls: [action], ...(action.name === "dispatch_coding_worker" ? { content: parentDispatchText } : action.name === "read_file" ? { content: parentReviewText } : {}) }
      : { content: following ? "Parent reviewed the contextual follow-up and its checks passed." : "Parent independently reviewed result.cjs and its checks passed. [todo.html](todo.html) · [Missing file](missing.html) · [Documentation](https://example.com/docs)" });
  } catch (error) { providerErrors.push(String(error)); throw error; }
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", SPARK_MCP_HIDDEN: "*", SPARK_DEFAULT_TEAM: "presets",
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"),
  AGENT_WORKSPACE: workspace, LLAMA_MODEL_DIRS: join(temp.path, "no-models"), LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url,
  LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Test model", LLM_TEST_MODEL: "", LLM_MODEL: "test-model", LLM_MAX_ROUNDS: "24",
  SPARK_TASK_MAX_ROUNDS: "60", AGENT_MAX_RUN_SECONDS: "180", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "true", TYPESAFE_BASE_URL: provider.url, AGENT_AUTO_LEARN: "false",
  REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "", IMAGE_GENERATOR_ENDPOINT: "" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];
env.TYPESAFE_API_KEY = "isolated-fixture-key";

async function api(path, body) {
  const init = body ? { method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify(body) } : undefined;
  const response = await sessionFetch(env, url + path, init), data = await response.json();
  assert.equal(response.status, 200, `Fixture API ${path}: ${data.error || response.status}`); return data;
}
async function until(check, description, timeout = 30000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const result = await check(); if (result) return result;
    assert.ok(Date.now() < deadline, `Timed out: ${description}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
async function start() {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve)); assert.notEqual(port, 3000);
  url = `http://127.0.0.1:${port}`; Object.assign(env, standaloneSession(url).env);
  let log = "";
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], {
    cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", chunk => log += chunk); server.stderr.on("data", chunk => log += chunk);
  await until(async () => {
    if (server.exitCode !== null) throw new Error(log);
    try { return (await sessionFetch(env, url)).ok; } catch { return false; }
  }, "isolated production server starts");
  const bot = (name, model, avatar, role) => ({ name, model, avatar, color: "#8754dd", description: descriptions[role],
    instructions: "Use the provided task and tools. Keep the original acceptance checks.", handoffs: true, endpoint: "test", teammates: [] });
  // A fresh installation uses Spark as the main reviewer; there is no saved coding pair.
  const spark = (await api("/api/bots")).bots.find(bot => bot.id === "spark"); assert.ok(spark);
  main = (await api("/api/bots", { ...spark, ...bot("Fixture reviewer", "main-model", "MR", "main") })).bot;
  worker = (await api("/api/bots", bot("Fixture worker", "worker-model", "CW", "worker"))).bot;
  colleague = (await api("/api/bots", bot("Fixture colleague", "test-model", "CO", "colleague"))).bot;
  specialist = (await api("/api/bots", bot("Fixture writer", "specialist-model", "WR", "specialist"))).bot;
  const team = [main, worker, colleague, specialist];
  for (const profile of team) await api("/api/bots", { ...profile, teammates: team.filter(other => other.id !== profile.id).map(other => other.id) });
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile"), SPARK_UI_RECORD_NAVIGATION: "1" }; delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  page = await appWindow(app); page.on("pageerror", error => errors.push(error.message));
  // The test shell loads the production navigation guard in Node and records external requests locally.
  page.on("request", request => {
    if (request.method() !== "POST") return;
    if (request.url().endsWith("/api/chat")) chatRequests.push(request.postDataJSON());
    if (request.url().endsWith("/api/conversations")) conversationRequests.push(request.postDataJSON());
    if (request.url().endsWith("/api/bots/suggest")) routingRequests.push(request.postDataJSON());
  });
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("main-model"));
}
function assertNoSavedCodingConfiguration() {
  const db = new DatabaseSync(env.SPARK_CHAT_DB, { readOnly: true });
  try { assert.equal(db.prepare("SELECT value FROM settings WHERE key = ?").get("coding.orchestration"), undefined); }
  finally { db.close(); }
}
async function stop() {
  if (app) { await app.close(); app = null; }
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  server = null;
}
async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
async function assertCodingOrder(workerRunId, withReview = false) {
  const order = await page.evaluate(({ workerRunId, parentDispatchText, parentReviewText }) => {
    const replies = [...document.querySelectorAll(".sp-reply")];
    const dispatch = replies.find(reply => reply.textContent.trim() === parentDispatchText);
    const review = replies.find(reply => reply.textContent.trim() === parentReviewText);
    const worker = [...document.querySelectorAll("[data-worker-run]")].find(element => element.dataset.workerRun === workerRunId);
    return { dispatchBeforeWorker: Boolean(dispatch && worker && (dispatch.compareDocumentPosition(worker) & Node.DOCUMENT_POSITION_FOLLOWING)),
      workerBeforeReview: Boolean(review && worker && (worker.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING)) };
  }, { workerRunId, parentDispatchText, parentReviewText });
  assert.equal(order.dispatchBeforeWorker, true, "The worker stays below the parent's handoff, not grouped above every parent reply.");
  if (withReview) assert.equal(order.workerBeforeReview, true, "The main review follows the worker's implementation.");
}
async function checkCodingTimelineScroll(runId, workerActivity) {
  const endpoint = `/api/runs/${runId}/workers`, snapshot = await api(endpoint), child = snapshot.workers[0];
  assert.ok(child.parentMessageId, "Live workers carry a saved dispatch message ID.");
  await assertCodingOrder(child.id);
  // Keep the actual paused run/approval/child identity; vary only its public prose to exercise asynchronous poll growth.
  const original = child.responses[0];
  const paragraphs = (start, count) => Array.from({ length: count }, (_, index) => `Worker update ${start + index}: building the requested module and keeping the original checks. This is public implementation progress shown in the coding chat.`).join("\n\n");
  let content = paragraphs(1, 18);
  await page.route(`**${endpoint}`, route => route.fulfill({ json: { workers: [{ ...child, responses: [{ ...original, content }], liveAnswer: content }] } }));
  await workerActivity.getByText(/Worker update 18:/).waitFor();
  // Collapsing argument details changes no approval and leaves the running transcript room to be inspected.
  await approvalCard().locator("details").evaluateAll(elements => elements.forEach(element => { element.open = false; }));
  const scrollState = () => page.locator(".sp-stream").evaluate(element => ({ top: element.scrollTop, gap: element.scrollHeight - element.clientHeight - element.scrollTop, height: element.clientHeight }));
  await page.locator(".sp-stream").evaluate(element => { element.scrollTop = element.scrollHeight; });
  await until(async () => (await scrollState()).gap <= 3, "the reader is following the current worker output");
  content += "\n\n" + paragraphs(19, 6);
  await workerActivity.getByText(/Worker update 24:/).waitFor();
  await until(async () => (await scrollState()).gap <= 3, "new polled worker prose stays at the bottom while pinned");
  const beforeWheel = await scrollState();
  const rect = await page.locator(".sp-stream").boundingBox(); assert.ok(rect && rect.height > 40);
  await page.mouse.move(rect.x + Math.min(120, rect.width / 2), rect.y + rect.height / 2);
  await page.mouse.wheel(0, -350);
  await until(async () => (await scrollState()).top < beforeWheel.top - 100, "reader scrolls up through earlier worker output");
  const reading = await scrollState();
  content += "\n\n" + paragraphs(25, 6);
  await workerActivity.getByText(/Worker update 30:/).waitFor();
  const whileReading = await scrollState();
  assert.ok(Math.abs(whileReading.top - reading.top) < 4, "Worker polling must not pull a reader back down after scrolling up.");
  assert.ok(whileReading.gap > reading.gap + 100, "New worker text arrives below the reader's preserved position.");
  await page.mouse.wheel(0, 100000);
  await until(async () => (await scrollState()).gap <= 3, "reader returns to the latest worker update");
  content += "\n\n" + paragraphs(31, 4);
  await workerActivity.getByText(/Worker update 34:/).waitFor();
  await until(async () => (await scrollState()).gap <= 3, "following resumes for the next worker update");
  await shot("coding-timeline-following.png");
  proof.codingTimeline = { dispatchBeforeWorker: true, workerPollFollowsWhenPinned: true, userScrollUpPreserved: true, followingResumes: true, syntheticProseGrowth: true };
  await page.unroute(`**${endpoint}`);
}
async function checkWorkerPreviewContinuity(runId, workerActivity) {
  const endpoint = `/api/runs/${runId}/workers`, snapshot = await api(endpoint), child = snapshot.workers[0];
  assert.ok(child.responses?.length, "The real worker API includes public response rows.");
  const first = child.responses[0], interrupted = { ...first, withdrawn: "The provider interrupted this response." };
  let responses = [first];
  await page.route(`**${endpoint}`, route => route.fulfill({ json: { workers: [{ ...child, liveAnswer: "", responses }] } }));
  await workerActivity.getByText(first.content, { exact: true }).waitFor();
  responses = [interrupted];
  const incomplete = workerActivity.locator('[data-response-status="not-final"]');
  await incomplete.getByText("Not accepted as final", { exact: true }).waitFor();
  assert.equal(await incomplete.locator(".sp-reply").textContent(), first.content);
  assert.equal(await incomplete.getByRole("button", { name: /Read aloud/ }).count(), 0, "Rejected text is preserved without a read-aloud action.");
  responses = [interrupted, { id: "fixture-repair", content: "The saved work is retained. The verification command needs a quoting fix.", corrected: "Verification incomplete: the command did not parse." }];
  await workerActivity.getByText(responses[1].content, { exact: true }).waitFor();
  await incomplete.getByText(first.content, { exact: true }).waitFor();
  await workerActivity.getByText(responses[1].corrected, { exact: true }).waitFor();
  await shot("worker-preview-interrupted.png");
  proof.workerPreviewContinuity = { rejectedTextPreserved: true, repairTextAppended: true, rejectedReadAloudAbsent: true, syntheticPreviewTransitions: true };
  await page.unroute(`**${endpoint}`);
}
async function checkReceiptScroll(details) {
  const summary = details.locator(":scope > summary");
  const before = await summary.evaluate(element => {
    let scroller = element.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    if (!scroller) throw new Error("No transcript scroller found");
    element.scrollIntoView({ block: "start" });
    const result = { position: getComputedStyle(element).position, top: element.getBoundingClientRect().top, scrollTop: scroller.scrollTop };
    scroller.scrollTop += 300;
    return result;
  });
  assert.equal(before.position, "static", "Expanded Run details must scroll normally, independently of the main activity bar.");
  await until(async () => summary.evaluate(element => {
    let scroller = element.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    return element.getBoundingClientRect().bottom < scroller.getBoundingClientRect().top;
  }), "the receipt summary leaves the transcript viewport instead of overlapping its criteria");
  await shot("receipt-scroll-no-overlay.png");
  proof.receiptScroll = { position: before.position, headerLeavesViewport: true };
}
const activeBot = bot => page.getByRole("button", { name: `Choose bot: ${bot.name}`, exact: true });
async function selectBot(bot) {
  const trigger = page.getByRole("button", { name: /^Choose bot:/ });
  if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
  await page.getByRole("navigation", { name: "Bots", exact: true }).getByRole("button", { name: bot.name, exact: true }).click();
  await activeBot(bot).waitFor();
}
async function newChat() {
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await page.getByRole("heading", { name: "New chat", exact: true }).waitFor();
  await until(() => page.getByRole("textbox", { name: "Message", exact: true }).isEditable(), "new chat has rendered an editable composer");
}
const transferDialog = () => page.getByRole("dialog", { name: /^(?:Confirm task transfer|Choose who writes the code)$/ });
async function send(text, coding = true, directBot = colleague, options = {}) {
  const transfer = Object.hasOwn(options, "transfer") ? options.transfer : coding ? worker : null;
  const decision = options.decision ?? "transfer";
  const before = { chats: chatRequests.length, conversations: conversationRequests.length, calls: calls.length, judgments: intentCalls.length };
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
  const sendButton = page.getByRole("button", { name: "Send message", exact: true });
  await until(() => sendButton.isEnabled(), "the rendered draft can be sent");
  // Handle all event waits immediately: an unhandled request timeout must not bypass screenshots/cleanup
  // while Playwright is still waiting for a click to become actionable.
  const [request, accepted] = await Promise.all([
    page.waitForRequest(request => request.url().endsWith("/api/chat") && request.method() === "POST"),
    page.waitForResponse(response => response.url().endsWith("/api/chat") && response.request().method() === "POST"),
    (async () => {
      await sendButton.click();
      if (!transfer) return;
      const dialog = transferDialog();
      await dialog.waitFor();
      assert.equal(chatRequests.length, before.chats, "A routing suggestion must wait for the user's choice before starting a run.");
      assert.equal(conversationRequests.length, before.conversations, "A routing suggestion must not create a target chat before confirmation.");
      assert.equal(calls.length, before.calls, "No execution model is called while the routing choice is pending.");
      assert.ok((await dialog.textContent()).includes(transfer.model), "The proposed destination's model is visible before the user chooses.");
      if (coding) assert.ok((await dialog.textContent()).includes(main.model), "A coding route also identifies the reviewer's model.");
      const team = await dialog.getByRole("button", { name: / writes it, .+ reviews$/ }).count();
      const name = decision === "stay" ? team ? `${directBot.name} writes it` : `Stay with ${directBot.name}` : team ? / writes it, .+ reviews$/ : `Transfer to ${transfer.name}`;
      await dialog.getByRole("button", { name, exact: true }).click();
    })(),
  ]);
  const sent = request.postDataJSON();
  assert.equal(accepted.status(), 200, "The submitted run is accepted before its durable snapshot is inspected.");
  assert.equal(sent.codingTask === true, coding); assert.equal(sent.model, coding ? "main-model" : directBot.model); assert.equal(sent.endpoint, "test");
  if (coding) assert.equal(sent.codingMode, "automatic");
  assert.equal(await transferDialog().isVisible(), false, "The resolved routing choice must leave no dialog behind.");
  if (transfer) {
    assert.equal(intentCalls.length, before.judgments + 1, "Accepting or declining reuses the original routing judgment.");
    assert.match(sent.jevUsageBatch, /^[a-f0-9]{64}$/, "The routing usage ticket reaches the chosen run.");
    if (decision === "stay") assert.equal(sent.keepCurrentBot, true, "Staying is enforced by the server, not just by the visible tab.");
  }
  const snapshot = await until(async () => {
    const data = await api(`/api/conversations/${sent.conversationId}`); return data.runs.length ? data : null;
  }, "root run is recorded");
  assert.equal(snapshot.conversation.bot_id, directBot.id);
  if (coding) {
    assert.equal(JSON.parse(snapshot.runs.at(-1).bot_snapshot).id, main.id, "The root execution and review retain the main bot's identity independently of chat ownership.");
    assert.equal(await activeBot(directBot).isVisible(), true, "The addressed bot keeps the visible chat while its coding team works.");
    await page.locator(".sp-coding-mode").filter({ hasText: "Fixture worker writes code · Fixture reviewer reviews" }).waitFor();
  }
  return { conversationId: sent.conversationId, runId: snapshot.runs.at(-1).id };
}
async function ordinaryFinished(run) {
  await until(async () => (await api(`/api/conversations/${run.conversationId}`)).runs.find(item => item.id === run.runId)?.status === "completed", "ordinary selected-bot run completes");
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  assert.equal((await api(`/api/runs/${run.runId}/workers`)).workers.length, 0);
}
const approvalCard = () => page.getByRole("region", { name: "Approval required", exact: true });
async function approve(request) {
  await approvalCard().waitFor({ timeout: 15000 });
  const saved = page.waitForResponse(response => response.url().endsWith("/api/tool-approvals") && response.request().method() === "POST");
  await approvalCard().getByRole("button", { name: "Approve once", exact: true }).click();
  const response = await saved, body = response.request().postDataJSON();
  assert.equal(response.status(), 200);
  assert.equal(body.id, request.id); assert.equal(body.runId, request.runId); assert.equal(body.approved, true);
  assert.equal(body.stopAsking, undefined);
}
async function finishCoding(task, approved = []) {
  const deadline = Date.now() + 60000;
  for (;;) {
    assert.ok(Date.now() < deadline, "The reviewed coding run must complete after its approved checks.");
    const pending = (await api(`/api/tool-approvals?conversationId=${task.conversationId}`)).approvals[0];
    if (pending && !approved.some(item => item.id === pending.id)) {
      if (codingTimelineOnly && pending.runId === task.runId && pending.tool === "verify_task") {
        const workers = (await api(`/api/runs/${task.runId}/workers`)).workers;
        const child = workers.at(-1); assert.equal(child.status, "completed");
        const activity = page.locator(`[data-worker-run="${child.id}"]`);
        await activity.getByText("The coding step has ended. Fixture reviewer is still reviewing the result; the task is not finished.", { exact: true }).waitFor();
        await assertCodingOrder(child.id, true);
        proof.codingTimeline.reviewPendingUntilMainAccepts = true;
        await activity.scrollIntoViewIfNeeded(); await shot("coding-timeline-review-pending.png");
      }
      await approve(pending); approved.push(pending);
    }
    const snapshot = await api(`/api/conversations/${task.conversationId}`), run = snapshot.runs.find(run => run.id === task.runId);
    if (run.status !== "running") { assert.equal(run.status, "completed", run.error); return snapshot; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
async function assertCodingJevNotApplicable(runId) {
  const receipt = (await api(`/api/runs/${runId}/receipt`)).receipt;
  assert.equal(receipt.semanticReview, null);
  assert.deepEqual(receipt.jevReview, { applicability: "not_applicable", reason: "coding_orchestration" });
}

try {
  await start();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Agent", exact: true }).click();
  await settings.getByRole("combobox", { name: "Context window", exact: true }).waitFor();
  assert.equal(await settings.getByRole("combobox", { name: "Coding approvals", exact: true }).count(), 0);
  assert.equal(await settings.getByRole("region", { name: "Coding orchestration", exact: true }).count(), 0);
  for (const name of ["Main orchestrator", "Coding worker", "Repair attempts after review"]) assert.equal(await settings.getByRole("combobox", { name, exact: true }).count(), 0);
  assertNoSavedCodingConfiguration(); await shot("automatic-settings.png");
  await settings.getByRole("button", { name: "Close settings", exact: true }).click();
  await selectBot(colleague);
  assert.equal(await page.getByRole("combobox", { name: "Task routing", exact: true }).count(), 0, "Task routing is automatic with no manual composer menu.");
  assert.equal(await page.getByRole("button", { name: "Code task", exact: true }).count(), 0);
  const introduction = await send("PRIOR_CHAT_SENTINEL_72af: this earlier discussion must remain in this colleague chat. Please acknowledge.", false);
  await ordinaryFinished(introduction);
  await page.getByRole("button", { name: "Approvals: auto", exact: true }).click();
  await page.getByRole("button", { name: "Approvals: ask", exact: true }).waitFor();
  const codingPrompt = "make a aplication, s'il te plaît: vytvoř result.cjs exporting 42, prüfe das Ergebnis.";
  const normal = await send(codingPrompt);
  assert.notEqual(normal.conversationId, introduction.conversationId, "Routing creates an isolated coding chat under the same colleague without losing source history.");
  assert.equal(intentCalls.filter(call => call.question === codingPrompt).length, 1, "The typo and multilingual prompt is routed by one mocked Jev intent judgment.");
  const first = await until(async () => (await api(`/api/tool-approvals?conversationId=${normal.conversationId}`)).approvals[0], "child write requires approval");
  assert.equal(first.tool, "write_file"); assert.equal(first.args.path, "result.cjs");
  assert.equal(first.parentRunId, normal.runId); assert.notEqual(first.runId, normal.runId);
  assert.equal(existsSync(resultPath), false, "The worker must not write before approval.");
  await approvalCard().getByText("The coding worker is requesting this action.", { exact: false }).waitFor();
  const workerActivity = page.getByRole("region", { name: "Coding worker activity", exact: true });
  await workerActivity.getByText("I am building result.cjs in the coding workspace now.", { exact: false }).waitFor();
  const codePanel = page.getByRole("complementary", { name: "Code review", exact: true });
  await page.getByRole("tab", { name: /^Code & files/ }).click();
  await codePanel.waitFor();
  await until(async () => (await codePanel.textContent()).includes("module.exports = 42;"), "the worker's pending file content is visible in the automatic code pane");
  await shot("worker-approval.png");
  if (codingTimelineOnly) await checkCodingTimelineScroll(normal.runId, workerActivity);
  if (workerPreviewOnly) await checkWorkerPreviewContinuity(normal.runId, workerActivity);
  await approve(first);
  const approved = [first], complete = await finishCoding(normal, approved);
  assert.equal(readFileSync(resultPath, "utf8"), source);
  const children = (await api(`/api/runs/${normal.runId}/workers`)).workers; assert.equal(children.length, 1);
  const child = children[0]; assert.equal(child.status, "completed"); assert.equal(child.model, "worker-model"); assert.equal(child.id, first.runId);
  if (codingTimelineOnly) {
    const dispatchRound = complete.messages.find(message => message.toolCalls?.some(call => call.name === "dispatch_coding_worker"));
    assert.equal(child.parentMessageId, dispatchRound.id, "Completed workers keep the exact same persisted dispatch anchor.");
    await assertCodingOrder(child.id, true);
  }
  const childSnapshot = await api(`/api/conversations/${child.conversation_id}`); assert.equal(childSnapshot.conversation.bot_id, worker.id);
  assert.ok(approved.some(item => item.runId === child.id && item.tool === "verify_task"));
  assert.ok(approved.some(item => item.runId === normal.runId && item.tool === "verify_task"), "The main bot's independent checks require their own approval.");
  const steps = complete.messages.flatMap(message => message.toolCalls || []).map(call => call.name);
  assert.deepEqual(steps, ["set_task_contract", "dispatch_coding_worker", "verify_task", "read_file", "verify_task"]);
  assert.ok(!childSnapshot.messages.flatMap(message => message.toolCalls || []).some(call => call.name === "review_answer"));
  await assertCodingJevNotApplicable(normal.runId); await assertCodingJevNotApplicable(child.id);
  const parentChecks = complete.messages.flatMap(message => message.toolCalls || []).filter(call => call.name === "verify_task");
  assert.equal(parentChecks.length, 2);
  assert.equal(parentChecks[0].state, "error");
  assert.match(parentChecks[0].detail, /read/i);
  assert.equal(parentChecks.at(-1).state, "done");
  assert.equal(approved.filter(item => item.runId === normal.runId && item.tool === "verify_task").length, 1, "The premature verification is rejected before approval or command execution.");
  const receipt = (await api(`/api/runs/${normal.runId}/receipt`)).receipt;
  assert.equal(receipt.verification.passed, true);
  assert.ok(receipt.verification.results.some(result => result.check.kind === "command" && result.passed));
  assert.ok(receipt.verification.results.some(result => result.passed && result.evidence?.stdout?.includes("FIXTURE_MODULE_CHECK_PASSED")), "The harness pins and executes the existing project test independently.");
  assert.equal(receipt.changes.length, 0, "The main bot must not claim the worker's file changes as its own.");
  assert.deepEqual(receipt.codingWorkers, [{ runId: child.id, conversationId: child.conversation_id, status: "completed", recordedChanges: 1 }]);
  const changes = (await api(`/api/file-changes?runId=${child.id}`)).changes;
  assert.equal(changes.length, 1); assert.equal(changes[0].path, "result.cjs");
  assert.ok(calls.find(call => call.model === "main-model" && call.action === "read_file").at >= child.ended);
  await page.locator(".sp-reply").filter({ hasText: "Parent independently reviewed result.cjs and its checks passed." }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  const details = page.locator(".sp-receipt").last();
  if (!await details.evaluate(element => element.open)) await details.locator("summary").click();
  await details.getByText(/0 main-bot changes · 1 recorded worker change/).waitFor();
  await details.getByText("Jev: Not applicable", { exact: true }).waitFor();
  await details.getByText("Code is checked by the orchestrator and tests. See their results below.", { exact: true }).waitFor();
  await shot("parent-reviewed.png");
  // A generated Markdown file link must open the side panel, never replace the Electron shell with Next 404.
  const shellUrl = page.url(), composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Unsent draft survives artifact links");
  const workerFileRequest = page.waitForRequest(request => request.url().includes("/api/workspace?") && new URL(request.url()).searchParams.get("file") === "result.cjs");
  await workerActivity.getByRole("button", { name: "Worker source", exact: true }).click();
  assert.equal(new URL((await workerFileRequest).url()).searchParams.get("runId"), child.id, "Worker Markdown resolves against the worker's own durable run.");
  await until(async () => (await codePanel.textContent()).includes(source.trim()), "worker source link opens its code");
  const parentReply = page.locator(`.sp-bot-response[data-bot-id="${main.id}"]`).filter({ hasText: "Parent independently reviewed" });
  const htmlRequest = page.waitForRequest(request => request.url().includes("/api/workspace?") && new URL(request.url()).searchParams.get("file") === "todo.html");
  await parentReply.getByRole("button", { name: "todo.html", exact: true }).click();
  assert.equal(new URL((await htmlRequest).url()).searchParams.get("runId"), normal.runId);
  await until(async () => (await codePanel.textContent()).includes("Todo preview fixture"), "reported todo.html link opens its source");
  const openedArtifacts = [];
  await page.route("**/api/artifacts", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    openedArtifacts.push(route.request().postDataJSON()); await route.fulfill({ json: { opened: true } });
  });
  await codePanel.getByRole("button", { name: "Open todo.html in default app", exact: true }).click();
  await until(() => openedArtifacts.length === 1, "HTML keeps its explicit default-app action");
  assert.deepEqual(openedArtifacts[0], { file: "todo.html", root: workspace, runId: normal.runId });
  await page.unroute("**/api/artifacts");
  await shot("generated-html-link.png");
  await parentReply.getByRole("button", { name: "Missing file", exact: true }).click();
  await codePanel.getByRole("alert").waitFor();
  await page.getByRole("button", { name: "Close task panel", exact: true }).click();
  assert.equal(page.url(), shellUrl); assert.equal(await composer.inputValue(), "Unsent draft survives artifact links");
  await parentReply.getByRole("link", { name: "Documentation", exact: true }).click();
  await until(async () => (await app.evaluate(() => globalThis.__fixtureExternalLinks)).includes("https://example.com/docs"), "external docs use the native external-link policy");
  assert.equal(page.url(), shellUrl); assert.equal(await composer.inputValue(), "Unsent draft survives artifact links");
  assert.equal(await activeBot(colleague).isVisible(), true);
  await composer.fill("");
  proof.artifactLinks = { todoHtmlPreview: true, workerRunId: child.id, parentRunId: normal.runId, explicitDefaultAppAction: true, missingFileKeptShell: true, draftPreserved: true, externalLinksPreserved: true };
  console.log("PASS: generated file links open a run-bound preview and cannot navigate away from chat.");
  const codingDetails = workerActivity.getByRole("button", { name: "Open coding details", exact: true });
  const originalTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  const detailStyles = {};
  for (const theme of ["light", "dark", "black"]) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    const styles = await codingDetails.evaluate(button => {
      const reference = document.createElement("span");
      reference.style.cssText = "background:var(--sp-surface);color:var(--sp-ink)"; document.body.append(reference);
      const actual = getComputedStyle(button), themed = getComputedStyle(reference);
      const values = { background: actual.backgroundColor, expectedBackground: themed.backgroundColor,
        color: actual.color, expectedColor: themed.color, radius: actual.borderTopLeftRadius, padding: actual.paddingLeft };
      reference.remove(); return values;
    });
    assert.equal(styles.background, styles.expectedBackground, `${theme}: coding details uses the application surface instead of a native white button.`);
    assert.equal(styles.color, styles.expectedColor, `${theme}: coding details keeps readable themed text.`);
    assert.ok(parseFloat(styles.radius) >= 6); assert.ok(parseFloat(styles.padding) >= 7);
    detailStyles[theme] = styles;
    if (theme === "dark") { await codingDetails.scrollIntoViewIfNeeded(); await shot("coding-details-dark.png"); }
  }
  await page.evaluate(theme => { if (theme) document.documentElement.dataset.theme = theme; else delete document.documentElement.dataset.theme; }, originalTheme);
  assert.equal(childSnapshot.conversation.delegation.parentConversationId, normal.conversationId);
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith(`/api/conversations/${child.conversation_id}`) && response.request().method() === "GET"),
    codingDetails.click(),
  ]);
  const delegatedBanner = page.getByRole("region", { name: "Delegated session", exact: true });
  await delegatedBanner.getByText("Delegated session · Read-only", { exact: true }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).count(), 0);
  await delegatedBanner.getByRole("button", { name: "← Back to parent chat", exact: true }).waitFor();
  await shot("coding-details-return.png");
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith(`/api/conversations/${normal.conversationId}`) && response.request().method() === "GET"),
    delegatedBanner.getByRole("button", { name: "← Back to parent chat", exact: true }).click(),
  ]);
  await workerActivity.locator(`[data-worker-run="${child.id}"]`).waitFor();
  if (codingTimelineOnly) { await assertCodingOrder(child.id, true); proof.codingTimeline.orderSurvivesReopen = true; }
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  proof.codingDetails = { label: "Open coding details", styles: detailStyles, childConversationId: child.conversation_id, returnedToParentConversationId: normal.conversationId };
  proof.completed = { ...normal, sourceConversationId: introduction.conversationId, visibleBotId: colleague.id, childRunId: child.id,
    autoRouted: true, routingConfirmed: true, noSavedCodingConfiguration: true, jevReview: "not_applicable", priorChatTextNotTransferred: true, multilingualTypoPrompt: codingPrompt, liveWorkerProse: true, liveCodePreview: true, steps,
    approved: approved.map(({ id, runId, parentRunId, tool }) => ({ id, runId, parentRunId, tool })), checksPassed: true, changeId: changes[0].id };
  console.log("PASS: confirmed routing, live worker text/code, child approval and independent source review.");
  if (shortCheck) {
    const reopenedDetails = page.locator(".sp-receipt").last();
    if (!await reopenedDetails.evaluate(element => element.open)) await reopenedDetails.locator("summary").click();
    await checkReceiptScroll(reopenedDetails);
    console.log(codingTimelineOnly ? "PASS: handoff, worker and main review stay chronological; polling respects scroll intent and pending review stays explicit." : "PASS: interrupted worker prose stays visible with its warning, repairs append, and Run details scroll normally.");
  } else {
  const hostedDirect = await send("HOSTED_CURRENT: Explain the module here without delegating.", false, colleague);
  await ordinaryFinished(hostedDirect);
  assert.equal(hostedDirect.conversationId, normal.conversationId, "An explanation keeps the source-owned chat without activating orchestration.");
  assert.equal(await page.locator(".sp-coding-mode").count(), 0, "A direct reply must not claim the earlier coding team is reviewing it.");
  proof.hostedCurrentBot = { ...hostedDirect, answeredBySourceBotDirectly: true, noStaleReviewLabel: true };

  await selectBot(worker);
  await selectBot(colleague);
  await page.getByText("The selected colleague answers this request directly.", { exact: true }).waitFor();
  await page.getByRole("region", { name: "Coding worker activity", exact: true }).locator(`[data-worker-run="${child.id}"]`).waitFor();
  assert.equal(await page.locator(".sp-coding-mode").count(), 0, "Reopening the chat preserves earlier coding work without mislabelling the direct latest reply.");
  proof.hostedCurrentBot.historicalWorkerActivityRestored = true;
  const continuedPrompt = "CONTINUE_CODE: otestuj to ještě jednou, bez změny výsledku.";
  const contextual = await send(continuedPrompt, true, colleague, { transfer: null });
  assert.equal(contextual.conversationId, normal.conversationId, "A contextual implementation follow-up keeps the source-owned chat and its context.");
  const continued = await finishCoding(contextual);
  const continuedChildren = (await api(`/api/runs/${contextual.runId}/workers`)).workers;
  assert.equal(continuedChildren.length, 1); assert.equal(continuedChildren[0].status, "completed");
  assert.equal(JSON.parse(continued.runs.at(-1).bot_snapshot).id, main.id);
  assert.equal((await api(`/api/runs/${contextual.runId}/receipt`)).receipt.verification.passed, true);
  await assertCodingJevNotApplicable(contextual.runId); await assertCodingJevNotApplicable(continuedChildren[0].id);
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  proof.contextualCoding = { ...contextual, childRunId: continuedChildren[0].id, afterOrdinaryExplanation: true, keptOriginalChat: true, independentlyReviewed: true };
  await selectBot(colleague);
  await page.getByText("The selected colleague answers this request directly.", { exact: true }).waitFor();
  await newChat();
  const intentBeforeOverride = intentCalls.length;
  const direct = await send("DIRECT_CURRENT: code me app exporting 42, but remain with this bot and do not delegate.", false);
  await ordinaryFinished(direct);
  assert.equal(intentCalls.length, intentBeforeOverride + 1, "The automatic decision honors the user's explicit request to stay.");
  assert.equal(await activeBot(colleague).isVisible(), true);
  proof.currentBotOverride = { ...direct, stayedWithBotId: colleague.id, explicitPromptHonored: true };
  await newChat();
  const declined = await send("STAY_TRANSFER: make a aplication exporting 42.", false, colleague, { transfer: worker, decision: "stay" });
  await ordinaryFinished(declined);
  assert.equal(await activeBot(colleague).isVisible(), true, "Declining a coding route keeps the selected colleague and its model.");
  const declinedSnapshot = await api(`/api/conversations/${declined.conversationId}`);
  const declinedBot = JSON.parse(declinedSnapshot.runs.at(-1).bot_snapshot);
  assert.equal(declinedBot.id, colleague.id); assert.equal(declinedBot.handoffs, false);
  proof.declinedCodingTransfer = { ...declined, stayedWithBotId: colleague.id, model: colleague.model, noWorkerCreated: true, handoffsDisabledForRun: true };
  console.log("PASS: contextual coding, direct explanations, explicit stay and historical worker activity after reopening.");

  for (const [marker, text] of [["ROUTING_UNCERTAIN", "Automatic task routing was uncertain"], ["ROUTING_OUTAGE", "Task routing with the selected model was unavailable"]]) {
    await newChat();
    const fallbackBefore = fallbackCalls.length;
    const ordinary = await send(`${marker}: help with this unspecified task.`, false);
    await ordinaryFinished(ordinary);
    assert.equal(await activeBot(colleague).isVisible(), true);
    const notice = page.locator(".sp-coding-routing-notice");
    await notice.waitFor(); assert.ok((await notice.textContent()).includes(text));
    assert.equal(await notice.getAttribute("role"), "status");
    assert.equal(fallbackCalls.length - fallbackBefore, marker === "ROUTING_OUTAGE" ? 1 : 0,
      "Only unavailable Jev may try one bounded current-model decision; uncertainty is not overridden.");
    if (marker === "ROUTING_OUTAGE") assert.equal(fallbackCalls.at(-1).model, colleague.model);
    proof[marker] = { ...ordinary, stayedWithBotId: colleague.id, neutralNotice: await notice.textContent(), fallbackRequests: fallbackCalls.length - fallbackBefore };
  }
  await newChat();
  assert.equal(await page.locator(".sp-coding-routing-notice").count(), 0, "The prior routing notice does not leak into a new chat.");
  const report = await send("SPECIALIST_REPORT: Write a concise report about solar power.", false, specialist, { transfer: specialist });
  await ordinaryFinished(report);
  assert.equal(await activeBot(specialist).isVisible(), true);
  await page.getByText("The writing specialist delivers the requested solar-power report.", { exact: true }).waitFor();
  assert.equal(await transferDialog().isVisible(), false, "An accepted specialist transfer closes its confirmation.");
  proof.nonCodingSpecialist = { ...report, selectedBotId: specialist.id, model: specialist.model, routingConfirmed: true };
  console.log("PASS: neutral uncertainty/outage fallbacks and confirmed noncoding specialist selection.");

  await selectBot(colleague);
  await newChat();
  const chatCountBeforeNavigation = chatRequests.length;
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("NAV_CANCEL: make a aplication. I will navigate before the intent judgment returns.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await until(() => heldIntent.started, "the coding classification is in flight");
  await newChat();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("This new draft must survive the stale routing response.");
  heldIntent.release();
  await until(() => heldIntent.released, "held classification was released");
  await page.waitForTimeout(500);
  assert.equal(chatRequests.length, chatCountBeforeNavigation, "A stale coding classification cannot submit a chat after navigation.");
  assert.equal(await activeBot(colleague).isVisible(), true, "A stale coding classification must not switch to the worker.");
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "This new draft must survive the stale routing response.");
  proof.navigationCancelledIntent = { noChatRequest: true, preservedNewDraft: true, stayedWithBotId: colleague.id };
  console.log("PASS: navigation invalidates a delayed intent judgment and preserves the new draft.");

  await newChat();
  const cancelled = await send("CANCEL_WORKER: dispatch a worker and wait. I will stop this task while that worker is reading its model stream.");
  await until(() => held.started, "worker's real model stream is open");
  const runningChild = (await api(`/api/runs/${cancelled.runId}/workers`)).workers[0]; assert.equal(runningChild.status, "running");
  await shot("worker-running.png");
  await page.getByRole("button", { name: "Stop agent", exact: true }).click();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor({ timeout: 20000 });
  const stopped = await until(async () => {
    const rootRun = (await api(`/api/conversations/${cancelled.conversationId}`)).runs.find(run => run.id === cancelled.runId);
    const childRun = (await api(`/api/runs/${cancelled.runId}/workers`)).workers.find(run => run.id === runningChild.id);
    return rootRun.status !== "running" && childRun.status !== "running" ? { rootRun, childRun } : null;
  }, "parent and child settle after Stop");
  assert.equal(stopped.rootRun.status, "stopped"); assert.equal(stopped.childRun.status, "stopped");
  await until(() => held.closed, "Stop aborts the worker HTTP stream");
  assert.equal((await api(`/api/tool-approvals?conversationId=${cancelled.conversationId}`)).approvals.length, 0);
  assert.equal(readFileSync(resultPath, "utf8"), source);
  assert.equal(calls.filter(call => call.cancelling && call.model === "worker-model").length, 1);
  assert.ok(!calls.some(call => call.cancelling && ["read_file", "verify_task", "parent_answer"].includes(call.action)), "A stopped parent must not continue after its worker returns.");
  proof.cancelled = { ...cancelled, childRunId: runningChild.id, parentStatus: stopped.rootRun.status, childStatus: stopped.childRun.status, workerStreamClosed: held.closed };
  // Reproduce the persisted ownership format from releases before source-owned
  // coding chats. Reopen it in the actual UI and Continue its pinned team.
  const legacyDb = new DatabaseSync(env.SPARK_CHAT_DB);
  try { legacyDb.prepare("UPDATE conversations SET bot_id=? WHERE id=?").run(worker.id, cancelled.conversationId); }
  finally { legacyDb.close(); }
  await page.reload(); await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  await selectBot(worker);
  await page.locator(".sp-run-result").last().getByRole("button", { name: "Continue task", exact: true }).waitFor();
  assert.equal((await api(`/api/conversations/${cancelled.conversationId}`)).conversation.bot_id, worker.id);
  proof.legacyWorkerOwned = { conversationId: cancelled.conversationId, reopenedUnderWorker: true, migrated: false };
  // Continue resumes the pinned task, rather than asking the router to choose a different team.
  const intentBeforeContinue = intentCalls.length;
  cancelRound = 1; held.started = false; held.closed = false;
  const stoppedDetails = page.locator(".sp-receipt").last();
  if (!await stoppedDetails.evaluate(element => element.open)) await stoppedDetails.locator("summary").click();
  const resumedRequest = page.waitForRequest(request => request.url().endsWith("/api/chat") && request.method() === "POST");
  const resumedResponse = page.waitForResponse(response => response.url().endsWith("/api/chat") && response.request().method() === "POST");
  await page.locator(".sp-run-result").last().getByRole("button", { name: "Continue task", exact: true }).click();
  const resumedBody = (await resumedRequest).postDataJSON(); assert.equal((await resumedResponse).status(), 200);
  assert.equal(resumedBody.conversationId, cancelled.conversationId); assert.equal(resumedBody.resume, true);
  assert.equal(resumedBody.model, "main-model"); assert.equal(intentCalls.length, intentBeforeContinue);
  assert.equal(await transferDialog().isVisible(), false, "Continue resumes the pinned team without asking to transfer again.");
  const resumedApprovals = [];
  await until(async () => {
    const pending = (await api(`/api/tool-approvals?conversationId=${cancelled.conversationId}`)).approvals[0];
    if (pending && !resumedApprovals.includes(pending.id)) { await approve(pending); resumedApprovals.push(pending.id); }
    return held.started;
  }, "the pinned team's resumed worker stream is open", 60000);
  const resumed = (await api(`/api/conversations/${cancelled.conversationId}`)).runs.at(-1);
  assert.notEqual(resumed.id, cancelled.runId); assert.equal(JSON.parse(resumed.bot_snapshot).id, main.id);
  const resumedChild = (await api(`/api/runs/${resumed.id}/workers`)).workers[0]; assert.equal(resumedChild.status, "running");
  await page.getByRole("button", { name: "Stop agent", exact: true }).click();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor({ timeout: 20000 });
  await until(async () => {
    const rootRun = (await api(`/api/conversations/${cancelled.conversationId}`)).runs.find(run => run.id === resumed.id);
    const childRun = (await api(`/api/runs/${resumed.id}/workers`)).workers.find(run => run.id === resumedChild.id);
    return rootRun.status === "stopped" && childRun.status === "stopped" && held.closed;
  }, "the resumed parent and worker stop cleanly");
  const originalTask = (await api(`/api/runs/${cancelled.runId}/receipt`)).receipt.task;
  const resumedTask = (await api(`/api/runs/${resumed.id}/receipt`)).receipt.task;
  assert.ok(originalTask?.taskId); assert.equal(resumedTask?.taskId, originalTask.taskId);
  assert.equal(JSON.parse(resumedChild.bot_snapshot).id, worker.id);
  assert.equal((await api(`/api/conversations/${cancelled.conversationId}`)).conversation.bot_id, worker.id);
  proof.legacyWorkerOwned.continuedWithOriginalTeam = true;
  assert.equal(intentCalls.length, intentBeforeContinue);
  proof.continuePinned = { conversationId: cancelled.conversationId, taskId: originalTask.taskId, runId: resumed.id, childRunId: resumedChild.id, noNewRoutingJudgment: true, originalReviewerModel: resumedBody.model, preflightApprovals: resumedApprovals.length };
  assertNoSavedCodingConfiguration();
  assert.ok(routingRequests.length > 0);
  assert.ok(routingRequests.every(request => request.checkCoding === undefined), "All new requests use the unified task router without a legacy opt-in flag.");
  // A native will-navigate cancellation leaves Playwright's locator auto-wait pending even when
  // Electron has stopped loading. Keep this last, and use real keyboard input to prove chat is editable.
  const guardedComposer = page.getByRole("textbox", { name: "Message", exact: true });
  await guardedComposer.fill("Draft survives native navigation guard");
  await page.evaluate(() => { const anchor = document.createElement("a"); anchor.href = "todo.html"; document.body.append(anchor); anchor.click(); anchor.remove(); });
  await until(async () => !await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isLoadingMainFrame()), "native guard cancels main-frame loading");
  assert.equal(page.url(), shellUrl); assert.equal(await guardedComposer.inputValue(), "Draft survives native navigation guard");
  assert.equal(await guardedComposer.isVisible(), true);
  await page.evaluate(() => document.querySelector('textarea[aria-label="Message"]').focus());
  await page.keyboard.press("End"); await page.keyboard.type(" and remains editable");
  assert.equal(await guardedComposer.inputValue(), "Draft survives native navigation guard and remains editable");
  await shot("native-navigation-keeps-chat.png");
  proof.artifactLinks.legacyNavigationBlocked = true;
  proof.artifactLinks.nativeGuardKeepsComposerEditable = true;
  // Programmatic loadURL simulates an unexpected route reached before the guard or through client routing.
  await app.evaluate(async ({ BrowserWindow }, href) => { await BrowserWindow.getAllWindows()[0].loadURL(href); }, url + "/missing-spark-page");
  await page.getByRole("heading", { name: "This page is not part of Spark", exact: true }).waitFor();
  await shot("missing-page-return.png");
  await page.getByRole("link", { name: "Return to chat", exact: true }).click();
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/");
  assert.equal((await api(`/api/conversations/${normal.conversationId}`)).conversation.id, normal.conversationId, "Return from 404 never removes persisted conversations.");
  proof.artifactLinks.returnFromUnexpectedPage = true;
  }
  assert.deepEqual(errors, []); assert.deepEqual(providerErrors, []);
  proof.calls = calls; proof.intentCalls = intentCalls; proof.consoleErrors = errors;
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2) + "\n");
  console.log(codingTimelineOnly ? "Coding timeline regression passed." : workerPreviewOnly ? "Worker preview regression passed." : "Coding orchestration: clean-profile automatic routing, contextual coding, noncoding specialist, neutral fallback, live worker output, Jev Not applicable, stale navigation, child-bound Ask approvals, source-read recovery and parent Stop passed.");
} catch (error) {
  if (page && !page.isClosed()) await shot("failure.png").catch(() => {});
  if (url) {
    const snapshots = await Promise.all([...new Set(chatRequests.map(request => request.conversationId))].map(async id => {
      try { return await api(`/api/conversations/${id}`); } catch { return { id, unavailable: true }; }
    }));
    mkdirSync(output, { recursive: true }); writeFileSync(join(output, "failure-records.json"), JSON.stringify(snapshots, null, 2));
  }
  console.error({ error: String(error), errors, providerErrors, calls, proof }); throw error;
} finally { heldIntent.release?.(); await stop(); await provider.close(); temp.cleanup(); }
