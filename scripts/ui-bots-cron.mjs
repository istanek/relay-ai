import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { fakeProvider, reply, tempWorkspace } from "../tests/helpers.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, server, log = "";
const errors = [], inference = [];
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: ["test-model", "code-model", "review-model"].map(id => ({ id })) }));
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
  Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Test provider", LLM_TEST_TYPE: "openai", LLM_MODEL: "test-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024" });
  server = spawn(process.execPath, [join(root, process.env.SPARK_BUILD_DIR || ".next", "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await fetch(base)).ok) { ready = true; break; } } catch { /* Startup. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "Isolated UI server must start."); delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  const page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message));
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
  const botTab = name => page.getByRole("navigation", { name: "Bots", exact: true }).getByRole("button", { name, exact: true });
  const panel = () => page.getByRole("region", { name: "Autonomous tasks", exact: true });
  const botDialog = () => page.getByRole("dialog", { name: "Bot settings", exact: true });
  const get = async path => (await (await fetch(base + path)).json());
  const idle = () => page.waitForFunction(() => document.querySelector("textarea.sp-input")?.disabled === false);
  await botTab("Forge").click(); await page.getByRole("button", { name: "Configure Forge", exact: true }).click();
  await botDialog().getByLabel("Connection", { exact: true }).selectOption("test");
  await botDialog().getByLabel("Model", { exact: true }).fill("code-model");
  await botDialog().getByLabel("Personality and instructions", { exact: true }).fill("You are Forge, a practical engineering partner. Verify implementation outcomes.");
  await capture("bot-settings.png");
  await botDialog().getByRole("button", { name: "Save bot", exact: true }).click(); await botDialog().waitFor({ state: "hidden" });
  assert.equal((await get("/api/bots")).bots.find(bot => bot.id === "coder").model, "code-model");
  await botTab("Spark").click();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Handoff fixture to Forge."); await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Forge completed the fixture.", { exact: true }).waitFor(); await idle();
  assert.equal(await page.locator('.sp-bot-response[data-bot-id="spark"]').count(), 1); assert.equal(await page.locator('.sp-bot-response[data-bot-id="coder"]').count(), 1);
  await page.locator(".sp-handoff").filter({ hasText: "Spark → Forge" }).waitFor();
  await capture("handoff.png");
  assert.equal(inference.at(-1).model, "code-model");
  const teamChat = (await get("/api/conversations")).conversations[0]; assert.equal(teamChat.bot_id, "spark");
  await botTab("Scout").click(); assert.equal(await page.locator(`[data-conversation-id="${teamChat.id}"]`).count(), 0);
  await page.getByRole("button", { name: "Model", exact: true }).click();
  await page.getByRole("dialog", { name: "Choose model" }).getByLabel("Search models", { exact: true }).fill("review-model");
  await page.getByRole("option", { name: "review-model", exact: true }).click();
  await page.getByRole("button", { name: "Model", exact: true }).filter({ hasText: "review-model" }).waitFor();
  assert.equal((await get("/api/bots")).bots.find(bot => bot.id === "coder").model, "code-model");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Research fixture."); await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Scout researched the fixture.", { exact: true }).waitFor(); await idle();
  const scoutChat = (await get("/api/conversations")).conversations.find(chat => chat.bot_id === "researcher"); assert.ok(scoutChat);
  await botTab("Spark").click(); await page.locator(".sp-handoff").waitFor(); assert.equal(await page.locator(`[data-conversation-id="${scoutChat.id}"]`).count(), 0);
  await page.reload(); await botTab("Spark").waitFor(); await page.locator(`[data-conversation-id="${teamChat.id}"] > button`).click(); await page.locator(".sp-handoff").waitFor();

  await botTab("Forge").click(); await page.getByRole("button", { name: "+ Task", exact: true }).click(); await panel().getByRole("button", { name: "New task", exact: true }).click();
  await panel().getByLabel("Task name", { exact: true }).fill("Daily engineering brief"); await panel().getByLabel("Instructions", { exact: true }).fill("Prepare a fixture engineering brief.");
  assert.equal(await panel().getByLabel("Model", { exact: true }).inputValue(), "code-model");
  await panel().getByLabel("Schedule", { exact: true }).selectOption("cron"); await panel().getByLabel("Time zone", { exact: true }).fill("Europe/Prague");
  await panel().getByLabel("Next scheduled times").waitFor(); await capture("cron-editor.png");
  await panel().getByRole("button", { name: "Create task", exact: true }).click(); await panel().getByRole("heading", { name: "Daily engineering brief", exact: true }).waitFor();
  const task = (await get("/api/tasks")).tasks[0]; assert.equal(task.bot_id, "coder"); assert.equal(task.model, "code-model"); assert.equal(task.cron, "0 9 * * 1-5");
  await panel().getByRole("button", { name: "Pause schedule", exact: true }).click(); await panel().getByRole("button", { name: "Resume schedule", exact: true }).waitFor();
  await panel().getByRole("button", { name: "Back to chat", exact: true }).click();
  await page.getByLabel("Bot schedules").getByRole("button", { name: /Daily engineering brief/ }).click();
  await panel().getByRole("heading", { name: "Edit Daily engineering brief", exact: true }).waitFor();
  await panel().getByLabel("Cron expression", { exact: true }).fill("0 15 * * 1"); await panel().getByLabel("Instructions", { exact: true }).fill("Prepare a weekly fixture engineering brief.");
  await panel().getByRole("button", { name: "Save changes", exact: true }).click(); await panel().getByRole("heading", { name: "Edit Daily engineering brief", exact: true }).waitFor({ state: "hidden" });
  const changed = (await get("/api/tasks")).tasks[0]; assert.equal(changed.cron, "0 15 * * 1"); assert.equal(changed.enabled, 0); assert.equal(changed.workspace, temp.path);
  await panel().getByRole("button", { name: "Run now", exact: true }).click();
  await panel().getByText("Recent runs (1)", { exact: true }).waitFor({ timeout: 30000 });
  let finished;
  for (let i = 0; i < 100; i++) { finished = (await get("/api/tasks")).tasks[0]; if (finished.history[0]?.status === "completed") break; await page.waitForTimeout(100); }
  assert.equal(finished.history[0].status, "completed"); assert.equal(finished.enabled, 0); assert.equal(finished.next_run, changed.next_run);
  await panel().getByRole("button", { name: "Back to chat", exact: true }).click(); await page.getByLabel("Bot schedules").getByRole("button", { name: /Daily engineering brief/ }).waitFor();
  await capture("bot-workspace.png");
  await botTab("Scout").click(); assert.equal(await page.getByLabel("Bot schedules").getByRole("button", { name: /Daily engineering brief/ }).count(), 0);
  await page.getByRole("navigation", { name: "Bots" }).getByRole("button", { name: "+ Bot", exact: true }).click();
  const create = page.getByRole("dialog", { name: "New bot", exact: true });
  await create.getByLabel("Name", { exact: true }).fill("Planner"); await create.getByLabel("Specialty", { exact: true }).fill("Planning projects"); await create.getByLabel("Personality and instructions", { exact: true }).fill("Plan practical milestones and review assumptions.");
  await create.getByRole("button", { name: "Save bot", exact: true }).click(); await botTab("Planner").waitFor(); assert.equal(await botTab("Planner").getAttribute("aria-pressed"), "true");
  await page.reload(); await page.waitForFunction(() => [...document.querySelectorAll('.sp-bot-tabs button[aria-pressed="true"]')].some(button => button.textContent.includes("Planner")));
  const appearance = await fetch(base + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) }); assert.equal(appearance.status, 200);
  await page.reload(); assert.equal(await page.locator("html").getAttribute("data-theme"), "dark"); await botTab("Forge").click(); await page.locator(`[data-conversation-id="${finished.history[0].conversation_id}"] > button`).click();
  await page.getByText("Forge completed the fixture.", { exact: true }).waitFor(); await capture("bot-workspace-dark.png");
  await page.getByRole("button", { name: "Configure Forge", exact: true }).click(); await botDialog().waitFor(); await capture("bot-settings-dark.png");
  assert.deepEqual(errors, []);
  console.log("PASS: per-bot models and chat lists, durable avatars/handoff, cron preview/create/edit/pause/run, task ownership and custom bot creation. Isolated mocks only.");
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
