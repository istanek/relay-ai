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
// 2026-11-12: the contract as set_task_contract takes it since efe5ef3 of 2026-11-10 (docs/HARNESS.md, section 3):
// requirements, each with its kind and its own checks. The old lists (scope, constraints, decisions, risks, acceptance
// and one list of checks) are refused with "set_task_contract.requirements is required", and without a contract no
// worker starts. A requirement counts only when a check of its own can prove it, so each line of the scroll fixture
// has one too. The workspace's own test (package.json above) is not written here: a coordinator may not author a
// command check, and the harness discovers that test and runs it with every verification (section 9).
const contract = {
  objective: "Produce a module exporting 42 and independently verify it",
  requirements: [
    { requirement: "The module exports the number 42", kind: "artifact", checks: [
      { kind: "file_exists", target: "result.cjs", description: "Result exists" },
      { kind: "file_contains", target: "result.cjs", expected: "module.exports = 42", description: "Module exports the requested number" }] },
    ...(shortCheck ? Array.from({ length: 11 }, (_, index) => ({ kind: "artifact",
      requirement: `Review scroll fixture criterion ${index + 1}: keep the recorded module implementation and its original checks visible. Retain the original acceptance evidence and display the main review separately from the worker's implementation.`,
      checks: [{ kind: "file_exists", target: "result.cjs", description: `Scroll fixture criterion ${index + 1}: the recorded module is kept` }] })) : []),
  ],
};
const errors = [], providerErrors = [], calls = [], intentCalls = [], fallbackCalls = [], chatRequests = [], conversationRequests = [], routingRequests = [], proof = {}, held = { started: false, closed: false };
const heldIntent = { started: false, released: false, release: null };
// The colleague's answer to the request that carries this marker waits until the check lets it go (see the routing notices).
const heldAnswer = { marker: "", waiting: [] };
const descriptions = { main: "Coordinates specialists and independently reviews software.", worker: "Builds and debugs software applications.",
  colleague: "Explains mathematics and physics.", specialist: "Writes reports and edits prose." };
