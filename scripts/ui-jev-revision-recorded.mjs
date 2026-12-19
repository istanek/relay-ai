// Explicitly opted-in replay of ONE existing recorded run, through the actual
// desktop app and production conversation API. No response mocks or new model
// requests. The source DB is opened read-only; no profile/settings/keys are copied.
// node --experimental-strip-types --import ./tests/register.mjs \
//   scripts/ui-jev-revision-recorded.mjs <stage> --allow-recorded-run [--run <id>]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appWindow, launchFolder } from "../tests/helpers.mjs";
import { desktopApiFetch } from "./desktop-api.mjs";
import { selectBot } from "./bot-menu-driver.mjs";

const argv = process.argv.slice(2), root = dirname(dirname(fileURLToPath(import.meta.url)));
assert.ok(argv.includes("--allow-recorded-run"), "Explicit --allow-recorded-run required: reads one recorded run and saves private local UI evidence");
assert.ok(argv[0] && !argv[0].startsWith("--"), "Pass the frozen production stage as the first argument");
const stage = resolve(argv[0]), build = process.env.SPARK_BUILD_DIR || ".next-check";
const runAt = argv.indexOf("--run"), sourceRunId = runAt < 0 ? "mvkmr0a3s771tz" : argv[runAt + 1];
assert.match(sourceRunId || "", /^[a-z0-9-]{6,100}$/i);
const sourceDbPath = join(process.env.APPDATA, "spark-chat", "spark-chat.db");
const playwright = process.env.SPARK_PLAYWRIGHT_MODULE || join(root, "node_modules/playwright/index.mjs");
assert.ok(existsSync(sourceDbPath), "The explicit source profile database must exist");
assert.equal(existsSync(join(stage, ".env.local")), false, "The stage must have no credential fallback");
const buildId = readFileSync(join(stage, build, "BUILD_ID"), "utf8").trim();
const output = join(root, "tests/.tmp", `jev-revision-recorded-${Date.now()}`);
const profile = join(output, "profile"), workspace = join(output, "workspace"), targetDbPath = join(profile, "spark-chat.db");
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
assert.notEqual(resolve(sourceDbPath).toLowerCase(), resolve(targetDbPath).toLowerCase());
const hash = value => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const proof = { stage, buildId, profile, workspace, sourceRunId, actualElectronMain: true,
  provenance: "Recorded user run, narrowed to its own rows and latest user anchor; no new inference",
  sourceReadOnly: true, copiedEntireProfile: false, copiedCredentials: false, copiedSettings: false,
  routeMocks: false, providerMocks: false, providerInference: false, systemMouseControl: false,
  clipboardWritten: false, checks: {}, passed: false };
const saveProof = () => writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
let app, phase = "read-recorded-run";

// Copy presentation identity only. Never import the original bot's tools,
// teammate links, provider selection, instructions or computer/Google grants.
function identity(snapshot) {
  const value = JSON.parse(snapshot);
  assert.ok(value && typeof value.id === "string" && typeof value.name === "string", "Recorded bot identity is required");
  return { id: value.id, name: value.name, avatar: value.avatar, color: value.color,
    ...(typeof value.avatarImage === "string" && /^data:image\/png;base64,/.test(value.avatarImage) ? { avatarImage: value.avatarImage } : {}) };
}
function readRecordedRun() {
  const source = new DatabaseSync(sourceDbPath, { readOnly: true });
  try {
    source.exec("PRAGMA query_only=ON; BEGIN");
    const run = source.prepare("SELECT id,conversation_id,status,workspace,endpoint,model,started,ended,error,stats,receipt,bot_snapshot,jev_skip FROM runs WHERE id=?").get(sourceRunId);
    assert.ok(run && run.status !== "running" && run.ended, "A terminal recorded run must exist");
    const conversation = source.prepare("SELECT id,title,model,endpoint,created,updated,bot_id FROM conversations WHERE id=?").get(run.conversation_id);
    assert.ok(conversation, "Recorded conversation is required");
    const rows = source.prepare("SELECT rowid AS sourceOrder,id,conversation_id,role,content,created,tool_calls,tool_call_id,name,detail,run_id,reasoning,state,bot_snapshot FROM messages WHERE run_id=? ORDER BY rowid").all(sourceRunId);
    assert.ok(rows.length, "Recorded run has messages");
    if (rows[0].role !== "user") {
      const anchor = source.prepare("SELECT rowid AS sourceOrder,id,conversation_id,role,content,created,tool_calls,tool_call_id,name,detail,run_id,reasoning,state,bot_snapshot FROM messages WHERE conversation_id=? AND role='user' AND rowid<? ORDER BY rowid DESC LIMIT 1").get(conversation.id, rows[0].sourceOrder);
      assert.ok(anchor, "A latest user anchor is required"); rows.unshift(anchor);
    }
    assert.equal(source.prepare("SELECT count(*) AS n FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE run_id=?)").get(sourceRunId).n, 0,
      "This replay is for a text-only run; attachments require separately reviewed scoped copying");
    source.exec("COMMIT");
    return { run, conversation, rows };
  } finally { source.close(); }
}
function presentationFingerprint(rows) {
  return hash(rows.map(row => [row.id, row.role, row.content, row.tool_calls, row.tool_call_id, row.name, row.detail, row.reasoning, row.state]));
}
function insert(handle, table, values) {
  const keys = Object.keys(values);
  handle.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map(key => values[key]));
}
// Markdown source and its rendered text differ; IDs and API equality bind the
// exact record, while these authored words check that its visible body is shown.
async function bodyIsShown(locator, source) {
  await locator.waitFor({ state: "visible" });
  assert.equal(await locator.isVisible(), true, "The recorded response body is visible");
  const text = await locator.innerText();
  assert.ok(text.length > source.length * .45, "A substantial recorded answer is rendered");
  const words = [...new Set((source.toLocaleLowerCase().match(/[\p{L}]{4,}/gu) || []).slice(0, 35))];
  const shown = text.toLocaleLowerCase();
  assert.ok(words.filter(word => shown.includes(word)).length >= Math.ceil(words.length * .85), "The visible body belongs to this recorded answer");
  return { characters: text.length, renderedSha256: hash(text) };
}

