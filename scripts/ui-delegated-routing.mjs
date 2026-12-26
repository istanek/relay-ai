import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";
import { activeBot, openBotMenu, selectBot } from "./bot-menu-driver.mjs";
import sharp from "sharp";

// Browser behavior only: isolated server/profile and mocked account-free chat
// responses. Durable conversation/routing policy is covered by route tests.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, server, log = "", childVisible = false, childReads = 0, recommend = true, rejectCreate = false, rejectChat = false, approval = null;
const errors = [], sent = [], created = [], suggestions = [], approvalDecisions = [];
const detailReads = new Map();
const bots = [
  { id: "spark", name: "Picaso", avatar: "🎨", color: "#a78bfa", description: "Generate images and illustrations." },
  { id: "reviewer", name: "Einstein", avatar: "🔬", color: "#4ade80", description: "Analyze images and scientific evidence." },
  { id: "coder", name: "Elon", avatar: "𝕏", color: "#38bdf8", description: "Research posts on X." },
].map(bot => ({ ...bot, instructions: bot.description, handoffs: true, endpoint: "test", model: `${bot.id}-model`, teammates: ["spark", "reviewer", "coder"].filter(id => id !== bot.id) }));
const row = (id, bot_id, title) => ({ id, bot_id, title, model: `${bot_id}-model`, endpoint: "test", created: 1, updated: 2 });
const parent = row("parent-chat", "spark", "Picture research"), child = { ...row("worker-chat", "reviewer", "Worker: inspect picture"), delegation: { parentConversationId: parent.id, parentRunId: "parent-run", parentTitle: parent.title } };
const run = (id, conversation_id, botId, status = "running") => ({ id, conversation_id, workspace: temp.path, endpoint: "test", model: `${botId}-model`, status, started: Date.now(), ended: status === "running" ? null : Date.now(), error: "", stats: "", receipt: "", bot_snapshot: JSON.stringify(bots.find(bot => bot.id === botId)) });
const parentRun = run("parent-run", parent.id, "spark"), childRun = run("worker-run", child.id, "reviewer");
const png = `data:image/png;base64,${(await sharp({ create: { width: 160, height: 96, channels: 3, background: { r: 54, g: 122, b: 206 } } }).png().toBuffer()).toString("base64")}`;
const attachment = { id: "image-1", name: "fixture.png", mime: "image/png", kind: "image", text: "", data: png, note: "" };
const messages = (r, prompt, answer) => [{ id: `${r.id}-user`, role: "user", content: prompt, runId: r.id }, { id: `${r.id}-assistant`, role: "assistant", content: answer, state: r.status === "running" ? "active" : "done", runId: r.id, bot: JSON.parse(r.bot_snapshot) }];
const snapshots = new Map([
  [parent.id, { conversation: parent, runs: [parentRun], messages: messages(parentRun, "Ask Einstein to inspect this picture.", "Einstein is inspecting the picture."), plan: [], contract: null }],
  [child.id, { conversation: child, runs: [childRun], messages: messages(childRun, "Inspect the supplied picture.", "I am checking the picture."), plan: [], contract: null }],
]);
snapshots.get(child.id).messages[1].toolCalls = ["a", "b", "c", "d"].map((id, i) => ({ id, name: i === 0 ? "view_image" : "read_file", detail: "", state: i === 0 ? "active" : "queued" }));
const provider = await fakeProvider((_body, response, _count, request) => {
  assert.equal(request.method, "GET", "Browser fixture must not trigger model inference");
  response.end(JSON.stringify({ data: bots.map(bot => ({ id: bot.model })) }));
}, { metadata: true });

