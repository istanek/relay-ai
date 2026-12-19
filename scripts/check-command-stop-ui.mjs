import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appWindow, fixerRuntime, launchFolder } from "../tests/helpers.mjs";
import { desktopApiFetch } from "./desktop-api.mjs";

// Genuine Electron, renderer, SQLite and HTTP APIs with a controlled outgoing-request delay.
// No provider response is fabricated, no personal profile is opened, and no model is called.
// Stop aborts the renderer's original observer. route.fetch subsequently delivers its exact
// original request to the real server to prove a late POST loses to the durable tombstone.
// Usage: node --experimental-strip-types --import ./tests/register.mjs scripts/check-command-stop-ui.mjs
//   --stage .release/<fresh-source-stage> --build-dir .next-check [--main-only]
const root = dirname(dirname(fileURLToPath(import.meta.url))), args = process.argv.slice(2);
const option = (name, fallback) => { const at = args.indexOf(name); return at < 0 ? fallback : args[at + 1]; };
const source = resolve(option("--stage", root)), buildDir = option("--build-dir", ".next-check");
const build = resolve(source, buildDir), output = join(root, "tests/.tmp", `command-stop-ui-${Date.now()}`);
const executable = resolve(option("--electron", join(root, "node_modules/electron/dist/electron.exe")));
for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) assert.equal(existsSync(join(source, name)), false, "Use an isolated source-only stage.");
assert.ok(existsSync(join(build, "standalone/server.js")), "A completed standalone stage is required.");
assert.ok(process.env.SPARK_PLAYWRIGHT_MODULE, "Set SPARK_PLAYWRIGHT_MODULE to playwright/index.mjs.");
mkdirSync(output, { recursive: true });
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const proof = { source, buildDirectory: buildDir, buildId: readFileSync(join(build, "BUILD_ID"), "utf8").trim(),
  generatedAtUtc: new Date().toISOString(), mode: "Real native UI/API with controlled transport delay", personalProfile: false,
  providerResponsesMocked: false, liveModelCalls: false, fixtures: [], passed: false };
