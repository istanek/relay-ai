import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { desktopApiFetch } from "./desktop-api.mjs";
import { appWindow, buildDirectory, launchFolder } from "../tests/helpers.mjs";
import { selectBot } from "./bot-menu-driver.mjs";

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
  SPARK_BUILD_DIR: buildDirectory(root, ".next-mailfix"), SPARK_TEAM_VIEW_ON_TASK: "open", AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false", LLAMA_MODEL_DIRS: join(output, "no-models"), LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", IMAGE_GENERATOR_ENDPOINT: "" });
delete env.ELECTRON_RUN_AS_NODE;
const launcher = join(output, "launch.cjs");
writeFileSync(launcher, `const {app}=require('electron'); app.on('browser-window-created',(_e,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);}); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const proof = { sourceVersion: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, buildDirectory: env.SPARK_BUILD_DIR, application: "electron/main.js", history: "synthetic isolated database fixture", routeStubs: false, modelCalls: false, clipboardWritten: false, checks: {}, passed: false };
let app;
try {
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env });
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
  // The bot the task is handed to, taken from the team this profile actually has rather than written down here. The
  // fixture named a bot id of its own ("coder", called Mia); the bundled team that replaced the presets gives that id
  // to Picaso, so this was asserting a pairing no profile has had since 2026-09-23.
  const recipient = (await api("/api/bots")).bots.find(bot => bot.id !== "spark");
  assert.ok(recipient, "the team has a second bot to hand the task to");
  await app.evaluate((_electron, { complete, reasoningOnly, budget, workspace, recipient }) => {
    const db = globalThis.sparkChatDb, now = Date.now();
    const spark = { id: "spark", name: "Spark", avatar: "S", color: "#a78bfa" };
    const mia = { id: recipient.id, name: recipient.name, avatar: recipient.avatar, color: recipient.color };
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
        row("assistant", `Handing the fixture to ${mia.name}.`, "", spark, { calls: JSON.stringify([{ id: callId, function: { name: "handoff_to_bot" } }]) });
        // approved: the flag lib/storage/db.ts requires before it treats a handoff as one - without it the conversation
        // still belongs to the sender, which is why this fixture was a state the app never writes.
        row("tool", JSON.stringify({ handoff, approved: true }), "", spark, { callId, name: "handoff_to_bot" });
        row("assistant", "Fixture finished with a meaningful final answer.", "Synthetic final-round reasoning.", mia);
        row("assistant", "  ", "", mia); // Empty trailing rounds must not erase the final answer.
        // What a real handoff leaves behind: recordTaskHandoff (lib/team/taskCoordinator.ts) moves the conversation to
        // the recipient. Without this the fixture was a state the app never produces, and opening it showed the
        // sender's view - where botConversationTurns correctly filters the recipient's answer out.
        // And the task ledger the owner is derived from (conversationHandoffOwners, lib/storage/db.ts), plus the column
        // recordTaskHandoff moves. Together these are what a real transfer leaves behind.
        db.prepare("INSERT INTO agent_tasks(id,conversation_id,owner_bot_id,state,round_limit,rounds_used,created,updated) VALUES(?,?,?,?,?,?,?,?)").run(`${conversation.id}-task`, conversation.id, mia.id, "completed", 80, 43, now, now);
        db.prepare("INSERT INTO task_attempts(run_id,task_id,work_key,attempt_no,state,started,ended) VALUES(?,?,?,?,?,?,?)").run(runId, `${conversation.id}-task`, "parent", 1, "completed", now, now + 1000);
        db.prepare("UPDATE conversations SET bot_id=? WHERE id=?").run(mia.id, conversation.id);
      }
    }
  }, { complete, reasoningOnly, budget, workspace, recipient });
  const open = async (conversation, bot) => {
    await page.reload();
    // A handed-over conversation belongs to the recipient and the sidebar lists the active bot's chats, so
    // the user picks that bot first - which is where the app already is when the handoff happens live.
    if (bot) await selectBot(page, bot.name);
    await page.locator(`[data-conversation-id="${conversation.id}"] > button[data-navigate]`).click();
    await page.locator(".sp-turn").waitFor();
  };
  await open(complete, recipient);
  const history = page.locator('details[aria-label="Run activity"]');
  assert.equal(await history.count(), 1);
  assert.equal(await history.evaluate(node => node.open), false);
  assert.equal(await page.locator(".sp-bot-response").count(), 1);
  assert.equal(await page.locator(".sp-bot-response").getAttribute("data-bot-id"), recipient.id);
  assert.equal(await page.locator(".sp-bot-response .sp-author strong").innerText(), recipient.name);
  assert.match(await page.locator(".sp-bot-response .sp-reply").innerText(), /meaningful final answer/);
  // In the recipient's view the transfer is the banner at the top of the chat, not a row inside the turn: the
  // turns before the takeover are the sender's, and botConversationTurns cuts them (lib/team/botConversationView.ts).
  await page.locator(".sp-delegated-context").filter({ hasText: "Task from Spark" }).waitFor();
  assert.equal(await page.getByText("Synthetic reasoning round 40.", { exact: true }).count(), 0, "Collapsed history is not mounted");
  await capture("collapsed-chat.png");
  // The rounds that led to that answer are the sender's work, and so is the Run activity holding them: the
  // recipient's view starts at the takeover. Spark's view of the same conversation is where they are.
  await page.getByRole("button", { name: "View Spark history", exact: true }).click();
  await page.locator(".sp-delegated-context").filter({ hasText: "Task transferred to" }).waitFor();
  // 41: Spark's own first update and the 40 rounds of thinking behind it. The 43 this expected counted the whole
  // conversation, which no view has shown since turns were filtered per bot. The summary carries the number
  // whether or not the list is open, so it is read before the click rather than racing the render after it.
  assert.match(await history.locator("summary").innerText(), /41 entries/);
  await history.locator("summary").click();
  await history.locator("li").first().waitFor();
  assert.equal(await history.locator("li").count(), 41);
  await history.getByText("Synthetic reasoning round 40.", { exact: true }).waitFor();
  const earlierImage = history.getByRole("img", { name: "Earlier image", exact: true });
  await earlierImage.waitFor();
  await page.waitForFunction(() => document.querySelector('img[alt="Earlier image"]')?.naturalWidth === 72);
  await history.getByRole("button", { name: "Open code review", exact: true }).click();
  const taskPanel = page.getByRole("region", { name: "Task workspace", exact: true });
  await taskPanel.getByRole("tab", { name: "Files", selected: true, exact: true }).waitFor();
  await taskPanel.getByRole("region", { name: "Code content", exact: true }).getByText("history-code-fixture", { exact: false }).waitFor();
  proof.checks.collapsedRoundsFinalIdentityAndEarlierArtifacts = true;
  await capture("expanded-activity-code-review.png");
  await open(complete, recipient); assert.equal(await history.evaluate(node => node.open), false);
  proof.checks.reopenedHistoryCollapsedByDefault = true;
  // Owned by Spark, and the sidebar lists the active bot's chats, so say whose chat to open.
  await open(reasoningOnly, { name: "Spark" });
  assert.equal(await page.locator(".sp-bot-response,.sp-author").count(), 0);
  assert.equal(await history.count(), 1); assert.equal(await history.evaluate(node => node.open), false);
  proof.checks.fortyThinkingRoundsProduceNoEmptyAvatars = true;
  await capture("thinking-only-collapsed.png");
  await open(budget, { name: "Spark" });
  await page.locator(".sp-receipt > summary").click();
  const oversight = page.locator('[aria-label="Live task oversight"]');
  await oversight.getByText("Task: Paused · 21 / 80 shared model requests", { exact: true }).waitFor();
  await oversight.getByText("Attempt 1: Attempt limit reached", { exact: true }).waitFor();
  assert.match(await oversight.innerText(), /59 remaining shared requests/);
  proof.checks.attemptCapKeepsSharedAllowanceVisible = true;
  await capture("attempt-budget-remaining.png");
  // Reopening a chat now opens the Team map. The owner can still inspect the timeline.
  await page.getByRole("button", { name: "Team", exact: true, pressed: true }).waitFor();
  await taskPanel.getByRole("tab", { name: "Team", selected: true, exact: true }).waitFor();
  await taskPanel.locator(".sp-team-map .sp-team-node").waitFor();
  await taskPanel.getByRole("button", { name: "Show timeline", exact: true }).click();
  const timeline = taskPanel.getByRole("list", { name: "Activity timeline", exact: true });
  await timeline.getByText("Task owner", { exact: true }).waitFor();
  assert.equal(await timeline.getByRole("listitem").count(), 1);
  await taskPanel.getByRole("button", { name: "Show map", exact: true }).click();
  await taskPanel.locator(".sp-team-map .sp-team-node").waitFor();
  await taskPanel.getByRole("button", { name: "Close task panel", exact: true }).click();
  proof.checks.singleAgentTimeline = true;
  // Saving remains in Settings, so verify the saved state before returning to chat.
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  const saveSettings = async () => {
    await settings.getByRole("button", { name: "Save settings", exact: true }).click();
    await settings.getByText("Settings saved.", { exact: true }).waitFor();
    await settings.getByRole("button", { name: "Done", exact: true }).click();
    await settings.waitFor({ state: "hidden" });
  };
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Agent", exact: true }).click();
  await page.getByText("Advanced settings", { exact: true }).click();
  const maxRounds = page.getByRole("spinbutton", { name: "Tool rounds per attempt (0 = Auto)", exact: true });
  assert.equal(await maxRounds.getAttribute("min"), "0");
  // The memory upkeep's request to a bot's model is the user's to turn on: off in a fresh profile, kept once saved.
  const mergeNotes = page.getByRole("checkbox", { name: /^Let the memory upkeep merge similar notes/ });
  assert.equal(await mergeNotes.isChecked(), false); await mergeNotes.check();
  await maxRounds.fill("17");
  await saveSettings();
  assert.equal((await api("/api/agent-settings")).settings.maxRounds, 17);
  assert.equal((await api("/api/agent-settings")).settings.mergeSimilarNotes, true);
  await page.getByRole("button", { name: "Settings", exact: true }).click(); await page.getByRole("button", { name: "Agent", exact: true }).click(); await page.getByText("Advanced settings", { exact: true }).click();
  assert.equal(await maxRounds.inputValue(), "17"); await page.getByRole("button", { name: "Restore recommended limits", exact: true }).click(); assert.equal(await maxRounds.inputValue(), "0");
  assert.equal(await mergeNotes.isChecked(), true, "Restoring the recommended limits is not a decision about memory"); await mergeNotes.uncheck();
  await saveSettings();
  assert.equal((await api("/api/agent-settings")).settings.maxRounds, 0);
  assert.equal((await api("/api/agent-settings")).settings.mergeSimilarNotes, false);
  proof.checks.explicitAndAutomaticAttemptSettingsPersist = true;
  // Deleting a chat that taught the bot something says so, and offers to forget it. A chat that taught nothing goes
  // without a question, as it always has.
  await app.evaluate((_electron, { conversation }) => {
    const db = globalThis.sparkChatDb, now = Date.now();
    db.prepare("INSERT INTO agent_memories(id,bot_id,scope,key,value,author,source_conversation_id,created,updated) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(`${conversation.id}-note`, "spark", "global", "deploy-host", "builds run on the ARM box", "agent", conversation.id, now, now);
  }, { conversation: reasoningOnly });
  await page.reload();
  // Only the chat itself is a navigation target. Rename and Delete live in its Actions menu.
  const remove = async conversation => {
    const row = page.locator(`[data-conversation-id="${conversation.id}"]`);
    await row.getByRole("button", { name: `Actions for ${conversation.title}`, exact: true }).click();
    await row.getByRole("button", { name: `Delete ${conversation.title}`, exact: true }).click();
  };
  await remove(complete);
  await page.getByRole("dialog", { name: "Delete chat", exact: true }).waitFor({ state: "detached", timeout: 2000 }).catch(() => {});
  assert.equal(await page.getByRole("dialog", { name: "Delete chat", exact: true }).count(), 0, "a chat that taught nothing is deleted without a question");
  const confirm = page.getByRole("dialog", { name: "Delete chat", exact: true });
  await remove(reasoningOnly);
  await confirm.waitFor();
  // Optional backup and note removal now lives in a disclosure, with Undo available immediately.
  await confirm.locator(".rs-delete-options > summary").click();
  await confirm.getByText("deploy-host", { exact: false }).waitFor();
  await confirm.getByLabel("Also forget what was learned here", { exact: true }).click();
  await confirm.getByRole("button", { name: "Delete and forget", exact: true }).click();
  await confirm.waitFor({ state: "detached" });
  await page.locator(`[data-conversation-id="${reasoningOnly.id}"]`).waitFor({ state: "detached" });
  // The chat leaves the list at once and is deleted after ten seconds of Undo (lib/storage/undoableDelete.ts); Delete now sends it.
  await page.locator(".sp-undo-toast summary").click();
  await page.getByRole("button", { name: "Delete now", exact: true }).click();
  for (let tries = 0; tries < 50 && (await api(`/api/conversations/${reasoningOnly.id}`).catch(() => null))?.conversation; tries++) await page.waitForTimeout(100);
  assert.equal((await api(`/api/agent-memory?workspace=${encodeURIComponent(workspace)}`)).memories?.some(note => note.key === "deploy-host") ?? false, false,
    "what that chat taught went with it");
  proof.checks.deletingAChatOffersToForgetWhatItTaught = true;

  assert.deepEqual(errors, []); proof.passed = true;
  console.log(`PASS actual native UI/API: collapsed repeated rounds, final bot attribution, earlier image/code, task budget labels and Auto settings. Synthetic history, no model calls. Evidence: ${output}`);
} catch (error) { proof.error = String(error); throw error; }
finally { if (app) await app.close(); writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2)); }
