// Explicitly opt-in: one real configured image request, cancelled through the UI.
// Network diagnostics observe outbound headers only; no responses are replaced.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { appWindow, launchFolder } from "../tests/helpers.mjs";
import { desktopApiFetch } from "./desktop-api.mjs";

assert.equal(process.env.SPARK_LIVE_STOP_IMAGE, "1", "One real image request needs explicit test opt-in");
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2] || root);
const output = join(root, "tests/.tmp", `live-stop-image-${Date.now()}`), profile = join(output, "profile"), workspace = join(output, "workspace");
for (const folder of [profile, workspace]) mkdirSync(folder, { recursive: true });
const guard = join(root, "tests/.tmp/live-stop-image-request-guard.json");
assert.equal(existsSync(guard), false, "A prior live image test reserved its one request. Inspect its proof; never automatically retry it.");
const secretFiles = ["config.env", "config.secrets.json"], installed = join(process.env.APPDATA, "spark-chat");
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const sourceHashes = Object.fromEntries(secretFiles.map(name => [name, existsSync(join(installed, name)) ? digest(join(installed, name)) : null]));
const sentinel = join(workspace, "keep-original.txt"); writeFileSync(sentinel, "Keep this original file.\n"); const sentinelHash = digest(sentinel);
const proofPath = join(output, "proof.json"), proof = { buildId: readFileSync(join(stage, ".next-check/BUILD_ID"), "utf8").trim(), stage,
  profile, workspace, actualElectronMain: true, actualChatModel: "glm-5.3-flash", actualImageProvider: true,
  routeMocks: false, providerMocks: false, personalChatsCopied: false, remoteOutcome: "Unconfirmed: the provider may still finish or charge after local Stop.",
  maximumImageRequests: 1, passed: false, checks: {} };