try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", SPARK_TEAM_VIEW_ON_TASK: "open", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "spark-model", LLAMA_MODEL_DIRS: join(temp.path, "no-models") });
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next-preview"), "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "Isolated UI server must start."); delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  const page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/bots", route => route.fulfill({ json: { bots } }));
  await page.route("**/api/bots/suggest", route => {
    const body = route.request().postDataJSON(); suggestions.push(body);
    return route.fulfill({ json: { automatic: true, checkedBotId: body.botId, suggestion: recommend && body.botId === "coder" ? { bot: bots[0], reason: "Picaso specializes in creating images." } : null } });
  });
  await page.route("**/api/upload", route => route.fulfill({ json: { attachments: [attachment], failures: [] } }));
  await page.route("**/api/conversations", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { conversations: [...snapshots.values()].filter(item => item.conversation.id !== child.id || childVisible).map(item => ({ ...item.conversation, running: item.runs.some(r => r.status === "running"), lastRunStatus: item.runs[0]?.status, lastRunEnded: item.runs[0]?.ended })) } });
    const body = route.request().postDataJSON(); created.push(body);
    if (rejectCreate) return route.fulfill({ status: 400, json: { error: "The specialist no longer has access to the source account." } });
    const conversation = row(`new-chat-${created.length}`, body.bot_id, "New chat");
    snapshots.set(conversation.id, { conversation, messages: [], runs: [], plan: [], contract: null });
    return route.fulfill({ json: { conversation } });
  });
  await page.route("**/api/conversations/*", route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    detailReads.set(id, (detailReads.get(id) || 0) + 1);
    if (id === child.id) childReads++;
    return route.fulfill({ json: snapshots.get(id) });
  });
  await page.route("**/api/runs/*/workers", route => route.fulfill({ json: { workers: new URL(route.request().url()).pathname.includes(parentRun.id) ? [{ ...childRun, title: "Inspect picture", answer: childRun.status === "running" ? "" : "Fixture analysis." }] : [] } }));
  await page.route("**/api/tool-approvals*", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { approvals: approval ? [approval] : [] } });
    approvalDecisions.push(route.request().postDataJSON()); approval = null;
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/chat", route => {
    const body = route.request().postDataJSON(); sent.push(body);
    if (rejectChat) return route.fulfill({ status: 400, json: { error: "Source account access was revoked before the task started." } });
    const snapshot = snapshots.get(body.conversationId), r = run(`sent-run-${sent.length}`, body.conversationId, snapshot.conversation.bot_id, "completed");
    const answer = `${JSON.parse(r.bot_snapshot).name} handled request ${sent.length}.`;
    snapshot.runs.unshift(r); snapshot.messages.push(...messages(r, body.message.content, answer));
    const events = [{ type: "run", run: r }, { type: "speaker", messageId: `${r.id}-assistant`, bot: JSON.parse(r.bot_snapshot) }, { type: "delta", text: answer }, { type: "done" }];
    return route.fulfill({ contentType: "text/event-stream", body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("") });
  });
  await page.reload(); await page.emulateMedia({ reducedMotion: "reduce" });
  // A history row holds two buttons since the redesign: the one that opens the chat (data-navigate) and, for a chat
  // that is not a delegation, "Actions for <title>" (app/ChatHistory.tsx). The row's opening button is the one meant.
  const rail = id => page.locator(`[data-conversation-id="${id}"] > button[data-navigate]`);
  const dialog = () => page.getByRole("dialog", { name: "Confirm task transfer", exact: true });
  const output = join(root, "tests/.tmp/ui-delegated-routing"); mkdirSync(output, { recursive: true });
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
    await page.waitForTimeout(150);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(png, "base64"));
  };

  await rail(parent.id).click(); await page.getByText("Einstein is inspecting the picture.", { exact: true }).waitFor();
  childVisible = true;
  const team = await openBotMenu(page);
  await team.getByRole("button", { name: "Einstein", exact: true }).getByLabel("Bot is working").waitFor();
  assert.equal(await team.getByRole("button", { name: "Picaso", exact: true }).getAttribute("aria-pressed"), "true", "New worker must not steal focus");
  await selectBot(page, "Einstein"); await rail(child.id).click();
  await page.getByRole("region", { name: "Delegated session", exact: true }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Stop agent", exact: true }).count(), 0);
  assert.equal(await rail(parent.id).count(), 0, "Worker belongs only to its own bot's sidebar");
  // The worker's transcript arrives with a later snapshot than the click that opened it: opening the bot and opening
  // the chat are two navigations, the stale-snapshot guard in app/page.tsx drops the first, and the steps land on the
  // next refresh. count() takes an instant reading and auto-waits for nothing, so wait for them before counting.
  // Since 2026-12-24 the steps of a working turn are inside one line that says what goes on.
  const workLine = page.locator('details[aria-label="Steps of this work"]').last(); await workLine.locator(':scope > summary').waitFor();
  assert.equal(await page.locator('.sp-live-steps').count(), 0, "a closed line of work holds no rows");
  await workLine.locator(':scope > summary').click();
  await page.locator('.sp-live-steps li[data-state="active"]').first().waitFor();
  assert.equal(await page.locator('.sp-live-steps li[data-state="active"]').count(), 1);
  assert.equal(await page.locator('.sp-live-steps li[data-state="queued"]').count(), 3);
  const work = snapshots.get(child.id).messages[1];
  const plan = snapshots.get(child.id).plan;
  plan.push({ step: "Inspect attachment", status: "completed" }, { step: "Check evidence", status: "in_progress" },
    { step: "Summarize", status: "pending" });
  work.content = "The picture has a bright central subject.";
  work.toolCalls[0].state = "done"; work.toolCalls[0].attachments = [attachment]; work.toolCalls[1].state = "active";
  await page.getByText(work.content, { exact: true }).waitFor(); assert.ok(childReads >= 2, "Open worker polls durable progress");
  const card = page.locator(".sp-agent-plan"), toggle = card.getByRole("button");
  await card.locator('[aria-current="step"]').filter({ hasText: "Check evidence" }).waitFor();
  assert.equal(await card.locator("progress").evaluate(el => el.position), 1 / 3);
  await toggle.press("Enter");
  await card.locator("ol").waitFor({ state: "hidden" });
  plan[1].status = "completed"; plan[2].status = "in_progress";
  await toggle.filter({ hasText: "2/3 complete" }).waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false", "a worker update preserves the collapsed plan");
  await toggle.press("Space");
  await card.locator('[aria-current="step"]').filter({ hasText: "Summarize" }).waitFor();
  await page.locator(".sp-live-steps .sp-stage-images summary").click();
  assert.equal(await page.locator(".sp-live-steps img[alt='fixture.png']").getAttribute("src"), png);
  await page.waitForFunction(() => document.querySelector('.sp-live-steps img[alt="fixture.png"]')?.naturalWidth === 160);
  await capture("worker-live-light.png");
  await page.getByRole("button", { name: "Back to parent chat" }).click();
  approval = { id: "handoff-no", conversationId: parent.id, runId: parentRun.id, tool: "handoff_to_bot", workspace: temp.path, args: { bot_id: "reviewer", reason: "The picture needs an independent scientific review." }, created: Date.now(), handoff: { from: bots[0], to: bots[1], reason: "The picture needs an independent scientific review." } };
  const approvalCard = page.getByRole("region", { name: "Approval required", exact: true });
  await approvalCard.getByRole("button", { name: "Keep Picaso", exact: true }).waitFor();
  assert.equal(await approvalCard.getByRole("button", { name: "Reject and stop", exact: true }).count(), 0);
  await capture("handoff-consent.png");
  await approvalCard.getByRole("button", { name: "Keep Picaso", exact: true }).click();
  assert.equal(approvalDecisions.at(-1).approved, false);
  await approvalCard.waitFor({ state: "hidden" });
  approval = { id: "handoff-yes", conversationId: parent.id, runId: parentRun.id, tool: "handoff_to_bot", workspace: temp.path, args: { bot_id: "reviewer", reason: "Review this evidence." }, created: Date.now(), handoff: { from: bots[0], to: bots[1], reason: "Review this evidence." } };
  await approvalCard.getByRole("button", { name: "Transfer to Einstein", exact: true }).click();
  assert.equal(approvalDecisions.at(-1).approved, true);
  await approvalCard.waitFor({ state: "hidden" });
  await page.locator(".sp-receipt > summary").click(); await page.locator(".sp-workers summary").click();
  await page.getByRole("button", { name: "Open worker chat", exact: true }).click();
  childRun.status = "needs_review"; childRun.ended = Date.now(); work.state = "done";
  work.toolCalls.forEach(call => { if (call.state !== "done") call.state = "stopped"; });
  await page.locator(".sp-run-outcome").filter({ hasText: "Review needed" }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.sp-delegated-session')?.textContent.includes("Live work"));
  assert.equal(await page.getByRole("button", { name: "Continue task", exact: true }).count(), 0);
  const readsAfterFinish = childReads; await page.waitForTimeout(1800); assert.equal(childReads, readsAfterFinish, "Completed child polling stops");
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; }); await capture("worker-finished-dark.png");

  await selectBot(page, "Elon");
  const prompt = "Generate a watercolor picture of a small telescope.";
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(prompt);
  await page.locator('input[type="file"]').setInputFiles({ name: "fixture.png", mimeType: "image/png", buffer: Buffer.from(png.split(",")[1], "base64") });
  await page.locator(".sp-staged").getByText("fixture.png", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).click(); await dialog().waitFor();
  assert.equal(sent.length, 0); assert.equal(created.length, 0, "Suggestion must not create a chat or start work");
  assert.equal(suggestions.at(-1).hasImages, true);
  await capture("routing-dark.png");
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(760, 920); });
  await capture("routing-narrow.png");
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1360, 1000); });
  await page.keyboard.press("Escape"); await dialog().waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), prompt);
  await page.getByRole("button", { name: "Send message", exact: true }).click(); await dialog().waitFor();
  await dialog().getByRole("button", { name: "Stay with Elon", exact: true }).click();
  await page.getByText("Elon handled request 1.", { exact: true }).waitFor();
  assert.equal(created.at(-1).bot_id, "coder"); assert.equal(sent.at(-1).keepCurrentBot, true); assert.equal(sent.at(-1).message.attachments[0].data, png);
  const originalChatId = sent.at(-1).conversationId;
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(prompt);
  await page.locator('input[type="file"]').setInputFiles({ name: "fixture.png", mimeType: "image/png", buffer: Buffer.from(png.split(",")[1], "base64") });
  await page.locator(".sp-staged").getByText("fixture.png", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).click(); await dialog().waitFor();
  await dialog().getByRole("button", { name: "Transfer to Picaso", exact: true }).click();
  await page.getByText("Picaso handled request 2.", { exact: true }).waitFor();
  assert.equal(created.at(-1).bot_id, "spark"); assert.equal(created.at(-1).routingSourceConversationId, originalChatId);
  assert.equal(sent.at(-1).message.content, prompt); assert.equal(sent.at(-1).message.attachments[0].data, png); assert.equal(sent.at(-1).keepCurrentBot, true);
  assert.equal(snapshots.get(originalChatId).messages.length, 2, "Routing must preserve original history");
  assert.equal(await page.getByText("Elon handled request 1.", { exact: true }).count(), 0, "Target view must not copy previous history");
  await selectBot(page, "Elon"); await page.getByText("Elon handled request 1.", { exact: true }).waitFor();

  rejectCreate = true;
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(prompt);
  await page.getByRole("button", { name: "Send message", exact: true }).click(); await dialog().waitFor();
  await dialog().getByRole("button", { name: "Transfer to Picaso", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "no longer has access" }).waitFor();
  assert.equal(sent.length, 2); assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), prompt);
  assert.equal(await activeBot(page, "Elon").isVisible(), true);
  rejectCreate = false; recommend = false;
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Elon handled request 3.", { exact: true }).waitFor(); assert.equal(sent.at(-1).keepCurrentBot, undefined);

  // A grant may change after the confirmation-created chat but before its run.
  recommend = true; rejectChat = true;
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(prompt);
  await page.locator('input[type="file"]').setInputFiles({ name: "fixture.png", mimeType: "image/png", buffer: Buffer.from(png.split(",")[1], "base64") });
  await page.locator(".sp-staged").getByText("fixture.png", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).click(); await dialog().waitFor();
  await dialog().getByRole("button", { name: "Transfer to Picaso", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "revoked before the task started" }).waitFor();
  const rejectedId = sent.at(-1).conversationId;
  for (let i = 0; i < 30 && !detailReads.get(rejectedId); i++) await page.waitForTimeout(100);
  assert.ok(detailReads.get(rejectedId), "Failure recovery must also withstand the final empty snapshot");
  await page.waitForTimeout(250);
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), prompt);
  assert.equal(await page.locator(".sp-staged").getByText("fixture.png", { exact: true }).count(), 1);
  assert.equal(await page.getByRole("alert").filter({ hasText: "revoked before the task started" }).count(), 1);
  assert.equal(snapshots.get(rejectedId).messages.length, 0);
  assert.equal(await activeBot(page, "Picaso").isVisible(), true);
  assert.deepEqual(errors, []);
  console.log("PASS: worker bot visibility, parent navigation, live polling/stop, read-only controls, sequential queued calls, image evidence, handoff approval/decline, specialist cancel/decline/accept, attachment preservation, source grant failures before/after chat creation, no-match routing. Mocked UI only; no model inference.");
} catch (error) {
  console.error(log.slice(-3000)); if (app) { const page = await app.firstWindow(); console.error((await page.locator("body").innerText()).slice(-6000)); console.error(errors); } throw error;
} finally {
  if (app) await app.close(); if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); temp.cleanup();
}
