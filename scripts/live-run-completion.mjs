// Opt-in genuine model + Electron regression. No route/provider stubs or personal chat copy.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { appWindow, launchFolder } from "../tests/helpers.mjs";

assert.equal(process.env.SPARK_LIVE_RUN_COMPLETION, "1", "Explicit genuine-model opt-in required");
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const stage = resolve(process.argv[2] || root), build = process.env.SPARK_BUILD_DIR || ".next-check";
const output = join(root, "tests/.tmp", `live-run-completion-${Date.now()}`);
const profile = join(output, "profile"), workspace = join(output, "workspace");
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
const installed = join(process.env.APPDATA, "spark-chat"), secretFiles = ["config.env", "config.secrets.json"];
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const sourceHashes = Object.fromEntries(secretFiles.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const proof = { buildId: readFileSync(join(stage, build, "BUILD_ID"), "utf8").trim(), stage, profile, workspace,
  actualElectronMain: true, realModel: { endpoint: "local", model: "glm-5.3-flash" }, routeMocks: false, providerMocks: false,
  copiedUserChats: false, learningEnabled: true, passed: false, checks: {} };
const proofPath = join(output, "proof.json");
let app, appProcess, page, phase = "prepare", conversationId;
const api = (path, body) => page.evaluate(async ({ path, body }) => {
  const response = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`Actual API ${path}: HTTP ${response.status}`);
  return response.json();
}, { path, body });
const logs = () => {
  const path = join(profile, "logs", "spark-chat.log");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } }) : [];
};
const snapshot = () => {
  const database = new DatabaseSync(join(profile, "spark-chat.db"), { readOnly: true });
  try {
    return database.prepare("SELECT id,status,started,ended,receipt FROM runs WHERE conversation_id=? ORDER BY started,rowid").all(conversationId)
      .map(run => ({ ...run, receipt: JSON.parse(run.receipt || "null") }));
  } finally { database.close(); }
};
try {
  for (const name of secretFiles) if (sourceHashes[name]) copyFileSync(join(installed, name), join(profile, name));
  const encryptedKey = JSON.parse(readFileSync(join(installed, "Local State"), "utf8")).os_crypt?.encrypted_key;
  assert.equal(typeof encryptedKey, "string");
  writeFileSync(join(profile, "Local State"), JSON.stringify({ os_crypt: { encrypted_key: encryptedKey } }));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
    SPARK_CHAT_DB: join(profile, "spark-chat.db"), SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"),
    SPARK_AGENT_HOME: join(profile, "agent"), SPARK_LOG_DIR: join(profile, "logs"), AGENT_WORKSPACE: workspace,
    AGENT_AUTO_LEARN: "true", OLLAMA_LAN_DISCOVERY: "false", SPARK_MCP_HIDDEN: "*", SPARK_MCP_SERVERS: "",
    OBSIDIAN_VAULT: "", X_SEARCH_ENDPOINT: "", IMAGE_GENERATOR_ENDPOINT: "", REDUCER_ENDPOINT: "", REDUCER_MODEL: "",
    LLAMA_MODEL_DIRS: join(output, "no-managed-models"), LLM_MODEL: "glm-5.3-flash" });
  phase = "launch";
  app = await _electron.launch({ executablePath: join(stage, "node_modules/electron/dist/electron.exe"),
    args: [join(stage, "electron/main.js")], cwd: launchFolder(join(output, "launch")), env, timeout: 60000 });
  appProcess = app.process();
  page = await appWindow(app); page.setDefaultTimeout(30000);
  await page.getByRole("button", { name: "New chat", exact: true }).waitFor();
  proof.windowVisible = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith("http"));
    window.webContents.setBackgroundThrottling(false); window.show(); return window.isVisible();
  });
  assert.equal((await api("/api/conversations")).conversations.length, 0);
  const settings = await api("/api/agent-settings"), bots = (await api("/api/bots")).bots;
  const spark = bots.find(bot => bot.id === "spark"); assert.ok(spark);
  await api("/api/bots", { ...spark, endpoint: "local", model: "glm-5.3-flash" });
  await api("/api/agent-settings", { ...settings.settings, revision: settings.revision, typeSafeEnabled: false, maxRounds: 0,
    maxTaskRequests: 24, maxRunSeconds: 180, contextTokens: 32768, maxOutputTokens: 4096, approvalMode: "auto",
    reducerEndpoint: "", reducerModel: "" });
  await api("/api/agent-memory", { action: "learning", botId: "spark", enabled: true });
  assert.equal((await api("/api/agent-memory?botId=spark")).automaticLearning, true);
  await page.reload(); await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();

  phase = "actual-ui-routing-cancel";
  const draft = "Create a tiny HTML page for this test. Keep the work with Spark, without handing it to another bot.";
  let routingFinished = false, chatRequests = 0;
  page.on("request", request => { if (request.url().endsWith("/api/chat") && request.method() === "POST") chatRequests++; });
  const routingRequest = page.waitForRequest(request => request.url().endsWith("/api/bots/suggest") && request.method() === "POST");
  page.on("response", response => { if (response.url().endsWith("/api/bots/suggest")) routingFinished = true; });
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(draft);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await routingRequest;
  await page.getByRole("button", { name: "Cancel routing", exact: true }).waitFor();
  assert.equal(routingFinished, false, "Cancel must be exercised while the genuine routing request is pending");
  await page.getByRole("button", { name: "Cancel routing", exact: true }).click();
  await page.getByRole("button", { name: "Cancel routing", exact: true }).waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), draft);
  await page.waitForTimeout(750);
  assert.equal(chatRequests, 0); assert.equal((await api("/api/conversations")).conversations.length, 0);
  proof.checks.routingCancelledDraftRetained = true;
  console.log("PASS genuine routing request cancelled, draft retained, no chat/run dispatched.");

  phase = "genuine-html-terminal-and-immediate-followup";
  conversationId = (await api("/api/conversations", { title: "Live completion regression", bot_id: "spark" })).conversation.id;
  proof.conversationId = conversationId;
  const prompt = "Create one tiny self-contained index.html in the workspace with a title and h1 both saying Completion proof. No images, network, libraries, delegated bots, commands or extra files. First use set_task_contract with one file_contains check for index.html expected Completion proof. Then write_file, verify_task, and briefly report the verified file. This is a minimal real runtime test; work directly yourself.";
  const followup = "Without changing files or running tools, reply with exactly: follow-up accepted";
  const flow = await page.evaluate(async ({ conversationId, prompt, followup }) => {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 390000);
    let followupPromise, terminalAt, followupSentAt;
    const requests = [];
    const send = async (text, first) => {
      if (!first) followupSentAt = Date.now();
      const response = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ conversationId, endpoint: "local", model: "glm-5.3-flash", keepCurrentBot: true, message: { content: text, attachments: [] } }) });
      const record = { status: response.status, events: [], runId: null, terminalStatus: null }; requests.push(record);
      if (!response.ok) { const payload = await response.json(); record.code = payload.code; return record; }
      const reader = response.body.getReader(), decoder = new TextDecoder(); let pending = "";
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        pending += decoder.decode(value, { stream: true });
        let next;
        while ((next = pending.indexOf("\n\n")) >= 0) {
          const frame = pending.slice(0, next); pending = pending.slice(next + 2);
          for (const line of frame.split("\n")) if (line.startsWith("data: ")) {
            const event = JSON.parse(line.slice(6));
            if (event.type === "run") {
              record.runId = event.run.id;
              record.events.push({ type: "run", status: event.run.status });
              if (event.run.status !== "running") {
                record.terminalStatus = event.run.status;
                if (first && !followupPromise) { terminalAt = Date.now(); followupPromise = send(followup, false); }
              }
            } else if (event.type === "done") record.events.push({ type: "done" });
          }
        }
      }
      return record;
    };
    try { await send(prompt, true); if (followupPromise) await followupPromise; return { requests, terminalAt, followupSentAt }; }
    finally { clearTimeout(timer); }
  }, { conversationId, prompt, followup });
  proof.flow = flow;
  assert.equal(flow.requests.length, 2); assert.ok(flow.followupSentAt - flow.terminalAt <= 20, "Follow-up starts in the terminal event callback");
  assert.equal(flow.requests[0].status, 200); assert.equal(flow.requests[1].status, 200, "No active_run 409 after terminal visibility");
  for (const request of flow.requests) assert.equal(request.terminalStatus, "completed");
  const runs = snapshot(), first = runs.find(run => run.id === flow.requests[0].runId);
  assert.equal(runs.length, 2); assert.equal(first.receipt.verification.passed, true);
  const artifact = first.receipt.verification.artifacts.find(item => item.path === "index.html"); assert.ok(artifact);
  assert.equal(artifact.sha256, hash(join(workspace, "index.html")));
  assert.match(readFileSync(join(workspace, "index.html"), "utf8"), /Completion proof/);
  const finished = logs().find(event => event.event === "run.finished" && event.runId === first.id);
  assert.equal(finished?.learningPending, true, "The completed write run actually scheduled optional learning");
  const usageDb = new DatabaseSync(join(profile, "spark-chat.db"), { readOnly: true });
  let learningDispatches;
  try { learningDispatches = usageDb.prepare("SELECT purpose,model,quality,error FROM task_usage WHERE run_id=? AND purpose='learning'").all(first.id); }
  finally { usageDb.close(); }
  assert.ok(learningDispatches.length, "Optional learning actually dispatched a provider request");
  proof.checks.terminalFollowup = { firstRunId: first.id, secondRunId: flow.requests[1].runId, followupDelayMs: flow.followupSentAt - flow.terminalAt,
    learningPending: true, learningDispatches, parentRecordedChanges: first.receipt.changes.length, verifiedHtmlSha256: artifact.sha256 };
  console.log("PASS actual HTML write/verification, learning pending, immediate terminal-event follow-up accepted and completed.");

  phase = "actual-ui-website-reload";
  await page.reload();
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  // 2026-12-19: the redesign of 3.3.0 lists the files under an answer as rows (fileRow and RunFiles in
  // app/RunReceiptView.tsx:26-37, 79-80). A verified website's row carries the caption "Website" and the same two
  // buttons; it was a group named "Website" (0e29acb:app/RunReceiptView.tsx). As scripts/ui-architecture-integration.mjs.
  const website = page.locator(".sp-result-files .sp-result-file").filter({ has: page.locator("small", { hasText: /^Website$/ }) }).first();
  await website.waitFor();
  assert.equal(await website.getByRole("button", { name: "Open index.html in default app", exact: true }).isVisible(), true);
  await website.getByRole("button", { name: "Review index.html", exact: true }).click();
  const review = page.getByRole("complementary", { name: "Code review", exact: true });
  await review.getByRole("heading", { name: "index.html", exact: true }).waitFor();
  // 2026-12-19: the reader of a current file has no toolbar captioned "Current file" since the redesign of 3.3.0
  // (0e29acb:app/CodeReview.tsx had one). What says that the current file is shown, and not the run's changes, is the
  // pressed "Current file" of the "File review view" switch above it (app/CodeReview.tsx:65-68, 132-133).
  await review.getByRole("group", { name: "File review view", exact: true }).getByRole("button", { name: "Current file", exact: true, pressed: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('[aria-label="Code review"]')?.textContent.includes("Completion proof"));
  assert.match(await review.innerText(), /Completion proof/);
  // A changed file must not be handed to the desktop as the previously verified bytes.
  const original = readFileSync(join(workspace, "index.html"));
  writeFileSync(join(workspace, "index.html"), Buffer.concat([original, Buffer.from("\n<!-- own regression edit -->")]));
  try {
    const refused = await page.evaluate(async body => {
      const response = await fetch("/api/artifacts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, error: (await response.json()).error };
    }, { file: "index.html", root: workspace, runId: first.id, sha256: artifact.sha256 });
    assert.equal(refused.status, 400); assert.match(refused.error, /changed since this run/);
  } finally { writeFileSync(join(workspace, "index.html"), original); }
  proof.checks.websiteAfterReload = { openControl: true, actualReview: true, currentFileContent: true, changedBytesRefused: true,
    externalDefaultBrowserOpened: false };
  try { await page.screenshot({ path: join(output, "website-review.png"), timeout: 8000 }); proof.appScreenshotCaptured = true; }
  catch { proof.appScreenshotCaptured = false; proof.screenshotLimitation = "Own app screenshot exceeded its bounded capture timeout."; }
  proof.passed = true;
  console.log("PASS actual reloaded Website/Open/Review controls and unchanged-byte verification guard.");
} catch (error) {
  proof.failurePhase = phase;
  proof.failure = error instanceof assert.AssertionError ? error.message.slice(0, 350) : "Live regression failed; isolated diagnostics retain the actual outcome.";
  throw error;
} finally {
  writeFileSync(proofPath, JSON.stringify(proof, null, 2));
  if (app) {
    if (page && conversationId) {
      for (const run of snapshot().filter(run => run.status === "running")) await api(`/api/runs/${run.id}/stop`, {}).catch(() => {});
    }
    await Promise.race([app.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 12000))]);
    if (appProcess.exitCode === null) { proof.forcedOwnedAppExit = true; await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); }
  }
  for (const name of [...secretFiles, "Local State", "config.secrets.mcp.json"]) {
    try { unlinkSync(join(profile, name)); } catch (error) { if (error.code !== "ENOENT") proof.secretCleanupError = true; }
  }
  proof.copiedCredentialsRemoved = secretFiles.every(name => !existsSync(join(profile, name))) && !existsSync(join(profile, "Local State"));
  proof.installedConfigUnchanged = secretFiles.every(name => sourceHashes[name] === (existsSync(join(installed, name)) ? hash(join(installed, name)) : null));
  writeFileSync(proofPath, JSON.stringify(proof, null, 2)); console.log(`Proof: ${proofPath}`);
}