let app, appProcess, page, conversationId, phase = "prepare", fetch, base, firstStream;
const save = () => writeFileSync(proofPath, JSON.stringify(proof, null, 2));
const progress = next => { phase = next; proof.phase = next; save(); console.log(`Phase: ${next}`); };
const api = async (path, body) => {
  const response = await fetch(base + path, { signal: AbortSignal.timeout(30000), ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  if (!response.ok) throw new Error(`Actual API ${path}: HTTP ${response.status}`);
  return response.json();
};
const readState = () => {
  const store = new DatabaseSync(join(profile, "spark-chat.db"), { readOnly: true });
  try {
    const runs = store.prepare("SELECT id,status,started,ended FROM runs WHERE conversation_id=? ORDER BY rowid").all(conversationId);
    const table = name => Boolean(store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
    return { runs, operations: table("tool_operations") ? store.prepare("SELECT o.id,o.run_id,o.tool,o.state,o.started,o.ended FROM tool_operations o JOIN runs r ON r.id=o.run_id WHERE r.conversation_id=? ORDER BY o.rowid").all(conversationId) : [],
      owners: table("workspace_write_owners") ? store.prepare("SELECT w.run_id FROM workspace_write_owners w JOIN runs r ON r.id=w.run_id WHERE r.conversation_id=?").all(conversationId) : [],
      imageResults: store.prepare("SELECT state,content FROM messages WHERE conversation_id=? AND name='generate_image' AND role='tool' ORDER BY rowid").all(conversationId)
        .map(row => { const result = JSON.parse(row.content); return { state: row.state, error: result.error, cancelled: result.cancelled, class: result.class }; }) };
  } finally { store.close(); }
};
const collect = async response => {
  const result = { httpStatus: response.status, runId: null, terminal: null, done: false };
  if (!response.ok) return result;
  const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = "";
  for (;;) {
    const chunk = await reader.read(); if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true }); let next;
    while ((next = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, next); buffer = buffer.slice(next + 2);
      for (const line of frame.split("\n")) if (line.startsWith("data: ")) {
        const event = JSON.parse(line.slice(6));
        if (event.type === "run") { result.runId = event.run.id; if (event.run.status !== "running") { result.terminal = event.run.status; result.terminalAt = Date.now(); } }
        if (event.type === "done") result.done = true;
      }
    }
  }
  return result;
};
try {
  for (const name of secretFiles) if (sourceHashes[name]) copyFileSync(join(installed, name), join(profile, name));
  const encryptedKey = JSON.parse(readFileSync(join(installed, "Local State"), "utf8")).os_crypt?.encrypted_key;
  assert.equal(typeof encryptedKey, "string"); writeFileSync(join(profile, "Local State"), JSON.stringify({ os_crypt: { encrypted_key: encryptedKey } }));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: ".next-check", SPARK_CHAT_PROFILE: profile,
    SPARK_CHAT_DB: join(profile, "spark-chat.db"), SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: join(profile, "agent"),
    SPARK_LOG_DIR: join(profile, "logs"), AGENT_WORKSPACE: workspace, AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false",
    SPARK_MCP_HIDDEN: "*", SPARK_MCP_SERVERS: "", OBSIDIAN_VAULT: "", X_SEARCH_ENDPOINT: "", REDUCER_ENDPOINT: "", REDUCER_MODEL: "",
    LLAMA_MODEL_DIRS: join(output, "no-managed-models"), LLM_MODEL: "glm-5.3-flash" });
  progress("launch");
  app = await _electron.launch({ executablePath: join(stage, "node_modules/electron/dist/electron.exe"), args: [join(stage, "electron/main.js")],
    cwd: launchFolder(join(output, "launch")), env, timeout: 60000 }); appProcess = app.process();
  page = await appWindow(app); page.setDefaultTimeout(25000);
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http")).webContents.setBackgroundThrottling(false));
  base = new URL(page.url()).origin; fetch = await desktopApiFetch(app, base);
  progress("read-settings");
  assert.equal((await api("/api/conversations")).conversations.length, 0);
  const settings = await api("/api/agent-settings"), bots = (await api("/api/bots")).bots, spark = bots.find(bot => bot.id === "spark");
  await api("/api/bots", { ...spark, endpoint: "local", model: "glm-5.3-flash" });
  progress("configure-settings");
  await api("/api/agent-settings", { ...settings.settings, revision: settings.revision, typeSafeEnabled: false, approvalMode: "auto", maxTaskRequests: 24,
    maxRounds: 0, maxRunSeconds: 180, contextTokens: 32768, maxOutputTokens: 4096, reducerEndpoint: "", reducerModel: "" });
  const endpoint = settings.connections.endpoints.find(item => item.id === settings.connections.imageEndpoint); assert.ok(endpoint);
  const imageUrl = endpoint.baseUrl.replace(/\/$/, "") + settings.connections.imagePath;
  proof.imageService = { hostname: new URL(imageUrl).hostname, model: settings.connections.imageModel, size: settings.connections.imageSize };
  // The observer reads no headers, body, credentials or response. sendHeaders
  // records that the actual request reached the transport, not remote completion.
  progress("register-transport-observer");
  await app.evaluate((_electron, url) => {
    const { channel } = process.getBuiltinModule("node:diagnostics_channel");
    const state = globalThis.__liveStopImage = { sent: 0, firstSentAt: null, observedTotal: 0 };
    channel("undici:client:sendHeaders").subscribe(({ request }) => {
      state.observedTotal++;
      try { if (request.method === "POST" && new URL(request.path, String(request.origin)).href === url) { state.sent++; state.firstSentAt ??= Date.now(); } }
      catch { /* Diagnostics must never alter a real request. */ }
    });
  }, imageUrl);
  progress("observer-local-preflight");
  await app.evaluate(async (_electron, origin) => { const response = await fetch(origin + "/api/conversations", { signal: AbortSignal.timeout(3000) }); await response.text(); }, base);
  assert.ok((await app.evaluate(() => ({ ...globalThis.__liveStopImage }))).observedTotal > 0, "The native network observer works before any paid image request");
  conversationId = (await api("/api/conversations", { title: "Real image Stop regression", bot_id: "spark" })).conversation.id;
  proof.conversationId = conversationId; save();
  writeFileSync(guard, JSON.stringify({ proof: proofPath, buildId: proof.buildId, reservedAt: Date.now(), status: "reserved; inspect proof before any further image request" }), { flag: "wx" });
  progress("one-real-image-request");
  const response = await fetch(base + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    conversationId, endpoint: "local", model: "glm-5.3-flash", keepCurrentBot: true,
    message: { content: "Generate exactly one minimal monochrome image: a small black square centered on a plain white background, without text. Use the configured generate_image tool once. Stay with Spark, do not delegate, do not use another service or drawing code, and do not retry generation. Keep any task contract minimal.", attachments: [] } }) });
  assert.equal(response.status, 200); firstStream = collect(response);
  await page.reload(); await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  const stop = page.getByRole("button", { name: "Stop agent", exact: true }); await stop.waitFor();
  const deadline = Date.now() + 120000; let network;
  while (Date.now() < deadline) {
    network = await app.evaluate(() => ({ ...globalThis.__liveStopImage }));
    if (network.sent) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(network?.sent, 1, "Exactly one genuine image request reached the network");
  proof.network = network; save();
  writeFileSync(guard, JSON.stringify({ proof: proofPath, buildId: proof.buildId, status: "dispatched; never automatically retry", ...network }));
  const queuedText = "Retain this queued draft when I stop. Do not send it automatically.";
  const queued = page.waitForResponse(item => new URL(item.url()).pathname === "/api/chat/queue" && item.request().postDataJSON()?.action === "queue");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(queuedText);
  await page.getByRole("button", { name: "Queue message", exact: true }).click(); assert.equal((await queued).status(), 200);
  progress("actual-ui-stop");
  let automaticChatRequests = 0;
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (/\/api\/runs\/[^/]+\/stop$/.test(path)) proof.stopHttpDispatchedAt ??= Date.now();
    if (path === "/api/chat" && request.method() === "POST") automaticChatRequests++;
  });
  page.on("response", response => {
    if (new URL(response.url()).pathname === "/api/screen" && response.request().method() === "POST"
      && response.request().postDataJSON()?.action === "stop" && proof.stopClickedAt) proof.screenStopRespondedAt ??= Date.now();
  });
  const stopResponse = page.waitForResponse(item => /\/api\/runs\/[^/]+\/stop$/.test(new URL(item.url()).pathname) && item.request().method() === "POST");
  proof.stopClickedAt = Date.now(); await stop.click(); assert.equal((await stopResponse).status(), 200);
  const first = await firstStream; assert.equal(first.terminal, "stopped"); assert.equal(first.done, true);
  await stop.waitFor({ state: "hidden" });
  const state = readState(), imageOperation = state.operations.find(item => item.tool === "generate_image");
  assert.equal(imageOperation?.state, "remote_outcome_unknown"); assert.equal(state.owners.length, 0);
  assert.equal(state.imageResults.length, 1); assert.equal(state.imageResults[0].state, "stopped"); assert.equal(state.imageResults[0].cancelled, true);
  proof.checks.actualStop = { first, state, millisecondsAfterHeaders: proof.stopClickedAt - network.firstSentAt,
    stopToTerminalMs: first.terminalAt - proof.stopClickedAt, stopHttpDispatchedAt: proof.stopHttpDispatchedAt };
  assert.equal(await page.getByRole("button", { name: "I have reviewed it · release", exact: true }).count(), 0);
  await page.waitForFunction(text => document.querySelector('textarea[aria-label="Message"]')?.value === text, queuedText);
  await page.waitForTimeout(1000);
  assert.equal(automaticChatRequests, 0); assert.equal(readState().runs.length, 1);
  proof.checks.queuedTextRetainedWithoutAutomaticRun = true;
  if (proof.screenStopRespondedAt) assert.ok(proof.stopHttpDispatchedAt <= proof.screenStopRespondedAt);
  try { await page.screenshot({ path: join(output, "stopped-draft-retained.png"), timeout: 8000 }); proof.stoppedScreenshotCaptured = true; } catch { proof.stoppedScreenshotCaptured = false; }
  save();
  console.log("PASS actual image request dispatched once; real UI Stop settled locally and released workspace ownership.");

  progress("next-user-message");
  const prompt = "Stay with Spark; do not delegate or transfer this task. Do not generate an image or retry the stopped request. As my new task, create after-stop.txt containing exactly resumed-by-user. Set one file_contains acceptance check for that text, write the file, verify it, then briefly confirm.";
  const nextRequest = page.waitForResponse(item => new URL(item.url()).pathname === "/api/chat" && item.request().method() === "POST", { timeout: 90000 });
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(prompt);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const transfer = page.getByRole("dialog", { name: "Confirm task transfer", exact: true });
  const offered = await Promise.race([nextRequest.then(() => false), transfer.waitFor({ timeout: 90000 }).then(() => true)]);
  if (offered) await transfer.getByRole("button", { name: "Stay with Spark", exact: true }).click();
  const next = await nextRequest; assert.equal(next.status(), 200);
  await page.getByRole("button", { name: "Stop agent", exact: true }).waitFor();
  await page.getByRole("button", { name: "Stop agent", exact: true }).waitFor({ state: "hidden", timeout: 180000 });
  const after = readState(); assert.equal(after.runs.at(-1).status, "completed"); assert.equal(after.owners.length, 0);
  assert.equal(readFileSync(join(workspace, "after-stop.txt"), "utf8").trim(), "resumed-by-user");
  await new Promise(resolve => setTimeout(resolve, 3000));
  assert.equal((await app.evaluate(() => ({ ...globalThis.__liveStopImage }))).sent, 1, "No automatic image retry");
  assert.equal(readdirSync(workspace, { recursive: true }).filter(name => /\.(png|jpe?g|webp|gif)$/i.test(name)).length, 0, "Aborted local flow saved no late image");
  assert.equal(digest(sentinel), sentinelHash); proof.checks.explicitNextMessageWrites = { runId: after.runs.at(-1).id, completed: true, imageRequestCount: 1 };
  try { await page.screenshot({ path: join(output, "stopped-and-continued.png"), timeout: 8000 }); proof.appScreenshotCaptured = true; } catch { proof.appScreenshotCaptured = false; }

  progress("ordinary-delete");
  const deletion = page.waitForResponse(item => new URL(item.url()).pathname === `/api/conversations/${conversationId}` && item.request().method() === "DELETE");
  // 2026-12-19: the redesign of 3.3.0 put Rename and Delete of a chat into its row's menu, which "Actions for <title>"
  // opens (app/ChatHistory.tsx:83-94); Delete stood in the row itself (0e29acb:app/page.tsx:1597-1604). Delete now is
  // inside the Undo toast's closed "Options" (app/page.tsx:1743-1747), where it stood in the toast itself
  // (0e29acb:app/page.tsx:1776). Both are opened first, as scripts/ui-delete-last-chat.mjs and
  // scripts/ui-run-activity.mjs delete a chat.
  const row = page.locator(`[data-conversation-id="${conversationId}"]`);
  await row.getByRole("button", { name: "Actions for Real image Stop regression", exact: true }).click();
  await row.getByRole("button", { name: "Delete Real image Stop regression", exact: true }).click();
  await page.locator(".sp-undo-toast summary").click();
  await page.getByRole("button", { name: "Delete now", exact: true }).click();
  const deleted = await deletion; assert.equal(deleted.status(), 200); assert.equal(deleted.request().postData(), null);
  assert.equal((await fetch(`${base}/api/conversations/${conversationId}`)).status, 404);
  assert.equal(digest(sentinel), sentinelHash); assert.equal(readFileSync(join(workspace, "after-stop.txt"), "utf8").trim(), "resumed-by-user");
  proof.checks.ordinaryDeleteKeepsFiles = true; proof.passed = true; progress("completed");
  console.log("PASS new user task writes and verifies; ordinary chat deletion succeeds without additional review, files retained.");
} catch (error) { proof.failurePhase = phase; proof.failure = error instanceof assert.AssertionError ? error.message.slice(0, 400) : "Actual run failed; inspect only this isolated proof and diagnostic log. Do not retry the image request."; throw error; }
finally {
  save();
  if (app) {
    if (fetch && conversationId) for (const run of readState().runs.filter(item => item.status === "running")) await api(`/api/runs/${run.id}/stop`, {}).catch(() => {});
    let timer; await Promise.race([app.close().catch(() => {}), new Promise(resolve => { timer = setTimeout(resolve, 12000); })]); clearTimeout(timer);
    if (appProcess.exitCode === null) { proof.forcedOwnedAppExit = true; await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); }
  }
  for (const name of [...secretFiles, "Local State", "config.secrets.mcp.json"]) try { unlinkSync(join(profile, name)); } catch (error) { if (error.code !== "ENOENT") proof.secretCleanupError = true; }
  proof.copiedCredentialsRemoved = secretFiles.every(name => !existsSync(join(profile, name))) && !existsSync(join(profile, "Local State"));
  proof.installedConfigUnchanged = secretFiles.every(name => sourceHashes[name] === (existsSync(join(installed, name)) ? digest(join(installed, name)) : null));
  save(); console.log(`Proof: ${proofPath}`);
}
