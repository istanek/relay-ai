import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";
import { activeBot, configureBot, selectBot } from "./bot-menu-driver.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, server, log = "";
const errors = [], inference = [];
let reviewMode = "suggestion", heldReview;
const reviews = [], suggestion = "Prepare an engineering brief covering the fixture's decisions and open questions.";
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: ["test-model", "code-model", "review-model"].map(id => ({ id })) }));
  if (body.messages?.[0]?.content?.startsWith("Review the clarity of a proposed autonomous task")) {
    reviews.push(body);
    const value = reviewMode === "clear" ? { status: "clear", explanation: "The expected result is clear.", suggestion: null, questions: [] }
      : { status: "needs_clarification", explanation: "The fixture brief should state its expected contents.", suggestion: reviewMode === "questions" ? null : suggestion, questions: ["Which fixture notes should be used?"] };
    const send = () => response.end(JSON.stringify({ choices: [{ message: { content: reviewMode === "invalid" ? "Not a review" : JSON.stringify(value) }, finish_reason: "stop" }] }));
    if (reviewMode === "hold") { heldReview = send; return; }
    return send();
  }
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(body).includes("Research fixture") ? "Scout fixture chat" : "Team fixture chat" }, finish_reason: "stop" }] }));
  inference.push(body);
  const prompt = body.messages.findLast(message => message.role === "user")?.content || "";
  if (String(prompt).includes("Handoff fixture") && !body.messages.some(message => message.role === "tool")) return reply(response, { content: "Forge will implement this.", calls: [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: "Engineering work belongs with Forge." } }] });
  return reply(response, { content: body.model === "code-model" ? "Forge completed the fixture." : "Scout researched the fixture." });
}, { metadata: true });

