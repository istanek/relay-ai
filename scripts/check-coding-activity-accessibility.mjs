// Replay the completed, test-owned real coding run in the actual app. No new
// model requests, synthetic run states, personal profile access or route mocks.
// node --experimental-strip-types --import ./tests/register.mjs scripts/check-coding-activity-accessibility.mjs <stage> <previous-proof.json>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { appWindow, launchFolder } from "../tests/helpers.mjs";
import { openBotMenu, selectBot } from "./bot-menu-driver.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
assert.ok(process.argv[2] && process.argv[3], "Pass stage and the previous real coding proof JSON.");
const stage = resolve(process.argv[2]), sourceProofPath = resolve(process.argv[3]), sourceDirectory = dirname(sourceProofPath);
const allowed = relative(join(root, "tests/.tmp"), sourceDirectory);
assert.ok(allowed && !allowed.startsWith("..") && !isAbsolute(allowed), "Replay only a test-owned proof under this checkout's tests/.tmp.");
const sourceProof = JSON.parse(readFileSync(sourceProofPath, "utf8"));
assert.equal(sourceProof.passed, true); assert.equal(sourceProof.actualElectron, true); assert.equal(sourceProof.seededRunStates, false);
const sourceDb = join(sourceDirectory, "profile/spark-chat.db"), build = process.env.SPARK_BUILD_DIR || ".next-check";
assert.equal(existsSync(join(stage, ".env.local")), false);
assert.equal(existsSync(sourceDb + "-wal"), false, "The completed source application must be closed before copying its database.");
const sha = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const sourceSha = sha(sourceDb), output = join(root, "tests/.tmp", `coding-activity-accessibility-${Date.now()}`);
const profile = join(output, "profile"), workspace = join(output, "workspace"), targetDb = join(profile, "spark-chat.db");
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true }); copyFileSync(sourceDb, targetDb);
const database = new DatabaseSync(targetDb, { readOnly: true });
let conversationId;
try {
  assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.equal(database.prepare("SELECT count(*) n FROM runs WHERE status='running'").get().n, 0);
  const parent = database.prepare("SELECT r.id,r.conversation_id FROM runs r JOIN task_attempts a ON a.run_id=r.id AND a.parent_run_id IS NULL JOIN coding_tasks c ON c.task_id=a.task_id WHERE r.status='completed' ORDER BY r.started DESC LIMIT 1").get();
  assert.ok(parent); conversationId = parent.conversation_id;
} finally { database.close(); }
const proof = { stage, buildId: readFileSync(join(stage, build, "BUILD_ID"), "utf8").trim(), sourceProof: sourceProofPath,
  provenance: "Read-only copy of the completed test-owned real coding run", actualElectron: true, providerInference: false,
  routeMocks: false, syntheticRunStates: false, personalProfileAccess: false, sourceDatabaseSha256: sourceSha,
  runtimeSources: Object.fromEntries(["app/BotMenu.tsx", "app/TeamActivity.tsx"].map(path => [path, sha(join(stage, path))])), checks: {}, passed: false };
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
  SPARK_CHAT_DB: targetDb, SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: join(profile, "agent"),
  SPARK_LOG_DIR: join(profile, "logs"), AGENT_WORKSPACE: workspace, AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false",
  SPARK_MCP_HIDDEN: "*", SPARK_MCP_SERVERS: "", OBSIDIAN_VAULT: "", TYPESAFE_ENABLED: "false", REDUCER_ENDPOINT: "", REDUCER_MODEL: "",
  X_SEARCH_ENDPOINT: "", IMAGE_GENERATOR_ENDPOINT: "", LLAMA_MODEL_DIRS: join(output, "no-models"), LLM_ENDPOINTS: "unconfigured",
  LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", LLM_MODEL: "" });
let app;
try {
  app = await _electron.launch({ executablePath: join(stage, "node_modules/electron/dist/electron.exe"), args: [join(stage, "electron/main.js")],
    cwd: launchFolder(join(output, "launch")), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000);
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) if (window.webContents.getURL().startsWith("http")) window.setSize(1440, 900); });
  await page.getByRole("button", { name: "New chat", exact: true }).waitFor();
  const data = await page.evaluate(async () => (await fetch("/api/conversations", { cache: "no-store" })).json());
  const chat = data.conversations.find(item => item.id === conversationId); assert.ok(chat?.codingActivity);
  const activity = chat.codingActivity; assert.equal(activity.worker.phase, "completed"); assert.equal(activity.reviewer.phase, "completed");
  await selectBot(page, activity.worker.bot.name);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  const header = page.locator(`[data-coding-surface="header"][data-conversation-id="${conversationId}"]`);
  await header.waitFor();
  assert.equal(await header.locator(".sp-activity-summary").innerText(), "Completed");
  assert.equal(await header.locator("[data-coding-role]").count(), 0, "Role details stay in the activity popover");
  assert.equal(await page.locator(".sp-bot-trigger").getAttribute("aria-description"), "Implementation completed");
  await page.getByRole("button", { name: /^Team activity:/ }).click();
  const panel = page.locator(`[data-coding-surface="activity"][data-conversation-id="${conversationId}"]`);
  for (const surface of [panel]) for (const role of ["worker", "reviewer"]) {
    const entry = surface.locator(`[data-coding-role="${role}"]`); await entry.waitFor();
    assert.equal(await entry.getAttribute("data-phase"), "completed");
    assert.ok((await entry.innerText()).includes(activity[role].bot.name));
    assert.ok((await entry.innerText()).includes(activity[role].label));
    assert.equal(await entry.getAttribute("title"), null);
  }
  await page.screenshot({ path: join(output, "completed-activity-no-tooltips.png") });
  proof.checks.completedHeaderAndActivity = true;
  const menu = await openBotMenu(page);
  for (const role of ["worker", "reviewer"]) {
    const bot = menu.getByRole("button", { name: activity[role].bot.name, exact: true });
    assert.equal(await bot.getAttribute("data-bot-status"), "completed");
    const icon = bot.getByRole("img", { name: "Bot completed its latest task", exact: true });
    assert.equal(await icon.getAttribute("aria-description"), activity[role].label);
    assert.equal(await icon.getAttribute("title"), null);
  }
  assert.equal(await page.locator("[title]").count(), 0, "The actual rendered app has no tooltip title attributes.");
  await page.screenshot({ path: join(output, "completed-bot-menu-no-tooltips.png") });
  proof.checks.completedBotMenuAccessibleDescriptions = true;
  proof.checks.noRenderedTitles = true;
  assert.deepEqual(errors, []); proof.checks.noRendererErrors = true;
  const after = new DatabaseSync(targetDb, { readOnly: true });
  const before = new DatabaseSync(sourceDb, { readOnly: true });
  try {
    for (const table of ["runs", "messages", "task_usage"]) assert.equal(after.prepare(`SELECT count(*) n FROM ${table}`).get().n, before.prepare(`SELECT count(*) n FROM ${table}`).get().n, `Opening recorded activity must not create ${table}`);
  } finally { after.close(); before.close(); }
  proof.checks.noNewRunsMessagesOrModelUsage = true; proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); process.exitCode = 1; }
finally {
  if (app) await app.close().catch(() => {});
  assert.equal(sha(sourceDb), sourceSha, "The recorded source database remains byte-identical.");
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ passed: proof.passed, proof: join(output, "proof.json"), buildId: proof.buildId, error: proof.error }));
}