try {
  const recorded = readRecordedRun(), { run, conversation, rows } = recorded;
  const responses = rows.filter(row => row.role === "assistant" && row.content.trim() && row.state !== "rejected");
  assert.equal(responses.length, 2, "This recorded regression must contain the original and one later full answer");
  const [original, revised] = responses;
  assert.ok(original.detail.trim(), "The original recorded answer carries its Jev revision reason");
  assert.ok(rows.some(row => row.name === "review_answer" && row.created > original.created && row.created < revised.created), "Actual review separates the two answers");
  const bot = identity(run.bot_snapshot || revised.bot_snapshot);
  assert.equal(conversation.bot_id, bot.id, "Handoff histories need a separate multi-bot replay");
  const sourceFingerprint = presentationFingerprint(rows);
  proof.source = { conversationId: conversation.id, status: run.status, messageCount: rows.length,
    originalMessageId: original.id, revisedMessageId: revised.id, presentationSha256: sourceFingerprint,
    originalSha256: hash(original.content), revisedSha256: hash(revised.content), sourcePermissionsCopied: false };
  saveProof();
  phase = "seed-isolated-profile";
  for (const key of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|TYPESAFE_|SEARCH_|AGENT_|OLLAMA_|IMAGE_GENERATOR_|MCP_|NEXT_|__NEXT_)/i.test(key)) delete process.env[key];
  Object.assign(process.env, { NODE_ENV: "production", SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: targetDbPath,
    SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace,
    SPARK_BUILD_DIR: build, SPARK_DEFAULT_TEAM: "presets", SPARK_MCP_HIDDEN: "*", TYPESAFE_ENABLED: "false",
    OLLAMA_LAN_DISCOVERY: "false", AGENT_AUTO_LEARN: "false", LLAMA_MODEL_DIRS: join(output, "no-models"),
    LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", IMAGE_GENERATOR_ENDPOINT: "" });
  delete process.env.ELECTRON_RUN_AS_NODE;
  const { db, closeDb } = await import("../lib/storage/db.ts");
  const { bots } = await import("../lib/team/bots.ts");
  const handle = db();
  const profiles = bots().filter(value => value.id !== bot.id);
  profiles.push({ ...bot, description: "Isolated recorded-history UI test", instructions: "Do not execute tasks.",
    handoffs: false, endpoint: "", model: "", teammates: [], tools: [] });
  handle.exec("BEGIN");
  try {
    handle.prepare("INSERT INTO settings(key,value) VALUES('bot_profiles',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(profiles));
    insert(handle, "conversations", conversation);
    // Recorded receipt fields remain intact except the workspace reference: the
    // app must never follow this replay back into the user's real workspace.
    const receipt = run.receipt ? JSON.stringify(JSON.parse(run.receipt), (key, value) =>
      ["workspace", "root"].includes(key) && value === run.workspace ? workspace : value) : "";
    insert(handle, "runs", { ...run, workspace, receipt, owner_pid: 0, bot_snapshot: JSON.stringify(bot) });
    for (const row of rows) {
      const { sourceOrder: _sourceOrder, ...message } = row;
      insert(handle, "messages", { ...message, run_id: sourceRunId, bot_snapshot: message.bot_snapshot ? JSON.stringify(identity(message.bot_snapshot)) : "" });
    }
    handle.exec("COMMIT");
    assert.equal(presentationFingerprint(handle.prepare("SELECT * FROM messages ORDER BY rowid").all()), sourceFingerprint, "Recorded message text/states/details preserved exactly");
    assert.equal(handle.prepare("SELECT count(*) AS n FROM conversations").get().n, 1);
    assert.equal(handle.prepare("SELECT count(*) AS n FROM runs").get().n, 1);
  } catch (error) { try { handle.exec("ROLLBACK"); } catch { /* Already committed assertion. */ } throw error; }
  finally { closeDb(); }

  phase = "launch-actual-desktop";
  const launcher = join(output, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron');\napp.on('browser-window-created', (_event, window) => { window.webContents.setBackgroundThrottling(false); });\nimport(${JSON.stringify(pathToFileURL(join(stage, "electron/main.js")).href)});\n`);
  const { _electron } = await import(pathToFileURL(playwright).href);
  app = await _electron.launch({ executablePath: join(stage, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(profile), env: { ...process.env } });
  const page = await appWindow(app); page.setDefaultTimeout(20000); await page.emulateMedia({ reducedMotion: "reduce" });
  proof.ownedWindowHidden = await app.evaluate(({ BrowserWindow }) => {
    const own = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http"));
    if (!own) return false;
    own.webContents.setBackgroundThrottling(false); own.hide(); return !own.isVisible();
  });
  const requests = [], pageErrors = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      const action = ["/api/screen", "/api/chat/queue"].includes(url.pathname) && request.method() === "POST" ? request.postDataJSON()?.action : undefined;
      requests.push({ method: request.method(), path: url.pathname, ...(typeof action === "string" ? { action } : {}) });
    }
  });
  page.on("pageerror", error => pageErrors.push({ name: error.name, sha256: hash(error.message) }));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  const base = new URL(page.url()).origin, api = await desktopApiFetch(app, base);
  if (!await page.getByRole("button", { name: `Choose bot: ${bot.name}`, exact: true }).isVisible()) await selectBot(page, bot.name);
  // 2026-12-19: the row's button is named by the chat's title, as before. The redesigned history puts a marker into
  // that button, read out as "Needs your review" after the title, when the chat's last run ended needs_review or waits
  // for an approval (app/ChatHistory.tsx:78-80, from lastRunStatus and awaitingApproval of app/api/conversations/route.ts).
  // The one run seeded here is terminal and has no approval rows, so its recorded status alone says which of the two
  // names the row has. The match stays exact for both: a marker on a run that did not end needs_review fails it too.
  const recordedChatName = run.status === "needs_review" ? `${conversation.title} Needs your review` : conversation.title;
  await page.locator(`[data-conversation-id="${conversation.id}"]`).getByRole("button", { name: recordedChatName, exact: true }).click();

  const screenshot = async name => {
    phase = `${name}-screenshot`;
    // Hidden HWND capture stalled on this Windows host after all DOM assertions
    // passed. Briefly show only this test's window without activating it; never
    // change product show logic or touch any other app/window.
    await app.evaluate(({ BrowserWindow }) => {
      const own = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http"));
      own?.showInactive();
    });
    proof.ownedWindowShownForScreenshot = true;
    try { await page.screenshot({ path: join(output, `${name}.png`), timeout: 15000 }); }
    finally { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http"))?.hide()); }
  };

  const check = async name => {
    phase = name;
    const response = await api(`${base}/api/conversations/${conversation.id}`); assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.messages.find(row => row.id === original.id)?.content, original.content, "API preserves original recorded text");
    assert.equal(data.messages.find(row => row.id === revised.id)?.content, revised.content, "API preserves revised recorded text");
    assert.equal(data.runs.length, 1); assert.equal(data.runs[0].id, sourceRunId); assert.equal(data.runs[0].status, run.status);
    const current = page.locator(`[data-response-id="${revised.id}"][data-review-revision="gather_evidence"]`);
    await current.waitFor();
    assert.equal((await current.locator("[data-review-revision-label] strong").innerText()).trim(), "Revised after Jev review");
    assert.equal(await page.locator(".sp-bot-response .sp-reply:visible").count(), 1, "Exactly one current answer is visible");
    const old = page.locator(`[data-response-id="${original.id}"] details[data-response-status="earlier-version"]`);
    assert.equal(await old.count(), 1); assert.equal(await old.getAttribute("open"), null, "The earlier answer is collapsed by default");
    assert.equal(await old.locator(".sp-reply").isVisible(), false);
    assert.equal(await page.getByText(original.detail, { exact: true }).isVisible(), false, "The old raw review explanation is not a visible answer paragraph");
    const body = await bodyIsShown(current.locator(".sp-reply"), revised.content);
    proof.checks[name] = { currentAnswerOnly: true, expectedReviewLabel: true, earlierVersionCollapsed: true,
      exactRecordedTextInApi: true, terminalStatusPreserved: true, body };
    // Include both the collapsed original and the highlighted current answer.
    await old.evaluate(node => node.scrollIntoView({ block: "start" }));
    await screenshot(name);
    phase = `${name}-expand-original`;
    await old.locator("summary").first().click();
    proof.checks[name].originalBody = await bodyIsShown(old.locator(".sp-reply"), original.content);
    assert.equal(await current.locator(".sp-reply").isVisible(), true);
    proof.checks[name].originalAccessible = true;
    if (name === "initial") await screenshot("earlier-expanded");
  };
  await check("initial");
  await page.reload(); await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  // A fresh main page restores the bot, not a selected completed chat. Reopen
  // this same recorded chat through its real sidebar before checking persistence.
  phase = "reopen-after-reload";
  await page.locator(`[data-conversation-id="${conversation.id}"]`).getByRole("button", { name: recordedChatName, exact: true }).click();
  await check("after-reload");
  phase = "select-dark-through-settings";
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Appearance", exact: true }).click();
  const dark = page.getByRole("group", { name: "Color theme", exact: true }).getByRole("button", { name: "Dark", exact: true });
  const themeSaved = page.waitForResponse(response => response.request().method() === "PATCH" && new URL(response.url()).pathname === "/api/ui-preferences");
  await dark.click();
  assert.equal((await themeSaved).status(), 200, "The real appearance update succeeds");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  // 2026-12-19: the pressed choice still reads "Dark". Each choice's preview was three empty bars and is now a small
  // page drawn with words ("Review the draft", "Two edits", "Open draft.md": span.sp-theme-preview, aria-hidden,
  // app/AgentSettings.tsx:424-426), so the button's whole text begins with them. The label is everything the button
  // holds beside that preview (:427) and must be exactly "Dark", as the whole text had to be while the preview was empty.
  await page.waitForFunction(() => {
    const pressed = document.querySelector('.sp-theme-options button[aria-pressed="true"]');
    const label = [...pressed?.childNodes ?? []].filter(node => !(node.nodeType === 1 && node.matches('.sp-theme-preview[aria-hidden="true"]')));
    return label.map(node => node.textContent).join("").trim() === "Dark";
  });
  const preferences = await page.evaluate(async () => (await fetch("/api/ui-preferences")).json());
  assert.equal(preferences.preferences.theme, "dark", "Actual Appearance UI saves the dark theme");
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await page.reload(); await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  phase = "reopen-dark-after-reload";
  await page.locator(`[data-conversation-id="${conversation.id}"]`).getByRole("button", { name: recordedChatName, exact: true }).click();
  proof.checks.darkTheme = { changedThroughActualAppearanceUi: true, savedViaActualApi: true, preservedAfterReload: true };
  await check("dark-after-reload");
  phase = "verify-no-new-actions";
  proof.requests = requests;
  assert.equal(requests.some(request => request.method === "POST" && (request.path === "/api/chat" || /\/(?:suggest|browser)(?:\/|$)/.test(request.path))), false, "Reading the recorded chat starts no model/browser action");
  assert.ok(requests.filter(request => request.path === "/api/chat/queue" && request.method === "POST").every(request => request.action === "claim"),
    "Opening a terminal chat may inspect leftover queue state but cannot add or interrupt a task");
  assert.ok(requests.filter(request => request.path === "/api/screen" && request.method === "POST").every(request => request.action === "stop"),
    "Normal navigation may stop an empty share, but must never start capture or input");
  assert.deepEqual(pageErrors, []);
  proof.checks.sourceStillUnchanged = presentationFingerprint(readRecordedRun().rows) === sourceFingerprint;
  assert.equal(proof.checks.sourceStillUnchanged, true);
  proof.passed = true; phase = "complete";
  console.log(`PASS actual desktop recorded Jev revision: ${output}`);
} catch (error) {
  // Playwright can include visible personal text in locator diagnostics. Keep
  // only the error kind/hash in the proof and console; the saved UI is private.
  proof.failure = { phase, name: error?.name || "Error", diagnosticSha256: hash(String(error)) };
  console.error(`FAIL recorded Jev UI phase=${phase} (${proof.failure.name}); private proof: ${output}`);
  process.exitCode = 1;
} finally {
  if (app) {
    try { await app.close(); proof.ownedAppClosed = true; }
    catch (error) { proof.ownedAppClosed = false; proof.cleanupErrorSha256 = hash(String(error)); process.exitCode = 1; }
  }
  saveProof();
}