try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { SPARK_DEFAULT_TEAM: "presets", NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "no-models"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Test provider", LLM_TEST_TYPE: "openai", LLM_MODEL: "test-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024" });
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "Isolated UI server must start."); delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  const page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(30000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const output = join(root, "tests/.tmp/ui-bots-cron"); mkdirSync(output, { recursive: true });
  const capture = async name => {
    // The hidden window may have a previous compositor frame. Warm up capture,
    // allow a paint, then save only the application's current surface.
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
    await page.waitForTimeout(250);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(png, "base64"));
  };
  const panel = () => page.getByRole("region", { name: "Autonomous tasks", exact: true });
  // The new task list keeps the schedule controls in More. The form opens separately, with the background inert.
  const brief = "Daily engineering brief";
  const editor = () => page.getByRole("dialog", { name: /^(New task|Edit Daily engineering brief)$/ });
  const expandBrief = () => panel().getByRole("button", { name: `More · ${brief}`, exact: true }).click();
  const botDialog = () => page.getByRole("dialog", { name: "Bot settings", exact: true });
  const get = async path => (await (await sessionFetch(env, base + path)).json());
  const idle = () => page.waitForFunction(() => document.querySelector("textarea.sp-input")?.disabled === false);
  await selectBot(page, "Forge"); await configureBot(page, "Forge");
  await botDialog().getByRole("tab", { name: "Model", exact: true }).click();
  await botDialog().getByLabel("Connection", { exact: true }).selectOption("test");
  // A list of what the connection offers, not a text box: a typed name the provider does not have used to be accepted.
  await botDialog().getByRole("combobox", { name: "Model", exact: true }).selectOption("code-model");
  await botDialog().getByRole("tab", { name: "Instructions", exact: true }).click();
  await botDialog().getByLabel("Personality and instructions", { exact: true }).fill("You are Forge, a practical engineering partner. Verify implementation outcomes.");
  await capture("bot-settings.png");
  await botDialog().getByRole("button", { name: "Save bot", exact: true }).click(); await botDialog().waitFor({ state: "hidden" });
  assert.equal((await get("/api/bots")).bots.find(bot => bot.id === "coder").model, "code-model");
  await selectBot(page, "Spark");
    await page.getByRole("textbox", { name: "Message", exact: true }).fill("Handoff fixture."); await page.getByRole("button", { name: "Send message", exact: true }).click();
    await page.getByRole("button", { name: "Transfer to Forge", exact: true }).click();
  await page.getByText("Forge completed the fixture.", { exact: true }).waitFor(); await idle();
    assert.equal(await activeBot(page, "Forge").isVisible(), true);
    assert.equal(await page.locator('.sp-bot-response[data-bot-id="spark"]').count(), 0); assert.equal(await page.locator('.sp-bot-response[data-bot-id="coder"]').count(), 1);
    await page.getByRole("button", { name: "View Spark history", exact: true }).waitFor();
  await capture("handoff.png");
  assert.equal(inference.at(-1).model, "code-model");
    const teamChat = (await get("/api/conversations")).conversations[0]; assert.equal(teamChat.bot_id, "coder"); assert.ok(teamChat.handoffBotIds.includes("spark"));
  await selectBot(page, "Scout"); assert.equal(await page.locator(`[data-conversation-id="${teamChat.id}"]`).count(), 0);
  await page.getByRole("button", { name: "Model", exact: true }).click();
  await page.getByRole("dialog", { name: "Choose model" }).getByLabel("Search models", { exact: true }).fill("review-model");
  await page.getByRole("option", { name: "review-model", exact: true }).click();
  await page.getByRole("button", { name: "Model", exact: true }).filter({ hasText: "review-model" }).waitFor();
  assert.equal((await get("/api/bots")).bots.find(bot => bot.id === "coder").model, "code-model");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Research fixture."); await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Scout researched the fixture.", { exact: true }).waitFor(); await idle();
  const scoutChat = (await get("/api/conversations")).conversations.find(chat => chat.bot_id === "researcher"); assert.ok(scoutChat);
  await selectBot(page, "Spark"); await page.locator(".sp-handoff").waitFor(); assert.equal(await page.locator(`[data-conversation-id="${scoutChat.id}"]`).count(), 0);
  await page.reload();
  await activeBot(page, "Spark").waitFor();
  await page.locator(`[data-conversation-id="${teamChat.id}"] > button[data-navigate]`).click();
  await page.locator(".sp-handoff").waitFor();

  await selectBot(page, "Forge"); await page.getByRole("button", { name: "Tasks", exact: true }).click(); await panel().getByRole("button", { name: "New task", exact: true }).click();
  await editor().getByLabel("Task name", { exact: true }).fill("Daily engineering brief");
  await editor().getByLabel("Instructions", { exact: true }).fill("Prepare a fixture engineering brief.");
  assert.equal(await editor().getByLabel("Model", { exact: true }).inputValue(), "code-model");
  // Telling a run what the last one reported is offered for a repeating task only, and is off until the user turns it on.
  const lastReport = () => editor().getByLabel("Tell each run what the last one reported", { exact: true });
  assert.equal(await lastReport().count(), 0, "A task that runs once has no earlier run to be told about.");
  // Keeping to one chat is offered for a repeating task as well, and is off until the user turns it on.
  const oneChat = () => editor().getByLabel("Continue in one chat", { exact: true });
  assert.equal(await oneChat().count(), 0, "A task that runs once has no chat of earlier runs to keep to.");
  await editor().getByLabel("Schedule", { exact: true }).selectOption("cron"); await editor().getByLabel("Time zone", { exact: true }).fill("Europe/Prague");
  assert.equal(await lastReport().isChecked(), false); assert.equal(await oneChat().isChecked(), false);
  await editor().getByLabel("Next scheduled times").waitFor(); await capture("cron-editor.png");
  const instructions = editor().getByLabel("Instructions", { exact: true });
  const reviewButton = editor().getByRole("button", { name: "Review with Forge", exact: true });
  const proposed = editor().getByLabel("Suggested instructions", { exact: true }), originalInstructions = await instructions.inputValue();
  const inspect = async () => { await reviewButton.click(); await proposed.waitFor(); };
  await inspect(); assert.equal(await instructions.inputValue(), originalInstructions); assert.equal((await get("/api/tasks")).tasks.length, 0);
  assert.equal(reviews.at(-1).model, "code-model"); assert.equal(JSON.parse(reviews.at(-1).messages[1].content).task.schedule.kind, "cron");
  await capture("task-review.png");
  await editor().getByRole("button", { name: "Keep original", exact: true }).click();
  assert.equal(await instructions.inputValue(), originalInstructions);
  await proposed.waitFor({ state: "hidden" });
  console.log("Task review: original kept; checking acceptance and invalidation.");
  await inspect(); await editor().getByLabel("Model", { exact: true }).fill("review-model"); await proposed.waitFor({ state: "hidden" });
  await inspect(); assert.equal(reviews.at(-1).model, "review-model"); await editor().getByRole("button", { name: "Use suggestion", exact: true }).click();
  assert.equal(await instructions.inputValue(), suggestion); assert.equal((await get("/api/tasks")).tasks.length, 0); await proposed.waitFor({ state: "hidden" });
  reviewMode = "clear";
  await reviewButton.click();
  await editor().getByText("The bot finds this task clear", { exact: true }).waitFor();
  assert.equal(await instructions.inputValue(), suggestion);
  assert.equal(await editor().getByRole("button", { name: "Use suggestion", exact: true }).count(), 0);
  await editor().getByRole("button", { name: "Dismiss review", exact: true }).click();
  reviewMode = "questions";
  await reviewButton.click();
  await editor().getByText("Which fixture notes should be used?", { exact: true }).waitFor();
  assert.equal(await proposed.count(), 0);
  await editor().getByRole("button", { name: "Dismiss review", exact: true }).click();
  reviewMode = "invalid";
  await reviewButton.click();
  await editor().getByRole("alert").filter({ hasText: "did not return a usable review" }).waitFor();
  assert.equal(await instructions.inputValue(), suggestion);
  reviewMode = "hold"; await reviewButton.click();
  console.log("Task review: clear/questions/error states passed; checking cancellation.");
  for (let i = 0; i < 100 && !heldReview; i++) await page.waitForTimeout(20); assert.ok(heldReview);
  await instructions.fill("Newer instructions must survive a late response."); heldReview(); heldReview = null;
  await page.waitForTimeout(300); assert.equal(await instructions.inputValue(), "Newer instructions must survive a late response."); assert.equal(await proposed.count(), 0);
  await reviewButton.click(); for (let i = 0; i < 100 && !heldReview; i++) await page.waitForTimeout(20); assert.ok(heldReview);
  await editor().getByRole("button", { name: "Cancel review", exact: true }).click();
  heldReview();
  heldReview = null;
  await page.waitForTimeout(200);
  assert.equal(await proposed.count(), 0);
  reviewMode = "suggestion"; await instructions.fill(originalInstructions); await editor().getByLabel("Model", { exact: true }).fill("code-model");
  await inspect(); await editor().getByRole("button", { name: "Keep original", exact: true }).click();
  await editor().getByRole("button", { name: "Create task", exact: true }).click();
  await panel().getByRole("heading", { name: "Daily engineering brief", exact: true }).waitFor();
  const task = (await get("/api/tasks")).tasks[0]; assert.equal(task.bot_id, "coder"); assert.equal(task.model, "code-model"); assert.equal(task.cron, "0 9 * * 1-5");
  assert.equal(task.last_report, 0); assert.deepEqual([task.same_chat, task.chat_id], [0, ""]);
  await expandBrief();
  await panel().getByRole("button", { name: "Pause schedule", exact: true }).click(); await panel().getByRole("button", { name: "Resume schedule", exact: true }).waitFor();
  await panel().getByRole("button", { name: "Back to chat", exact: true }).click();
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await expandBrief();
  await panel().getByRole("button", { name: "Edit task", exact: true }).click();
  await editor().getByRole("heading", { name: "Edit Daily engineering brief", exact: true }).waitFor();
  const savedBeforeReview = (await get("/api/tasks")).tasks[0];
  await inspect();
  await editor().getByRole("button", { name: "Use suggestion", exact: true }).click();
  assert.deepEqual((await get("/api/tasks")).tasks[0], savedBeforeReview, "Accepting only edits the draft of an existing task.");
  await editor().getByLabel("Cron expression", { exact: true }).fill("0 15 * * 1");
  await editor().getByLabel("Instructions", { exact: true }).fill("Prepare a weekly fixture engineering brief.");
  assert.equal(await lastReport().isChecked(), false); await lastReport().check();
  await editor().getByRole("note").filter({ hasText: "this run counts as having read them too" }).waitFor();
  await oneChat().check(); await editor().getByRole("note").filter({ hasText: "A run then has the whole chat before it." }).waitFor();
  // A condition on new mail: the search field and its note, saved with the task. Nothing asks Gmail in this check: the
  // schedule is paused and the run below is started by hand.
  await editor().getByLabel("Run condition", { exact: true }).selectOption("mail");
  await editor().getByLabel("Gmail search", { exact: true }).fill("from:billing@example.com");
  await editor().getByText("It reads their identifiers only, never a subject, a sender or a word of a message.").waitFor();
  await editor().getByRole("button", { name: "Save changes", exact: true }).click();
  await editor().getByRole("heading", { name: "Edit Daily engineering brief", exact: true }).waitFor({ state: "hidden" });
  const changed = (await get("/api/tasks")).tasks[0]; assert.equal(changed.cron, "0 15 * * 1"); assert.equal(changed.enabled, 0); assert.equal(changed.workspace, temp.path);
  assert.equal(changed.last_report, 1); await panel().getByText("Receives its last report").waitFor();
  assert.deepEqual([changed.same_chat, changed.chat_id], [1, ""]); await panel().getByText("Continues in one chat").waitFor();
  assert.deepEqual([changed.trigger_kind, changed.trigger_mail, changed.trigger_state], ["mail", "from:billing@example.com", ""]);
  await panel().getByText("Runs only when new mail matches from:billing@example.com").waitFor();
  await panel().getByRole("button", { name: "Run now", exact: true }).click();
  await panel().getByText("Recent runs (1)", { exact: true }).waitFor({ timeout: 30000 });
  let finished;
  for (let i = 0; i < 100; i++) { finished = (await get("/api/tasks")).tasks[0]; if (finished.history[0]?.status === "completed") break; await page.waitForTimeout(100); }
  assert.equal(finished.history[0].status, "completed"); assert.equal(finished.enabled, 0); assert.equal(finished.next_run, changed.next_run);
  assert.equal(finished.chat_id, finished.history[0].conversation_id, "The chat its first run opened is the task's chat from now on.");
  await panel().getByRole("button", { name: "Back to chat", exact: true }).click();
  await page.getByRole("button", { name: "Tasks", exact: true }).click(); await panel().getByRole("heading", { name: "Daily engineering brief", exact: true }).waitFor();
  await panel().getByRole("button", { name: "Back to chat", exact: true }).click();
  await capture("bot-workspace.png");
  await selectBot(page, "Scout"); await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await panel().getByRole("heading", { name: "Scout · 0", exact: true }).waitFor();
  await panel().getByRole("heading", { name: "No scheduled tasks for Scout", exact: true }).waitFor();
  assert.equal(await panel().getByRole("heading", { name: "Daily engineering brief", exact: true }).count(), 0);
  await panel().getByRole("button", { name: "Back to chat", exact: true }).click();
  await page.getByRole("button", { name: "Agents", exact: true }).click();
  await page.getByRole("region", { name: "Agents", exact: true }).getByRole("button", { name: "+ New agent", exact: true }).click();
  const create = page.getByRole("dialog", { name: "New bot", exact: true });
  await create.getByLabel("Name", { exact: true }).fill("Planner"); await create.getByLabel("Specialty", { exact: true }).fill("Planning projects"); await create.getByRole("tab", { name: "Instructions", exact: true }).click(); await create.getByLabel("Personality and instructions", { exact: true }).fill("Plan practical milestones and review assumptions.");
  await create.getByRole("button", { name: "Save bot", exact: true }).click(); await activeBot(page, "Planner").waitFor();
  await page.reload(); await activeBot(page, "Planner").waitFor();
  const appearance = await sessionFetch(env, base + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) }); assert.equal(appearance.status, 200);
  await page.reload();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await selectBot(page, "Forge");
  await page.locator(`[data-conversation-id="${finished.history[0].conversation_id}"] > button[data-navigate]`).click();
  await page.getByText("Forge completed the fixture.", { exact: true }).waitFor(); await capture("bot-workspace-dark.png");
  await configureBot(page, "Forge"); await botDialog().waitFor(); await capture("bot-settings-dark.png");
  await botDialog().getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await expandBrief();
  await panel().getByRole("button", { name: "Edit task", exact: true }).click();
  await inspect(); await capture("task-review-dark.png"); await editor().getByRole("button", { name: "Cancel", exact: true }).click();
  assert.deepEqual(errors, []);
  console.log("PASS: per-bot models and chat lists, durable avatars/handoff, cron preview/create/edit/pause/run, task ownership and custom bot creation. Isolated mocks only.");
  console.log("PASS: optional task review, explicit accept/reject, no writes before saving, selected model, clear/questions/error states, stale response rejection and cancellation.");
} catch (error) {
  console.error(log.slice(-5000));
  if (app) { const page = await app.firstWindow(); console.error((await page.locator("body").innerText()).slice(-7000)); console.error(errors); }
  throw error;
}
finally {
  if (app) await app.close();
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); temp.cleanup();
}
