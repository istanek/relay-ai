import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import electronPath from "electron";
import { _electron } from "playwright";
import { appWindow, tempWorkspace, launchFolder } from "./helpers.mjs";

// Real receipt rendering in an isolated desktop profile. The two stored runs are
// synthetic UI fixtures; no user history, model or account connection is used.
// SPARK_BUILD_DIR=<build> node --experimental-strip-types --import ./tests/register.mjs tests/ui-run-details-collapse.mjs
const root = dirname(dirname(fileURLToPath(import.meta.url)));
if (process.argv.includes("--seed")) {
  const db = await import("../lib/storage/db.ts"), { beginRun } = await import("../lib/agent/runs.ts"), { buildReceipt } = await import("../lib/storage/receipts.ts");
  const conversation = db.createConversation("Run details collapse fixture");
  for (let index = 0; index < 2; index++) {
    const entry = beginRun(conversation.id, process.env.AGENT_WORKSPACE, "fixture", "fixture-model"), runId = entry.run.id;
    db.addMessage(conversation.id, "user", `Show receipt ${index + 1}.`, { runId });
    db.addMessage(conversation.id, "assistant", `Completed fixture ${index + 1}.`, { runId });
    entry.dispose(); db.finishRun(runId, "completed");
    const receipt = buildReceipt(runId);
    receipt.contract = { objective: `Receipt ${index + 1}: long acceptance record`, scope: [], constraints: [], risks: [],
      acceptance: Array.from({ length: 90 }, (_, row) => `Check ${row + 1}: recorded acceptance evidence remains available when this run is expanded.`) };
    db.saveReceipt(runId, receipt);
  }
  db.closeDb(); console.log(`SEED ${conversation.id}`); process.exit(0);
}
const build = process.env.SPARK_BUILD_DIR;
if (!build) throw new Error("Set SPARK_BUILD_DIR to the production build to verify.");
const temp = tempWorkspace(), output = join(root, "tests/.tmp/ui-run-details-collapse");
mkdirSync(output, { recursive: true });
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_|OLLAMA_)/i.test(name)) delete env[name];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: join(temp.path, "profile"),
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: join(temp.path, "logs"), AGENT_WORKSPACE: join(temp.path, "workspace"),
  LLAMA_MODEL_DIRS: join(temp.path, "no-models"), LLAMA_PORT: "9", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
  SPARK_MCP_HIDDEN: "*", SPARK_MCP_SERVERS: "", LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai" });
const seeded = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, fileURLToPath(import.meta.url), "--seed"],
  { cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 120000 });
const conversationId = seeded.stdout?.split(/\r?\n/).find(line => line.startsWith("SEED "))?.slice(5);
if (!conversationId) { temp.cleanup(); throw new Error(`Fixture seeding failed: ${seeded.stderr || seeded.error}`); }
const launcher = join(temp.path, "launch.cjs");
writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
const errors = [], checks = [];
let app;
try {
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(15000); page.on("pageerror", error => errors.push(error.message));
  await page.locator(`.sp-rail-row[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  const receipts = page.locator("details.sp-receipt"), first = receipts.nth(0), target = receipts.nth(1);
  await target.locator(":scope > summary").waitFor();
  assert.equal(await receipts.count(), 2);
  assert.equal(await receipts.locator("button.sp-receipt-collapse:visible").count(), 0);
  await first.locator(":scope > summary").click();
  await target.locator(":scope > summary").click();
  const button = target.getByRole("button", { name: "Collapse run details", exact: true });
  assert.equal(await button.evaluate(element => element.parentElement === element.closest("details").lastElementChild), true, "collapse action follows the entire receipt");
  await button.scrollIntoViewIfNeeded();
  const before = await target.evaluate(element => ({ summaryBottom: element.querySelector(":scope > summary").getBoundingClientRect().bottom,
    streamTop: element.closest(".sp-stream").getBoundingClientRect().top }));
  assert.ok(before.summaryBottom < before.streamTop, "long receipt places its summary above the viewport");
  await button.click();
  const assertCollapsed = async () => {
    await page.waitForFunction(() => { const rows = document.querySelectorAll("details.sp-receipt"); return rows[0].open && !rows[1].open; });
    assert.equal(await target.locator(":scope > summary").evaluate(element => document.activeElement === element), true, "focus returns to the matching summary");
    const bounds = await target.locator(":scope > summary").evaluate(element => {
      const summary = element.getBoundingClientRect(), stream = element.closest(".sp-stream").getBoundingClientRect();
      return { top: summary.top, bottom: summary.bottom, streamTop: stream.top, streamBottom: stream.bottom, pageTop: window.scrollY };
    });
    assert.ok(bounds.top >= bounds.streamTop - 1 && bounds.bottom <= bounds.streamBottom + 1, `summary is visible after collapse: ${JSON.stringify(bounds)}`);
    assert.equal(bounds.pageTop, 0, "the outer document does not scroll");
    assert.equal(await button.isVisible(), false);
  };
  await assertCollapsed(); checks.push("bottom click closes only the selected long receipt and restores visible summary focus");
  await page.keyboard.press("Enter"); await button.waitFor(); checks.push("original summary still reopens with the keyboard");
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith("http"));
    window.setMinimumSize(320, 500); window.setContentSize(390, 844);
  });
  await page.evaluate(async () => { await fetch("/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "black" }) }); document.documentElement.dataset.theme = "black"; });
  await button.scrollIntoViewIfNeeded();
  assert.ok(await button.evaluate(element => element.getBoundingClientRect().width <= element.closest(".sp-receipt").getBoundingClientRect().width), "button fits narrow receipt");
  await button.focus(); await page.keyboard.press("Space"); await assertCollapsed();
  checks.push("keyboard collapse works in narrow black-theme layout");
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ passed: true, build, checks, errors, profile: "isolated", fixture: "two synthetic completed runs with 90 acceptance rows each" }, null, 2));
  console.log("PASS " + checks.join("; "));
} finally { if (app) await app.close(); temp.cleanup(); }