const parentDispatchText = "I am handing the implementation to Fixture worker. I will review the result afterward.";
const parentReviewText = "The worker has returned. I am reading the saved source before accepting the task.";
const directExplanation = "The coordinator explains the module directly without starting the coding team.";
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
      // 2026-11-12: there is no continue_code option to answer with. Since a43e354 of 2026-11-04 a chat that has a
      // coding team is not judged again (docs/CODING-ORCHESTRATION.md, "Applying the route"): the follow-up below
      // is recognised by a local pattern, and the check asserts below that no judgment was asked for it.
      if (question.includes("DIRECT_CURRENT")) choice = "stay";
      values.task_route = { choice, p: .99 };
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
      const answer = () => reply(response, { content: "The selected colleague answers this request directly." });
      if (heldAnswer.marker && JSON.stringify(body.messages).includes(heldAnswer.marker)) { heldAnswer.waiting.push(answer); return; }
      return answer();
    }
    const currentRequest = body.messages.findLast(message => message.role === "user")?.content;
    // 2026-11-12: in a chat with a coding team, a request to explain is an ordinary request to the coordinator
    // (a43e354 of 2026-11-04: approvedOwner in app/api/chat/route.ts; docs/CODING-ORCHESTRATION.md, "Applying the
    // route"). It used to be answered by the bot that hosted the chat. No team is started for it.
    if (body.model === "main-model" && typeof currentRequest === "string" && currentRequest.includes("HOSTED_CURRENT")) {
      assert.ok(!body.tools?.some(tool => tool.function.name === "dispatch_coding_worker"), "An explanation is not a coding run: the coordinator gets no worker to dispatch.");
      call.action = "direct_coordinator_answer";
      return reply(response, { content: directExplanation });
    }
    if (body.model === "worker-model") {
      if (cancelling) {
        assert.ok(body.tools?.some(tool => tool.function.name === "write_file"));
        assert.ok(!body.tools?.some(tool => ["dispatch_coding_worker", "delegate_tasks", "set_task_contract"].includes(tool.function.name)));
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
      // 2026-11-12: a worker's verify_task that passes ends its batch (closeVerifiedWorkerBatch in
      // lib/agent/runLoopCompletion.ts, 47c23ac of 2026-11-07), and the closing turn that asks for its handback is
      // sent without tools (prepareClosing; docs/HARNESS.md, sections 8 and 10). The worker's tools are therefore
      // required wherever it still acts, and the closing turn must carry none.
      if (action) assert.ok(body.tools?.some(tool => tool.function.name === "write_file"));
      else assert.ok(!body.tools?.length, "The worker's handback after its verify_task is a closing turn without tools.");
      assert.ok(!body.tools?.some(tool => ["dispatch_coding_worker", "delegate_tasks", "set_task_contract"].includes(tool.function.name)));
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
      // 2026-11-12: the coordinator's own verify_task after the read is gone from this list. Since 5c72e55 of
      // 2026-11-05 the harness runs it itself as soon as the reads satisfy the review gate
      // (runInspectedCodingVerification in lib/agent/runLoopCompletion.ts; docs/CODING-ORCHESTRATION.md, "The review
      // gate"), so the coordinator's next request starts from real results. The recorded steps asserted below are
      // the same five; the last verify_task is now the harness's.
      { name: "read_file", args: { path: "result.cjs" } },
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
  SPARK_TASK_MAX_ROUNDS: "60", AGENT_MAX_RUN_SECONDS: "180", OLLAMA_LAN_DISCOVERY: "false", SPARK_TEAM_VIEW_ON_TASK: "open", TYPESAFE_ENABLED: "true", TYPESAFE_BASE_URL: provider.url, AGENT_AUTO_LEARN: "false",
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
  // 2026-12-19: collapsed here again, as before the redesign. The redesign (840a18e) had given a waiting card the whole
  // chat panel, and this ran for a while with the card taken out of the page. On the owner's word the card stands
  // between the transcript and the message box again (assertCardBesideConversation below), so the transcript is
  // scrolled above the waiting card, as when this was written.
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
  // 2026-12-19: the redesigned header (840a18e) names a chat only once it exists, and not in a heading
  // (app/page.tsx: "activeId && … <span className="sp-page-title">"), so a new chat has no "New chat" heading to wait
  // for. What says that the chat is new and empty is the heading of its start, as scripts/ui-real-services.mjs waits
  // for it (app/ChatStart.tsx, shown while the chat has no turn; ".sp-chat-empty" in app/page.tsx).
  await page.locator(".sp-chat-empty").getByRole("heading", { name: "What would you like to prepare?", exact: true }).waitFor();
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
  assert.equal(sent.codingTask === true, coding); assert.equal(sent.model, options.model ?? (coding ? "main-model" : directBot.model)); assert.equal(sent.endpoint, "test");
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
    // 2026-12-19: the team's label is waited for on screen here again, after the run's record, as before the redesign.
    // The redesign (840a18e) had hidden it with the message box while an approval card stood in the chat, and the
    // worker's first request for approval can be there by now, so for a while this check read the label earlier and only
    // counted it here. On the owner's word the card stands above the message box again and hides nothing under it
    // (app/relay.css), so the label is on screen with or without a card.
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
// 2026-12-19: a waiting approval card stands between the transcript and the message box again, as before the redesign.
// The owner's word: "Karta schválení zakrývá konverzaci i pole zprávy … tohle bych potreboval opravit." The redesign
// (840a18e) had given the card the whole chat panel and hidden the transcript and the message box beside it, and for a
// while this check read the worker's prose with the card taken out of the page (whileApprovalCardIsAway, gone with
// this). It reads the prose under a waiting card again, as it did before the redesign, and measures here what the
// owner asked for: the transcript keeps room above the card and scrolls, the message box stays under it with its Stop,
// and all three are in the window with the card's answers on it. In a window too narrow for two panes the chat with
// its card still takes the place of the panel (docs/ARCHITECTURE.md, "Desktop workspace": "A pending ToolApproval takes
// precedence"); this window is wide enough for both.
async function assertCardBesideConversation() {
  const boxes = await page.evaluate(() => {
    const box = selector => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return rect ? { top: Math.round(rect.top), bottom: Math.round(rect.bottom), height: Math.round(rect.height) } : null;
    };
    return { transcript: box(".sp-panel > .sp-stream"), card: box(".sp-panel .sp-tool-approval"), answers: box(".sp-tool-approval > footer"),
      messageBox: box(".sp-panel .sp-composer"), window: window.innerHeight };
  });
  const measured = JSON.stringify(boxes);
  assert.ok(boxes.transcript && boxes.card && boxes.answers && boxes.messageBox, `The transcript, the card and the message box are all drawn: ${measured}`);
  assert.ok(boxes.transcript.height >= 60, `The transcript keeps room to be read above a waiting approval card: ${measured}`);
  assert.ok(boxes.transcript.bottom <= boxes.card.top + 1 && boxes.card.bottom <= boxes.messageBox.top + 1,
    `The card stands under the transcript and above the message box: ${measured}`);
  assert.ok(boxes.card.top >= 0 && boxes.answers.bottom <= boxes.card.bottom + 1 && boxes.messageBox.bottom <= boxes.window + 1,
    `The card, its answers and the message box are in the window without scrolling: ${measured}`);
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  assert.equal(await message.isVisible() && await message.isEditable(), true, "The message box stays usable while an approval card waits.");
  assert.equal(await page.getByRole("button", { name: "Stop agent", exact: true }).isVisible(), true, "The message box keeps the chat's Stop while a card waits.");
  return boxes;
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
        // 2026-11-12: the note names what the main bot is doing from its recorded phase since a43e354 of 2026-11-04
        // (codingWorkerPhase in lib/team/codingTranscript.ts): "is reviewing the result" while it verifies, as here,
        // "is continuing the task" otherwise. It used to say "is still reviewing the result" in every case.
        // 2026-12-19: read with the approval card on screen again, as before the redesign: the main bot's verify_task
        // is waiting for its approval here, and its card stands under the transcript, not in its place.
        await activity.getByText("The coding step has ended. Fixture reviewer is reviewing the result; the task is not finished.", { exact: true }).waitFor();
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
  // 2026-11-12: the coding request starts in a new chat. Since a43e354 of 2026-11-04 a chat of another bot that
  // already holds a user message stays as it is ("Intake chooses ownership once", lib/team/taskRouting.ts;
  // docs/CODING-ORCHESTRATION.md, "Decided without a judgment"): sent after the introduction in the same chat, this
  // prompt is answered by the colleague and no choice of who writes the code is offered, which is what the wait for
  // that dialog ran out on. A new chat is the boundary for a different team.
  await newChat();
  const normal = await send(codingPrompt);
  assert.notEqual(normal.conversationId, introduction.conversationId, "Routing creates an isolated coding chat under the same colleague without losing source history.");
  assert.equal(intentCalls.filter(call => call.question === codingPrompt).length, 1, "The typo and multilingual prompt is routed by one mocked Jev intent judgment.");
  const first = await until(async () => {
    const pending = (await api(`/api/tool-approvals?conversationId=${normal.conversationId}`)).approvals[0];
    if (pending) return pending;
    // 2026-11-12: when no worker is coming, say why instead of waiting out the time. Up to the worker's first write
    // the coordinator has recorded the contract and dispatched; neither step may be refused, and its run goes on.
    const snapshot = await api(`/api/conversations/${normal.conversationId}`), root = snapshot.runs.find(run => run.id === normal.runId);
    const refused = snapshot.messages.flatMap(message => message.toolCalls || []).find(call => call.state === "error");
    assert.ok(!refused, `The coordinator's ${refused?.name} was refused before any worker started: ${refused?.detail}`);
    assert.equal(root.status, "running", `The coding run ended before its worker asked to write: ${root.error}`);
    return null;
  }, "child write requires approval");
  assert.equal(first.tool, "write_file"); assert.equal(first.args.path, "result.cjs");
  assert.equal(first.parentRunId, normal.runId); assert.notEqual(first.runId, normal.runId);
  assert.equal(existsSync(resultPath), false, "The worker must not write before approval.");
  await approvalCard().getByText("The coding worker is requesting this action.", { exact: false }).waitFor();
  const workerActivity = page.getByRole("region", { name: "Coding worker activity", exact: true });
  // 2026-12-19: the worker's prose is read while its approval card waits, as before the redesign (see
  // assertCardBesideConversation). The card is asserted above; the lines after the wait measure where it stands.
  await workerActivity.getByText("I am building result.cjs in the coding workspace now.", { exact: false }).waitFor();
  proof.approvalBesideConversation = await assertCardBesideConversation();
  await shot("approval-beside-conversation.png");
  const codePanel = page.getByRole("complementary", { name: "Code review", exact: true });
  // 2026-12-19: the tab is named "Files" since the redesign (app/TaskPanel.tsx, tabs; it was "Code & files"), found as
  // the redesign's own checks find it (scripts/ui-artifacts.mjs). With the window wide enough for the panel beside the
  // chat, as here, it stays beside the approval card.
  await page.getByRole("tab", { name: /^Files\b/ }).click();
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
  // 2026-11-12: a link to an HTML file in an answer is itself the action that opens the page in the default app,
  // named "Open <file> in default app" (a43e354 of 2026-11-04, app/ChatMarkdownLink.tsx; release notes 2.5.0-rc.1:
  // "Output links distinguish browser previews, images, downloadable documents and source files"). It used to open
  // the page's source in the side panel, which had that button. A source file still opens the panel (the worker's
  // link above); what is asserted for HTML is the same as before: the file, the parent's own run and its workspace,
  // and a missing file that reports its error where it was asked for without leaving the chat.
  const openedArtifacts = [];
  await page.route("**/api/artifacts", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    openedArtifacts.push(route.request().postDataJSON()); await route.fulfill({ json: { opened: true } });
  });
  await parentReply.getByRole("button", { name: "Open todo.html in default app", exact: true }).click();
  await until(() => openedArtifacts.length === 1, "the reported todo.html link opens the page in the default app");
  assert.deepEqual(openedArtifacts[0], { file: "todo.html", root: workspace, runId: normal.runId });
  await page.unroute("**/api/artifacts");
  assert.ok((await codePanel.textContent()).includes(source.trim()), "An HTML link does not replace what the side panel shows.");
  await shot("generated-html-link.png");
  await parentReply.getByRole("button", { name: "Open missing.html in default app", exact: true }).click();
  await parentReply.getByRole("alert").waitFor();
  await page.getByRole("button", { name: "Close task panel", exact: true }).click();
  assert.equal(page.url(), shellUrl); assert.equal(await composer.inputValue(), "Unsent draft survives artifact links");
  await parentReply.getByRole("link", { name: "Documentation", exact: true }).click();
  await until(async () => (await app.evaluate(() => globalThis.__fixtureExternalLinks)).includes("https://example.com/docs"), "external docs use the native external-link policy");
  assert.equal(page.url(), shellUrl); assert.equal(await composer.inputValue(), "Unsent draft survives artifact links");
  assert.equal(await activeBot(colleague).isVisible(), true);
  await composer.fill("");
  proof.artifactLinks = { todoHtmlOpenedFromAnswer: true, workerRunId: child.id, parentRunId: normal.runId, explicitDefaultAppAction: true, missingFileKeptShell: true, draftPreserved: true, externalLinksPreserved: true };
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
    // 2026-11-12: Run details mounts its contents only while it is open (5aecc14 of 2026-11-05,
    // app/RunReceiptView.tsx), a moment after the click. Wait for the long list this fixture scrolls through, or the
    // scroll below is measured on an empty box.
    await reopenedDetails.getByText(/Review scroll fixture criterion 11:/).first().waitFor();
    await checkReceiptScroll(reopenedDetails);
    console.log(codingTimelineOnly ? "PASS: handoff, worker and main review stay chronological; polling respects scroll intent and pending review stays explicit." : "PASS: interrupted worker prose stays visible with its warning, repairs append, and Run details scroll normally.");
  } else {
  // 2026-11-12: in a chat that has a coding team, a later message is no longer judged by Jev (a43e354 of
  // 2026-11-04; docs/CODING-ORCHESTRATION.md, "Applying the route"). A request to explain is an ordinary request to
  // the coordinator, so its model answers and not the colleague's; a request for a change starts a coding run with
  // the same team, recognised by a local pattern (codingFollowUpAction in lib/team/codingRequest.ts). The old
  // follow-up, "otestuj to ještě jednou, bez změny výsledku", asks for no change, and reached the team only through
  // Jev's continue_code option, which that commit removed: the follow-up now asks for one ("uprav to").
  const judgmentsBeforeFollowUps = intentCalls.length;
  const hostedDirect = await send("HOSTED_CURRENT: Explain the module here without delegating.", false, colleague, { model: "main-model" });
  await ordinaryFinished(hostedDirect);
  assert.equal(hostedDirect.conversationId, normal.conversationId, "An explanation keeps the source-owned chat without activating orchestration.");
  assert.equal(JSON.parse((await api(`/api/conversations/${hostedDirect.conversationId}`)).runs.find(run => run.id === hostedDirect.runId).bot_snapshot).id, main.id,
    "The explanation is the coordinator's ordinary answer in the colleague's chat.");
  await page.getByText(directExplanation, { exact: true }).waitFor();
  assert.equal(await page.locator(".sp-coding-mode").count(), 0, "A direct reply must not claim the earlier coding team is reviewing it.");
  proof.hostedCurrentBot = { ...hostedDirect, answeredByCoordinatorDirectly: true, noStaleReviewLabel: true };

  await selectBot(worker);
  await selectBot(colleague);
  await page.getByText(directExplanation, { exact: true }).waitFor();
  await page.getByRole("region", { name: "Coding worker activity", exact: true }).locator(`[data-worker-run="${child.id}"]`).waitFor();
  assert.equal(await page.locator(".sp-coding-mode").count(), 0, "Reopening the chat preserves earlier coding work without mislabelling the direct latest reply.");
  proof.hostedCurrentBot.historicalWorkerActivityRestored = true;
  const continuedPrompt = "CONTINUE_CODE: uprav to a otestuj ještě jednou, bez změny výsledku.";
  const contextual = await send(continuedPrompt, true, colleague, { transfer: null });
  assert.equal(contextual.conversationId, normal.conversationId, "A contextual implementation follow-up keeps the source-owned chat and its context.");
  assert.equal(intentCalls.length, judgmentsBeforeFollowUps, "A chat that has its coding team is not routed again: neither the explanation nor the follow-up asked for a judgment.");
  const continued = await finishCoding(contextual);
  const continuedChildren = (await api(`/api/runs/${contextual.runId}/workers`)).workers;
  assert.equal(continuedChildren.length, 1); assert.equal(continuedChildren[0].status, "completed");
  assert.equal(JSON.parse(continued.runs.at(-1).bot_snapshot).id, main.id);
  assert.equal((await api(`/api/runs/${contextual.runId}/receipt`)).receipt.verification.passed, true);
  await assertCodingJevNotApplicable(contextual.runId); await assertCodingJevNotApplicable(continuedChildren[0].id);
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  proof.contextualCoding = { ...contextual, childRunId: continuedChildren[0].id, afterOrdinaryExplanation: true, keptOriginalChat: true, independentlyReviewed: true };
  await selectBot(colleague);
  await page.getByText(directExplanation, { exact: true }).waitFor();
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
    // 2026-12-19: the notice stands under the message box, announced as a status, for as long as there is one, in a
    // chat that already has a run too, as before the redesign (app/page.tsx: "{codingRoutingNotice &&
    // <p className="sp-coding-routing-notice" role="status">"). The redesign (840a18e) had shown it there only while the
    // task worked or the chat had no run yet; f9c0630 took that condition away again. So it is read there twice with
    // the same three assertions: while the task works, for which the colleague's answer waits, and after the answer,
    // where this check read it before the redesign. The redesign's own addition stays as well: the Team view carries
    // the same text as a footnote (routingNote in app/TaskPanel.tsx, ".sp-team-footnote" in app/TeamActivityView.tsx),
    // required after the answer in the Team view that this check's profile opens with every task
    // (SPARK_TEAM_VIEW_ON_TASK above).
    heldAnswer.marker = marker;
    const ordinary = await send(`${marker}: help with this unspecified task.`, false);
    const notice = page.locator(".sp-coding-routing-notice");
    await notice.waitFor(); assert.ok((await notice.textContent()).includes(text));
    assert.equal(await notice.getAttribute("role"), "status");
    const neutralNotice = await notice.textContent();
    await until(() => heldAnswer.waiting.length > 0, "the colleague's answer waits while the routing notice is read");
    heldAnswer.marker = ""; for (const answer of heldAnswer.waiting.splice(0)) answer();
    await ordinaryFinished(ordinary);
    assert.equal(await activeBot(colleague).isVisible(), true);
    await notice.waitFor(); assert.ok((await notice.textContent()).includes(text));
    assert.equal(await notice.getAttribute("role"), "status");
    assert.equal(await notice.textContent(), neutralNotice, "The routing notice under the message box says after the answer what it said while the task worked.");
    await page.locator(".sp-team-footnote").filter({ hasText: text }).waitFor();
    assert.equal(fallbackCalls.length - fallbackBefore, marker === "ROUTING_OUTAGE" ? 1 : 0,
      "Only unavailable Jev may try one bounded current-model decision; uncertainty is not overridden.");
    if (marker === "ROUTING_OUTAGE") assert.equal(fallbackCalls.at(-1).model, colleague.model);
    proof[marker] = { ...ordinary, stayedWithBotId: colleague.id, neutralNotice, fallbackRequests: fallbackCalls.length - fallbackBefore };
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
  // 2026-12-19: the page's heading is "Page not found" since the redesign (app/not-found.tsx; it named Spark before).
  await page.getByRole("heading", { name: "Page not found", exact: true }).waitFor();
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
