import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { desktopApiFetch } from "./desktop-api.mjs";
import { appWindow, buildDirectory } from "../tests/helpers.mjs";

// Actual main.js, database, HTTP and renderer. Only the saved conversation data
// is synthetic; no route/provider stubs, model calls or private history copies.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
assert.equal(existsSync(join(root, ".env.local")), false);
const output = join(root, "tests/.tmp", `run-activity-ui-${Date.now()}`);
const profile = join(output, "profile"), workspace = join(output, "workspace");
mkdirSync(profile, { recursive: true }); mkdirSync(join(workspace, "images"), { recursive: true });
await sharp({ create: { width: 72, height: 48, channels: 3, background: "#38bdf8" } }).png().toFile(join(workspace, "images", "history.png"));
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
Object.assign(env, { NODE_ENV: "production", SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, "test.db"), SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace,
  SPARK_BUILD_DIR: buildDirectory(root, ".next-mailfix"), AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false", LLAMA_MODEL_DIRS: join(output, "no-models"), LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", IMAGE_GENERATOR_ENDPOINT: "" });
delete env.ELECTRON_RUN_AS_NODE;
const launcher = join(output, "launch.cjs");
writeFileSync(launcher, `const {app}=require('electron'); app.on('browser-window-created',(_e,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);}); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const proof = { sourceVersion: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, buildDirectory: env.SPARK_BUILD_DIR, application: "electron/main.js", history: "synthetic isolated database fixture", routeStubs: false, modelCalls: false, clipboardWritten: false, checks: {}, passed: false };
let app;
try {
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], env });
  const page = await appWindow(app), errors = []; page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  const base = new URL(page.url()).origin, fetch = await desktopApiFetch(app, base);
  const api = async (path, body) => {
    const response = await fetch(base + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
    assert.equal(response.status, 200); return response.json();
  };
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
    await page.waitForTimeout(150);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(png, "base64"));
  };
  const create = async title => (await api("/api/conversations", { title, bot_id: "spark" })).conversation;
  const complete = await create("Activity grouping fixture"), reasoningOnly = await create("Thinking-only fixture"), budget = await create("Attempt budget fixture");
  await app.evaluate((_electron, { complete, reasoningOnly, budget, workspace }) => {
    const db = globalThis.sparkChatDb, now = Date.now();
    const spark = { id: "spark", name: "Spark", avatar: "S", color: "#a78bfa" }, mia = { id: "coder", name: "Mia", avatar: "M", color: "#fb923c" };
    const insert = db.prepare("INSERT INTO messages(id,conversation_id,role,content,created,run_id,reasoning,state,bot_snapshot,tool_calls,tool_call_id,name) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
    for (const conversation of [complete, reasoningOnly, budget]) {
      const isBudget = conversation.id === budget.id, runId = `${conversation.id}-run`;
      db.prepare("INSERT INTO runs(id,conversation_id,status,workspace,endpoint,model,started,ended,error) VALUES(?,?,?,?,?,?,?,?,?)").run(runId, conversation.id, isBudget ? "budget_exhausted" : "completed", workspace, "unconfigured", "fixture-model", now, now + 1000, isBudget ? "Reached the limit of 20 tool rounds." : "");
      let sequence = 0;
      const row = (role, content, thinking = "", bot = spark, extra = {}) => insert.run(`${conversation.id}-message-${sequence}`, conversation.id, role, content, now + sequence++, runId, thinking, "done", JSON.stringify(bot), extra.calls || "", extra.callId || "", extra.name || "");
      row("user", "Explain the synthetic fixture result.");
      if (isBudget) {
        row("assistant", "Progress saved; more work remains.");
        db.prepare("INSERT INTO agent_tasks(id,conversation_id,owner_bot_id,state,round_limit,rounds_used,created,updated) VALUES(?,?,?,?,?,?,?,?)").run(`${conversation.id}-task`, conversation.id, "spark", "budget_exhausted", 80, 21, now, now);
        db.prepare("INSERT INTO task_attempts(run_id,task_id,work_key,attempt_no,state,started,ended) VALUES(?,?,?,?,?,?,?)").run(runId, `${conversation.id}-task`, "parent", 1, "budget_exhausted", now, now + 1000);
        continue;
      }
      if (conversation.id === complete.id) row("assistant", "Initial fixture update.\n\n![Earlier image](/api/artifacts?file=images%2Fhistory.png&runId=" + runId + ")\n\n```js\nconsole.log('history-code-fixture');\n```", "Synthetic first-round reasoning.");
      for (let i = 0; i < 40; i++) row("assistant", "", `Synthetic reasoning round ${i + 1}.`);
      if (conversation.id === complete.id) {
        const handoff = { from: spark, to: mia, reason: "Synthetic delegation fixture" }, callId = `${conversation.id}-handoff`;
        row("assistant", "Handing the fixture to Mia.", "", spark, { calls: JSON.stringify([{ id: callId, function: { name: "handoff_to_bot" } }]) });
        row("tool", JSON.stringify({ handoff }), "", spark, { callId, name: "handoff_to_bot" });
        row("assistant", "Fixture finished with a meaningful final answer.", "Synthetic final-round reasoning.", mia);
        row("assistant", "  ", "", mia); // Empty trailing rounds must not erase the final answer.
      }
    }
  }, { complete, reasoningOnly, budget, workspace });
  const open = async conversation => {
    await page.reload();
    await page.locator(`[data-conversation-id="${conversation.id}"] > button`).click();
    await page.locator(".sp-turn").waitFor();
  };
  await open(complete);
  const history = page.locator('details[aria-label="Run activity"]');
  assert.equal(await history.count(), 1);
  assert.equal(await history.evaluate(node => node.open), false);
  assert.equal(await page.locator(".sp-bot-response").count(), 1);
  assert.equal(await page.locator(".sp-bot-response").getAttribute("data-bot-id"), "coder");
  assert.equal(await page.locator(".sp-bot-response .sp-author strong").innerText(), "Mia");
  assert.match(await page.locator(".sp-bot-response .sp-reply").innerText(), /meaningful final answer/);
  assert.equal(await page.locator(".sp-handoff").count(), 1);
  assert.equal(await page.getByText("Synthetic reasoning round 40.", { exact: true }).count(), 0, "Collapsed history is not mounted");
  await capture("collapsed-chat.png");
  await history.locator("summary").click();
  assert.equal(await history.locator("li").count(), 43);
  await history.getByText("Synthetic reasoning round 40.", { exact: true }).waitFor();
  const earlierImage = history.getByRole("img", { name: "Earlier image", exact: true });
  await earlierImage.waitFor();
  await page.waitForFunction(() => document.querySelector('img[alt="Earlier image"]')?.naturalWidth === 72);
  await history.getByRole("button", { name: "Open code review", exact: true }).click();
  await page.getByRole("region", { name: "Code content", exact: true }).getByText("history-code-fixture", { exact: false }).waitFor();
  proof.checks.collapsedRoundsFinalIdentityAndEarlierArtifacts = true;
  await capture("expanded-activity-code-review.png");
  await open(complete); assert.equal(await history.evaluate(node => node.open), false);
  proof.checks.reopenedHistoryCollapsedByDefault = true;
  await open(reasoningOnly);
  assert.equal(await page.locator(".sp-bot-response,.sp-author").count(), 0);
  assert.equal(await history.count(), 1); assert.equal(await history.evaluate(node => node.open), false);
  proof.checks.fortyThinkingRoundsProduceNoEmptyAvatars = true;
  await capture("thinking-only-collapsed.png");
  await open(budget);
  await page.locator(".sp-receipt > summary").click();
  const oversight = page.locator('[aria-label="Live task oversight"]');
  await oversight.getByText("Task: Paused · 21 / 80 shared model requests", { exact: true }).waitFor();
  await oversight.getByText("Attempt 1: Attempt limit reached", { exact: true }).waitFor();
  assert.match(await oversight.innerText(), /59 remaining shared requests/);
  proof.checks.attemptCapKeepsSharedAllowanceVisible = true;
  await capture("attempt-budget-remaining.png");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Agent", exact: true }).click();
  await page.getByText("Advanced settings", { exact: true }).click();
  const maxRounds = page.getByRole("spinbutton", { name: "Tool rounds per attempt (0 = Auto)", exact: true });
  assert.equal(await maxRounds.getAttribute("min"), "0");
  await maxRounds.fill("17"); await page.getByRole("button", { name: "Save settings", exact: true }).click();
  await page.getByRole("region", { name: "Settings", exact: true }).waitFor({ state: "hidden" });
  assert.equal((await api("/api/agent-settings")).settings.maxRounds, 17);
  await page.getByRole("button", { name: "Settings", exact: true }).click(); await page.getByRole("button", { name: "Agent", exact: true }).click(); await page.getByText("Advanced settings", { exact: true }).click();
  assert.equal(await maxRounds.inputValue(), "17"); await page.getByRole("button", { name: "Restore recommended limits", exact: true }).click(); assert.equal(await maxRounds.inputValue(), "0");
  await page.getByRole("button", { name: "Save settings", exact: true }).click(); await page.getByRole("region", { name: "Settings", exact: true }).waitFor({ state: "hidden" });
  assert.equal((await api("/api/agent-settings")).settings.maxRounds, 0);
  proof.checks.explicitAndAutomaticAttemptSettingsPersist = true;
  assert.deepEqual(errors, []); proof.passed = true;
  console.log(`PASS actual native UI/API: collapsed repeated rounds, final bot attribution, earlier image/code, task budget labels and Auto settings. Synthetic history, no model calls. Evidence: ${output}`);
} catch (error) { proof.error = String(error); throw error; }
finally { if (app) await app.close(); writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2)); }
