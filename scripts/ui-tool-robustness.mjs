import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

/**
 * Tool robustness in the app's own window (tests/tool-robustness.test.mjs covers the rest without a window):
 *   1. A chat that waits for another chat's workspace names it in its tool row; while that chat is in its first run it
 *      is still "New chat", so the row names it by the start of its first message.
 *   2. A background server: the receipt lists it once as "ran in the background", though the model repeated the call
 *      to read its newer output, and the process is gone after the run.
 *   3. The receipt of a run_command call that failed validation, of one stopped mid-command, and of a receipt stored
 *      before failed calls were left out of its commands: each renders, with no page error (one crashed the window).
 * Mock provider, its own temporary profile, database and workspace; captures only the app's own window.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node --experimental-strip-types --no-warnings --import ./tests/register.mjs scripts/ui-tool-robustness.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace(), workspace = join(temp.path, "workspace");
mkdirSync(workspace, { recursive: true });
const output = join(root, "tests/.tmp/ui-tool-robustness");
mkdirSync(output, { recursive: true });
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const windows = process.platform === "win32";
const quote = text => windows ? `'${text.replaceAll("'", "''")}'` : `'${text.replaceAll("'", "'\\''")}'`;
const serverScript = join(workspace, "server.cjs");
writeFileSync(serverScript, `require("node:fs").writeFileSync("server.pid", String(process.pid)); console.log("listening on port 4321"); setInterval(() => console.log("tick"), 400);`);
const SERVER = `${windows ? "& " : ""}${quote(process.execPath)} ${quote(serverScript)}`;
const HOLDER = "HOLDER-MARK: build the landing page for the spring campaign with a hero image";
// 2026-11-12: the holder used to keep the workspace by writing a.txt and then leaving its run open. The writer lease
// is held for an action now, not for the run: runToolOperation in lib/tools/toolOperations.ts releases it as soon as
// the action has settled (commit a43e354 of 2026-11-04; docs/AUTONOMY.md section 8), so a finished write no longer
// makes another chat wait. A run still keeps the lease between its actions while a background command it started is
// running, so that is what the holder starts.
const holderScript = join(workspace, "holder.cjs");
writeFileSync(holderScript, `console.log("listening on port 4322"); setInterval(() => {}, 1000);`);
const HOLDER_COMMAND = `${windows ? "& " : ""}${quote(process.execPath)} ${quote(holderScript)}`;

let app, releaseHolder, holderWaiting;
const holderGate = new Promise(resolve => { releaseHolder = resolve; });
const holderAtSecondRequest = new Promise(resolve => { holderWaiting = resolve; });
const errors = [], results = {};
const marked = (body, mark) => body.messages.some(message => message.role === "user" && typeof message.content === "string" && message.content.startsWith(mark));
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  // Each chat's title names its scenario, so the sidebar can open it again.
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: `${/([A-Z]+)-MARK/.exec(JSON.stringify(body.messages))?.[1] ?? "Other"} chat` }, finish_reason: "stop" }] }));
  const tools = body.messages.filter(message => message.role === "tool").length;
  if (marked(body, "HOLDER-MARK")) {
    if (!tools) return reply(response, { calls: [{ name: "run_command", args: { command: HOLDER_COMMAND, background: true, outputs: [] } }] });
    holderWaiting(); await holderGate; return reply(response, { content: "Holder done." });
  }
  if (marked(body, "WAITER-MARK")) {
    if (!tools) return reply(response, { calls: [{ name: "write_file", args: { path: "b.txt", content: "B" } }] });
    return reply(response, { content: "Waiter done." });
  }
  if (marked(body, "SERVER-MARK")) {
    // The start, then the same call again to read the newer output.
    // 2026-11-12: with outputs, as run_command asks since be2471a of 2026-10-22 ("Declare file outputs", [] for none,
    // lib/tools/tools.ts). Without it the run's output scope stays unknown (noteArtifactScope in
    // lib/review/artifactRegistry.ts), completion fails its "Declared output scope" check and the run ends as
    // needs review, so the receipt read below was that of an unfinished run with a third step, not of this scenario.
    if (tools < 2) return reply(response, { calls: [{ name: "run_command", args: { command: SERVER, background: true, outputs: [] } }] });
    return reply(response, { content: "Server checked." });
  }
  if (marked(body, "BAD-MARK")) {
    if (!tools) return reply(response, { calls: [{ name: "run_command", args: { command: "Write-Output x", background: "yes" } }] });
    return reply(response, { content: "Bad call reported." });
  }
  if (marked(body, "STOP-MARK")) return reply(response, { calls: [{ name: "run_command", args: { command: windows ? "Start-Sleep -Seconds 30" : "sleep 30" } }] });
  return reply(response, { content: "Unexpected request." });
}, { metadata: true });

try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-check"), SPARK_CHAT_PROFILE: join(temp.path, "profile"), SPARK_DEFAULT_TEAM: "presets",
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: workspace,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18094", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024",
    // 2026-11-12: a model server on this machine gets one request at a time unless its connection says otherwise
    // (lib/models/inferenceAdmission.ts, commit a43e354 of 2026-11-04; docs/reports/LOCAL-INFERENCE-BUDGET-2026-11-04.md).
    // The holder's second request stays open while the waiter's chat works, so without this the waiter stays at
    // "Waiting for model slot" and never reaches its write. The fixture stands for a server provisioned for two
    // requests at once, as tests/harness.test.mjs provisions its own for two simultaneous streams.
    LLM_TEST_MAX_CONCURRENT_REQUESTS: "2" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  // An error in the main process goes to stderr, not to Electron's modal dialog on the desktop of whoever runs the check.
  writeFileSync(launcher, `process.on('uncaughtException', error => { console.error('[ui-tool-robustness]', error); }); const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.waitFor();
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(350);
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };
  const send = async text => { await box.fill(text); await page.getByRole("button", { name: "Send message", exact: true }).click(); };
  const newChat = async () => { await page.locator("button.sp-new-chat").first().click(); await box.waitFor(); };
  const receiptText = async () => {
    const details = page.locator("details.sp-receipt").last();
    if (await details.getAttribute("open") === null) await details.locator("summary").click();
    // 2026-11-12: Run details builds its contents only while it is open (app/RunReceiptView.tsx, commit 5aecc14 of
    // 2026-11-05); closed, the receipt is not in the page at all, and reading 400 ms after the click could read
    // only the summary. The record link is the last thing the receipt renders, so once it is there the commands
    // above it were rendered, which is what part 3 is about.
    await details.getByRole("link", { name: "Download diagnostic run record", exact: true }).waitFor();
    await page.waitForTimeout(400);
    return (await details.textContent()).replace(/\s+/g, " ");
  };

  // 1. The holder starts a background command, then holds its run open at its second request; the waiter's write waits for it.
  await send(HOLDER);
  await holderAtSecondRequest;
  await newChat();
  await send("WAITER-MARK: write b.txt");
  const waiting = page.getByText(/Waiting for .* to finish changing files in this workspace/).first();
  await waiting.waitFor({ timeout: 20000 });
  results.waitingLine = await waiting.textContent();
  assert.ok(results.waitingLine.includes(`“${HOLDER.slice(0, 59)}…”`), `the holder is named by its first message: ${results.waitingLine}`);
  assert.ok(!results.waitingLine.includes("New chat"));
  assert.equal(existsSync(join(workspace, "b.txt")), false, "nothing is written while the other chat holds the workspace");
  await capture("waiting.png");
  releaseHolder();
  await page.getByText("Waiter done.", { exact: true }).waitFor();
  assert.equal(readFileSync(join(workspace, "b.txt"), "utf8"), "B");

  // 2. A background server, started and then read again: one receipt entry, and no process after the run.
  await newChat();
  await send("SERVER-MARK: start the server and read its output twice");
  await page.getByText("Server checked.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  await page.waitForTimeout(1000);
  const pid = Number(readFileSync(join(workspace, "server.pid"), "utf8"));
  let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
  assert.equal(alive, false, "the run's end stopped the server");
  results.serverReceipt = await receiptText();
  assert.match(results.serverReceipt, /still running in the background \(pid \d+\)/, "the repeated call's row says it read the running copy");
  assert.equal((results.serverReceipt.match(/· ran in the background/g) ?? []).length, 1, "the receipt lists the server once");
  await capture("background-receipt.png");

  // 3a. A call that fails validation.
  await newChat();
  await send("BAD-MARK: a call with a wrong argument");
  await page.getByText("Bad call reported.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  results.badReceipt = await receiptText();
  assert.match(results.badReceipt, /failed or interrupted actions are retained/);
  await capture("bad-call-receipt.png");

  // 3b. A command stopped while it runs.
  await newChat();
  await send("STOP-MARK: wait half a minute");
  await page.getByText("Running a command").first().waitFor();
  await page.waitForTimeout(2000);
  await page.getByRole("button", { name: "Stop agent", exact: true }).click();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  await page.waitForTimeout(1000);
  results.stoppedReceipt = await receiptText();
  await capture("stopped-receipt.png");

  // 3c. A receipt stored before failed calls were left out: its commands hold entries without a command.
  const database = new DatabaseSync(join(temp.path, "test.db"));
  try {
    const run = database.prepare("SELECT r.id, r.receipt FROM runs r JOIN messages m ON m.run_id = r.id WHERE m.role = 'user' AND m.content LIKE 'BAD-MARK%'").get();
    const receipt = JSON.parse(run.receipt);
    receipt.commands.push({ cancelled: false }, { exitCode: null, timedOut: false, cancelled: true });
    database.prepare("UPDATE runs SET receipt = ? WHERE id = ?").run(JSON.stringify(receipt), run.id);
  } finally { database.close(); }
  await page.reload();
  await box.waitFor();
  await page.locator("button.sp-rail-item", { hasText: "BAD chat" }).first().click();
  await page.getByText("Bad call reported.", { exact: true }).waitFor();
  results.legacyReceipt = await receiptText();
  await capture("legacy-receipt.png");

  results.errors = errors;
  assert.deepEqual(errors, [], "no page error");
  writeFileSync(join(output, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  console.log("ui-tool-robustness passed");
} catch (error) {
  results.failure = String(error?.stack || error).slice(0, 3000); results.errors = errors;
  writeFileSync(join(output, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  process.exitCode = 1;
} finally {
  releaseHolder?.();
  await app?.close().catch(() => {});
  await provider.close();
  try { temp.cleanup(); } catch (error) { console.error("cleanup:", error.message); }
}