let app;
const sleep = ms => new Promise(done => setTimeout(done, ms));
async function until(check, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (!await check()) { if (Date.now() >= deadline) throw new Error(`Timed out: ${label}`); await sleep(80); }
}
function environment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|OLLAMA_|MCP_|GOOGLE_|NEXT_|__NEXT_|HF_|HUGGING|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
  return env;
}
async function scenario(portable) {
  const name = portable ? "fixer-reload" : "main", own = join(output, name), profile = join(own, "profile"), workspace = join(own, "workspace");
  for (const folder of [own, profile, workspace]) mkdirSync(folder, { recursive: true });
  let appRoot = source;
  if (portable) {
    // Portable mode intentionally discards SPARK_BUILD_DIR. Give an isolated copy of the real
    // native shell its normal .next path, pointing to exactly the same immutable build.
    appRoot = fixerRuntime(source, buildDir, join(own, "native-shell"));
    writeFileSync(join(profile, "portable.json"), JSON.stringify({ version: 1, connection: { baseUrl: "http://127.0.0.1:9/v1", model: "never-invoked", type: "openai", label: "No provider" } }));
  }
  const env = environment();
  Object.assign(env, { NODE_ENV: "production", SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, "spark-chat.db"),
    SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace,
    SPARK_BUILD_DIR: buildDir, SPARK_DEFAULT_TEAM: "presets", SPARK_MCP_HIDDEN: "*", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    OLLAMA_LAN_DISCOVERY: "false", LLAMA_MODEL_DIRS: join(own, "no-models"), LLAMA_PORT: "18599",
    LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", LLM_MODEL: "never-invoked",
    IMAGE_GENERATOR_ENDPOINT: "", ...(portable ? { SPARK_PORTABLE_FIXER: "1", SPARK_PORTABLE_ROOT: own } : {}) });
  const launcher = join(own, "launch.cjs");
  writeFileSync(launcher, `const {app}=require('electron');
    app.on('browser-window-created',(_event,window)=>{window.show=()=>{};window.showInactive=()=>{};window.webContents.setBackgroundThrottling(false);});
    globalThis.__commandStopNetwork=[];
    const originalFetch=globalThis.fetch;
    globalThis.fetch=(input,init)=>{const url=new URL(typeof input==='string'?input:input.url??String(input));
      const method=init?.method||input?.method||'GET';globalThis.__commandStopNetwork.push({origin:url.origin,path:url.pathname,method});
      if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname))return Promise.reject(new Error('Isolated proof forbids external requests'));
      return originalFetch(input,init);};
    import(${JSON.stringify(pathToFileURL(join(appRoot, "electron/main.js")).href)});`);
  const result = { name, profile, actualSendClick: true, delayedRequest: true, reloadBeforeCancellationAcknowledgement: portable, checks: {}, passed: false };
  proof.fixtures.push(result);
  app = await _electron.launch({ executablePath: executable, args: [launcher], cwd: launchFolder(profile), env, timeout: 60000 });
  const page = await appWindow(app, 60000), errors = [];
  page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  const base = new URL(page.url()).origin, authenticatedFetch = await desktopApiFetch(app, base);
  const api = async (path, body) => {
    const response = await authenticatedFetch(base + path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, `${path} returned ${response.status}`); return response.json();
  };
  let botId;
  if (portable) botId = (await api("/api/portable")).bot.id;
  else {
    const bot = (await api("/api/bots")).bots.find(item => item.id === "spark"); assert.ok(bot);
    await api("/api/bots", { ...bot, endpoint: "unconfigured", model: "never-invoked", teammates: [], handoffs: false, tools: [] }); botId = bot.id;
  }
  const title = `Stop before acceptance ${name}`, conversation = (await api("/api/conversations", { title, bot_id: botId })).conversation;
  await page.reload();
  const openConversation = async () => {
    if (portable) {
      // 2026-12-19: the redesign of 3.3.0 keeps Fixer's chats, at the width Fixer opens with (620 px, electron/main.js:398;
      // compact up to 780 px, app/portable/page.tsx:25 and :435-439), inside the dialog that History opens (:433, :437), as
      // scripts/ui-portable-fixer.mjs opens it. Before, the rows stood in the page. Choosing a chat closes the dialog
      // (:416). A chat that is already open is left alone, as before, and the dialog is closed by its own Close (:438),
      // so that the message box is not left behind a modal dialog. Changed by reading the source: not run since.
      await page.getByRole("button", { name: "History", exact: true }).click();
      const history = page.getByRole("dialog", { name: "Chat history", exact: true });
      const button = history.locator(".pf-history-open").filter({ hasText: title }); await button.waitFor();
      if (await button.getAttribute("aria-current") !== "page") await button.click();
      else await history.getByRole("button", { name: "Close", exact: true }).click();
    } else {
      const row = page.locator(`[data-conversation-id="${conversation.id}"]`); await row.waitFor();
      // 2026-12-19: the redesign of 3.3.0 gave a history row two buttons of its own, the chat itself (.sp-rail-item,
      // app/ChatHistory.tsx:75) and "Actions for <title>" (.rs-more, app/ChatHistory.tsx:83), where the chat was its only
      // one (0e29acb:app/page.tsx:1577; Rename and Delete stood in a span). The chat's button is named, as it was meant.
      if (!(await row.getAttribute("class"))?.split(/\s+/).includes("active")) await row.locator(":scope > button.sp-rail-item").click();
    }
  };
  await openConversation();
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();

  let delayed, submitted, releaseCancellation, cancellations = 0, chatPosts = 0;
  const cancellationGate = new Promise(done => { releaseCancellation = done; });
  const cancelAcks = [];
  page.on("response", async response => {
    if (new URL(response.url()).pathname !== "/api/chat/cancel") return;
    try { cancelAcks.push({ status: response.status(), body: await response.json() }); } catch { /* The first observer is deliberately reloaded. */ }
  });
  await page.route("**/api/chat", async route => {
    if (route.request().method() !== "POST") return route.continue();
    chatPosts++; assert.equal(chatPosts, 1, "Stop must not permit an automatic chat POST retry");
    submitted = route.request().postDataJSON(); delayed = route;
    // Deliberately leave this real outgoing request paused until after durable Stop.
  });
  if (portable) await page.route("**/api/chat/cancel", async route => {
    cancellations++; await cancellationGate;
    try { await route.continue(); } catch { /* Reload aborted the first request; the next uses the same saved identity. */ }
  });
  // >3000 characters takes the real router's bounded no-inference fallback in the main app.
  // This fixture tests transport identity, not classification or model quality.
  const prompt = "Keep this task with the current bot. This request must be stopped before it starts.\n" + "Cancellation transport fixture. ".repeat(110);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(prompt);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await until(() => Boolean(delayed), "the real chat POST reaches its transport gate");
  assert.equal(submitted.conversationId, conversation.id); assert.ok(submitted.commandId);
  await page.getByRole("button", { name: portable ? "Stop run" : "Stop agent", exact: true }).click();
  if (portable) {
    await until(() => cancellations >= 1, "first cancel request starts");
    assert.equal(await page.evaluate(id => JSON.parse(sessionStorage.getItem("spark.pending-chat-commands.v1") || "[]").find(item => item.id === id)?.cancelRequested, submitted.commandId), true);
    await page.reload(); await openConversation();
    await until(() => cancellations >= 2, "reload retries saved Stop rather than original message");
    releaseCancellation();
  }
  await until(() => cancelAcks.some(ack => ack.status === 200 && ack.body.commandId === submitted.commandId && ack.body.cancelled === true), "actual server Stop acknowledgement");
  const cancellation = cancelAcks.find(ack => ack.body.commandId === submitted.commandId);
  assert.equal(cancellation.body.accepted, false);
  // The renderer aborted its observer. Playwright still forwards exactly that original request,
  // without replacing the server's response, to prove the late acceptance boundary.
  // route.fetch is a real HTTP client outside Electron's header-injection hook. Supply the
  // same test-owned native session header; never record its value in logs or proof.
  const sessionToken = await app.evaluate(() => globalThis.__sparkChatHttpSession.token);
  const late = await delayed.fetch({ timeout: 15000, headers: { ...await delayed.request().allHeaders(), "x-spark-desktop-session": sessionToken, origin: base } });
  result.lateOriginal = { status: late.status(), body: await late.json() };
  assert.equal(late.status(), 409); assert.equal(result.lateOriginal.body.code, "command_cancelled");
  await delayed.abort().catch(() => {});
  const lookup = await api(`/api/chat?conversationId=${encodeURIComponent(conversation.id)}&commandId=${encodeURIComponent(submitted.commandId)}`);
  assert.equal(lookup.accepted, false); assert.equal(lookup.cancelled, true);
  await until(async () => !await page.evaluate(id => JSON.parse(sessionStorage.getItem("spark.pending-chat-commands.v1") || "[]").some(item => item.id === id), submitted.commandId), "Stop acknowledgement clears only its pending intent");
  await until(() => page.getByRole("button", { name: "Send message", exact: true }).isVisible(), "composer returns to idle");
  const nextDraft = "A new draft that must remain unsent until I click Send.";
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(nextDraft);
  await sleep(1800);
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), nextDraft);
  const database = await app.evaluate((_electron, id) => {
    const db = globalThis.sparkChatDb;
    return { runs: Number(db.prepare("SELECT count(*) AS count FROM runs WHERE conversation_id=?").get(id).count),
      messages: Number(db.prepare("SELECT count(*) AS count FROM messages WHERE conversation_id=?").get(id).count),
      command: db.prepare("SELECT state,run_id,message_id FROM user_commands WHERE conversation_id=? AND kind='chat'").get(id),
      requests: globalThis.__commandStopNetwork, runtime: { platform: process.platform, arch: process.arch, electron: process.versions.electron, node: process.versions.node } };
  }, conversation.id);
  assert.equal(database.runs, 0); assert.equal(database.messages, 0); assert.equal(database.command.state, "cancelled"); assert.equal(database.command.run_id, null);
  assert.equal(database.requests.filter(item => item.method === "POST" && /chat\/completions|responses$|api\/chat$/.test(item.path) && item.origin.endsWith(":9")).length, 0, "No inference request was dispatched");
  assert.equal(chatPosts, 1); assert.deepEqual(errors, []);
  result.database = database; result.chatPosts = chatPosts; result.cancellationAcknowledgement = cancellation.body;
  result.checks = { stoppedBeforeRunId: true, realLatePostRejected: true, zeroRuns: true, zeroTranscriptRows: true, noAutomaticResend: true, newDraftUnsent: true, noRendererErrors: true };
  result.passed = true;
  await page.screenshot({ path: join(own, "stopped-before-acceptance.png") });
  await app.close(); app = null;
}
try {
  if (!args.includes("--fixer-only")) await scenario(false);
  if (!args.includes("--main-only")) await scenario(true);
  proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); throw error; }
finally {
  if (app) await app.close().catch(() => {});
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ output, buildId: proof.buildId, passed: proof.passed, scenarios: proof.fixtures.map(item => ({ name: item.name, passed: item.passed })) }));
}
