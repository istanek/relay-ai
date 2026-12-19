import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

// Native desktop UI with isolated profile/database and local mocks only. Routing judgments and chat
// responses are fixtures: this tests consent, models, attachments and navigation, not Jev accuracy.
// Capture only this application's webContents; never the user's desktop.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const output = join(root, "tests/.tmp/ui-routing-confirmation"); mkdirSync(output, { recursive: true });
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const bots = [
  { id: "spark", name: "Spark", model: "spark-review-model", endpoint: "main", description: "Coordinate work and review code." },
  { id: "reviewer", name: "Einstein", model: "einstein-research-model", endpoint: "research", description: "Research technical questions using sources." },
  { id: "fixture-mia", name: "Mia", model: "mia-local-model", endpoint: "local", description: "Write and test code." },
].map(bot => ({ ...bot, avatar: "✦", color: "#a78bfa", instructions: bot.description, handoffs: true,
  teammates: ["spark", "reviewer", "fixture-mia"].filter(id => id !== bot.id) }));
const [spark, einstein, mia] = bots;
const pair = { orchestratorBotId: spark.id, workerBotId: mia.id };
const labels = { main: "Review fixture", research: "Research fixture", local: "Local fixture" };
const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const attachment = { id: "fixture-image", name: "fixture.png", mime: "image/png", kind: "image", text: "", data: image, note: "" };
const snapshots = new Map(), sent = [], created = [], suggestions = [], errors = [], providerErrors = [];
const proof = { mockedJudgments: true, realInference: false };
let app, server, page, log = "", proposal = "specialist", heldSuggestion, createDelay = 0;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const provider = await fakeProvider((_body, response, _count, request) => {
  if (request.method !== "GET") { providerErrors.push("Unexpected inference request"); response.writeHead(500); response.end("No inference allowed"); return; }
  response.end(JSON.stringify({ data: bots.map(bot => ({ id: bot.model })) }));
}, { metadata: true });
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", SPARK_CHAT_DB: join(temp.path, "test.db"),
  SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
  LLAMA_MODEL_DIRS: join(temp.path, "no-models"), OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
  SPARK_DEFAULT_TEAM: "presets", SPARK_MCP_HIDDEN: "*", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url,
  LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture", LLM_MODEL: spark.model });

async function until(check, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  for (;;) { const value = await check(); if (value) return value; if (Date.now() >= deadline) throw new Error(`Timed out: ${label}`); await wait(50); }
}
const dialog = () => page.getByRole("dialog", { name: /^(?:Confirm task transfer|Choose who writes the code)$/ });
const textbox = () => page.getByRole("textbox", { name: "Message", exact: true });
const sendButton = () => page.getByRole("button", { name: "Send message", exact: true });
const activeBot = bot => page.getByRole("button", { name: `Choose bot: ${bot.name}`, exact: true });
async function selectBot(bot) {
  const trigger = page.getByRole("button", { name: /^Choose bot:/ });
  if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
  await page.getByRole("navigation", { name: "Bots", exact: true }).getByRole("button", { name: bot.name, exact: true }).click();
  await activeBot(bot).waitFor();
}
async function capture(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
async function fresh(bot = spark) {
  if (await dialog().isVisible()) await page.keyboard.press("Escape");
  await selectBot(bot);
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await until(() => textbox().isEditable(), "fresh editable draft");
  // New chat may restore the bot's saved unsent draft; each fixture starts with an explicitly empty composer.
  await textbox().fill("");
  await until(async () => (await textbox().inputValue()) === "", "fresh draft is empty");
}
async function propose(prompt, withImage = false) {
  await textbox().fill(prompt);
  if (withImage) {
    await page.locator('input[type="file"]').setInputFiles({ name: attachment.name, mimeType: attachment.mime, buffer: Buffer.from(image.split(",")[1], "base64") });
    await page.locator(".sp-staged").getByText(attachment.name, { exact: true }).waitFor();
  }
  const baseline = { sent: sent.length, created: created.length };
  await sendButton().click(); await dialog().waitFor();
  assert.equal(sent.length, baseline.sent, "A proposed transfer cannot send a model request before consent.");
  assert.equal(created.length, baseline.created, "A proposed transfer cannot create a conversation before consent.");
  return { ...baseline, ticket: suggestions.at(-1).ticket, prompt };
}
async function finished(count) {
  await until(() => sent.length === count, "one request submitted");
  await page.getByText(`Fixture answer ${count}.`, { exact: true }).waitFor();
  await until(() => sendButton().isVisible(), "run completed");
  await dialog().waitFor({ state: "hidden" });
  return sent.at(-1);
}
function assertSubmission(request, expectedBot, ticket, prompt, withImage = false) {
  assert.equal(request.model, expectedBot.model); assert.equal(request.endpoint, expectedBot.endpoint);
  assert.equal(request.message.content, prompt); assert.equal(request.jevUsageBatch, ticket);
  assert.deepEqual(request.message.attachments, withImage ? [attachment] : []);
}
async function showModels(current, target, reviewer) {
  const text = await dialog().innerText();
  for (const bot of [current, target, reviewer].filter(Boolean)) {
    assert.ok(text.includes(bot.model), `Confirmation shows ${bot.name}'s exact model.`);
    assert.ok(text.includes(labels[bot.endpoint]), `Confirmation shows ${bot.name}'s endpoint label.`);
  }
}

try {
  const socket = createServer(); await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  Object.assign(env, standaloneSession(base).env, { PORT: String(port) });
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next-preview"), "standalone/server.js")],
    { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  await until(async () => { if (server.exitCode !== null) throw new Error(log); try { return (await sessionFetch(env, base)).ok; } catch { return false; } }, "isolated server starts", 20000);
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")],
    cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/bots", route => route.fulfill({ json: { bots } }));
  await page.route("**/api/models", route => route.fulfill({ json: { endpoints: bots.map(bot => ({ id: bot.endpoint, label: labels[bot.endpoint], baseUrl: provider.url, type: "openai", models: [bot.model] })) } }));
  await page.route("**/api/upload", route => route.fulfill({ json: { attachments: [attachment], failures: [] } }));
  await page.route("**/api/bots/suggest", async route => {
    const request = route.request().postDataJSON(), ticket = `fixture-routing-ticket-${suggestions.length + 1}`;
    suggestions.push({ ...request, ticket });
    const result = { automatic: true, checkedBotId: request.botId, jevUsageBatch: ticket, coding: proposal === "coding" ? pair : null,
      suggestion: proposal === "specialist" ? { bot: einstein, reason: "Einstein specializes in technical research." } : null };
    if (heldSuggestion) { heldSuggestion.started = true; await heldSuggestion.promise; }
    await route.fulfill({ json: result }).catch(error => { if (!/closed|aborted|canceled/i.test(error.message)) throw error; });
  });
  await page.route("**/api/conversations", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { conversations: [...snapshots.values()].map(item => ({ ...item.conversation, running: false })) } });
    const body = route.request().postDataJSON(); created.push(body);
    if (createDelay) await wait(createDelay);
    const bot = bots.find(item => item.id === body.bot_id), id = `fixture-chat-${created.length}`;
    const conversation = { id, bot_id: bot.id, title: `Fixture ${bot.name} ${created.length}`, endpoint: bot.endpoint, model: bot.model, created: Date.now(), updated: Date.now(), ...(body.codingTask ? { coding: pair } : {}) };
    snapshots.set(id, { conversation, messages: [], runs: [], plan: [], contract: null });
    await route.fulfill({ json: { conversation } });
  });
  await page.route("**/api/conversations/*", route => route.fulfill({ json: snapshots.get(new URL(route.request().url()).pathname.split("/").at(-1)) }));
  await page.route("**/api/runs/*/workers", route => route.fulfill({ json: { workers: [] } }));
  await page.route("**/api/tool-approvals*", route => route.fulfill({ json: { approvals: [] } }));
  await page.route("**/api/chat", route => {
    const body = route.request().postDataJSON(); sent.push(body);
    const snapshot = snapshots.get(body.conversationId), bot = body.codingTask ? spark : bots.find(item => item.id === snapshot.conversation.bot_id);
    const run = { id: `fixture-run-${sent.length}`, conversation_id: body.conversationId, workspace: temp.path, endpoint: body.endpoint, model: body.model,
      status: "completed", started: Date.now() - 50, ended: Date.now(), error: "", stats: "", receipt: "", bot_snapshot: JSON.stringify(bot), ...(body.codingTask ? { coding: pair } : {}) };
    const answer = `Fixture answer ${sent.length}.`, messageId = `${run.id}-answer`;
    snapshot.runs.unshift(run); snapshot.messages.push({ id: `${run.id}-user`, role: "user", content: body.message.content, attachments: body.message.attachments, runId: run.id },
      { id: messageId, role: "assistant", content: answer, state: "done", bot, runId: run.id });
    const events = [{ type: "run", run }, { type: "speaker", messageId, bot }, { type: "delta", text: answer }, { type: "done" }];
    return route.fulfill({ contentType: "text/event-stream", body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("") });
  });
  await page.reload(); await page.emulateMedia({ reducedMotion: "reduce" }); await textbox().waitFor();
  await fresh();

  const cancel = await propose("Compare SQLite and PostgreSQL using official sources.", true);
  assert.equal(suggestions.at(-1).hasImages, true); await showModels(spark, einstein);
  for (const theme of ["dark", "light"]) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await capture(`specialist-${theme}.png`);
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 920));
  assert.equal(await dialog().evaluate(element => element.scrollWidth > element.clientWidth + 1), false, "Confirmation fits a narrow window.");
  await capture("specialist-narrow.png");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 1000));
  await page.keyboard.press("Escape"); await dialog().waitFor({ state: "hidden" });
  assert.equal(await textbox().inputValue(), cancel.prompt);
  assert.equal(await page.locator(".sp-staged").getByText(attachment.name, { exact: true }).count(), 1);
  assert.equal(sent.length, cancel.sent); assert.equal(created.length, cancel.created);
  await sendButton().click(); await dialog().waitFor();
  await dialog().getByRole("button", { name: "Cancel transfer", exact: true }).click();
  await dialog().waitFor({ state: "hidden" }); assert.equal(await textbox().inputValue(), cancel.prompt);
  proof.cancel = { escapeAndClose: true, retainedDraftAndAttachment: true, noConversationOrRun: true };

  await sendButton().click(); await dialog().waitFor();
  const stayTicket = suggestions.at(-1).ticket;
  await dialog().getByRole("button", { name: "Stay with Spark", exact: true }).click();
  let request = await finished(1);
  assertSubmission(request, spark, stayTicket, cancel.prompt, true);
  assert.equal(request.keepCurrentBot, true); assert.equal(request.codingTask, undefined); assert.equal(created.at(-1).bot_id, spark.id);
  assert.equal(await activeBot(spark).isVisible(), true);
  const sourceChat = request.conversationId;
  proof.stay = { sameBotAndModel: true, attachmentsAndTicket: true };

  const transfer = await propose("Research the supplied chart.", true);
  createDelay = 250;
  // Two same-tick activations exercise the handler guard rather than Playwright waiting for a vanished modal.
  await dialog().getByRole("button", { name: "Transfer to Einstein", exact: true }).evaluate(button => { button.click(); button.click(); });
  request = await finished(2); await wait(350); createDelay = 0;
  assert.equal(sent.length, transfer.sent + 1); assert.equal(created.length, transfer.created + 1);
  assertSubmission(request, einstein, transfer.ticket, transfer.prompt, true);
  assert.equal(request.keepCurrentBot, true); assert.equal(request.codingTask, undefined);
  assert.equal(created.at(-1).bot_id, einstein.id); assert.equal(created.at(-1).routingSourceConversationId, sourceChat);
  assert.equal(snapshots.get(sourceChat).messages.length, 2, "Transfer preserves existing source history.");
  assert.equal(await activeBot(einstein).isVisible(), true);
  proof.specialist = { acceptedOnce: true, targetModel: true, sourceHistoryPreserved: true, attachmentsAndTicket: true };

  await fresh(spark); proposal = "coding";
  const codingStay = await propose("Make a counter application."); await showModels(spark, mia, spark);
  await dialog().getByRole("button", { name: "Spark writes it", exact: true }).click();
  request = await finished(3); assertSubmission(request, spark, codingStay.ticket, codingStay.prompt);
  assert.equal(request.keepCurrentBot, true); assert.equal(request.codingTask, undefined); assert.equal(created.at(-1).codingTask, undefined);
  proof.codingStay = { noDelegation: true, selectedModelPreserved: true };

  await fresh(spark);
  const sparkTeam = await propose("Build a calculator with Mia and review it.");
  assert.match(await dialog().innerText(), /The chat stays with Spark/);
  await dialog().getByRole("button", { name: / writes it, .+ reviews$/ }).click();
  request = await finished(4); assertSubmission(request, spark, sparkTeam.ticket, sparkTeam.prompt);
  assert.equal(created.at(-1).bot_id, spark.id); assert.equal(created.at(-1).codingWorkerBotId, mia.id);
  assert.equal(await activeBot(spark).isVisible(), true);
  const sparkChat = request.conversationId;
  await page.reload(); await textbox().waitFor();
  await page.getByRole("navigation", { name: "Chats", exact: true }).locator(`[data-conversation-id="${sparkChat}"] .sp-rail-item`).click();
  await until(async () => (await activeBot(spark).isVisible()) && await page.getByText("Fixture answer 4.", { exact: true }).isVisible(), "Spark-owned task reopens under Spark");
  assert.equal(snapshots.get(sparkChat).conversation.bot_id, spark.id);
  await capture("spark-owned-coding-chat.png");
  proof.sparkOwnedCoding = { sidebarOwner: spark.id, worker: mia.id, remainsSelected: true, restoredAfterReload: true };

  await fresh(einstein);
  const coding = await propose("Build an offline counter application.", true); await showModels(einstein, mia, spark);
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; }); await capture("coding-team-dark.png");
  await dialog().getByRole("button", { name: / writes it, .+ reviews$/ }).click();
  request = await finished(5); assertSubmission(request, spark, coding.ticket, coding.prompt, true);
  assert.equal(request.codingTask, true); assert.equal(request.codingMode, "automatic");
  assert.equal(created.at(-1).bot_id, einstein.id); assert.equal(created.at(-1).codingWorkerBotId, mia.id); assert.equal(created.at(-1).codingTask, true);
  assert.equal(await activeBot(einstein).isVisible(), true);
  const codingChat = request.conversationId, countBeforeFollowUp = created.length;
  await textbox().fill("Also add a Reset button."); await sendButton().click();
  request = await finished(6);
  assert.equal(request.conversationId, codingChat); assert.equal(request.codingTask, true); assert.equal(created.length, countBeforeFollowUp);
  assert.equal(await dialog().count(), 0, "An already accepted identical coding team does not prompt again.");
  proof.coding = { sourceOwnedChat: true, orchestratorModel: true, reviewerModelVisible: true, sameTeamContinuesWithoutPrompt: true };

  // The coder's own chat: the bot stays the same, but the coordinator would lead, so the user chooses (2026-12-02; until
  // then such a request started under the coordinator without a question).
  await fresh(mia);
  const alone = await propose("Create another application from this ordinary Mia chat."); await showModels(mia, mia, spark);
  assert.match(await dialog().innerText(), /Spark plans the work, Mia writes it and Spark reviews and verifies it/);
  assert.equal(await dialog().getByText("Writes the code", { exact: true }).count(), 1, "The coder is shown once, not as current bot and teammate.");
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; }); await capture("coder-own-chat-dark.png");
  await dialog().getByRole("button", { name: "Mia writes it alone", exact: true }).click();
  request = await finished(7); assertSubmission(request, mia, alone.ticket, alone.prompt);
  assert.equal(request.keepCurrentBot, true); assert.equal(request.codingTask, undefined); assert.equal(created.at(-1).codingTask, undefined);
  assert.equal(created.at(-1).bot_id, mia.id); assert.equal(await activeBot(mia).isVisible(), true);

  await fresh(mia);
  const reviewed = await propose("Create a reviewed application from this ordinary Mia chat."), sameWorkerCreated = created.length;
  await dialog().getByRole("button", { name: "Mia writes it, Spark reviews", exact: true }).click();
  request = await finished(8); assertSubmission(request, spark, reviewed.ticket, reviewed.prompt);
  assert.equal(request.codingTask, true); assert.equal(request.codingMode, "automatic");
  assert.equal(created.length, sameWorkerCreated + 1); assert.equal(created.at(-1).bot_id, mia.id); assert.equal(created.at(-1).codingWorkerBotId, mia.id);
  assert.equal(await activeBot(mia).isVisible(), true);
  proof.sameWorker = { asksWhoLeads: true, aloneKeepsOwnModel: true, workerRemainsSelected: true, reviewerLeadsWhenChosen: true };

  await fresh(spark); proposal = "specialist";
  const reload = await propose("Research this after I confirm.");
  await page.reload(); await textbox().waitFor(); await wait(350);
  assert.equal(await dialog().count(), 0); assert.equal(sent.length, reload.sent); assert.equal(created.length, reload.created);
  proof.reload = { noImplicitSubmission: true, noStaleConfirmation: true };

  await fresh(spark);
  let release;
  heldSuggestion = { started: false, promise: new Promise(resolve => { release = resolve; }) };
  await page.evaluate(() => { document.documentElement.dataset.theme = "black"; });
  await textbox().fill("Research this, but I will navigate before the suggestion."); await sendButton().click();
  await until(() => heldSuggestion.started, "routing response is held");
  const cancelStyle = await page.getByRole("button", { name: "Cancel routing", exact: true }).evaluate(element => { const style = getComputedStyle(element); return { bg: style.backgroundColor, ink: style.color }; });
  assert.ok(cancelStyle.bg.match(/\d+/g).slice(0, 3).every(value => Number(value) < 80), `routing cancel has a dark background: ${cancelStyle.bg}`);
  assert.ok(cancelStyle.ink.match(/\d+/g).slice(0, 3).every(value => Number(value) > 180), `routing cancel has readable text: ${cancelStyle.ink}`);
  await capture("routing-progress-black.png");
  assert.equal(await page.getByRole("button", { name: "Model", exact: true }).isDisabled(), true, "The model choice is stable while the routing request is in flight.");
  // 2026-12-19, the owner's word: the reason for waiting while a task is routed is shown again. Before the redesign the
  // line of hints under the message box said after eight seconds "Choosing who handles this task… its model is still
  // loading or busy." (app/RoutingStatus.tsx at 0e29acb); the redesign of 3.3.0 (840a18e) took that line away while a
  // task is routed, and the card only counted the seconds. The card's heading is that sentence now, over its count
  // (routingProgressText in lib/client/routingConfirmation.ts). The held answer is the model that has not answered:
  // the check waits the eight seconds out, reads the card as a screen reader's status, and captures it in the three
  // themes and in the narrow window of this check. The answer stays held, so the steps after this are as they were.
  const routingCard = page.locator(".sp-routing-progress"), routingStatus = routingCard.getByRole("status");
  const routingSays = async () => { const text = await routingStatus.innerText(); return { text, seconds: Number(/· (\d+)s\./.exec(text)?.[1] ?? 0) }; };
  const reasonSentence = "Choosing who handles this task… its model is still loading or busy.";
  const atFirst = await routingSays();
  assert.match(atFirst.text, /^Choosing who handles this task…/, "The routing card says what it is doing from the first second.");
  assert.equal(atFirst.text.includes("its model is still loading or busy"), atFirst.seconds >= 8,
    `The routing card gives the reason for waiting from eight seconds and not before: ${JSON.stringify(atFirst)}`);
  await routingStatus.getByText(reasonSentence, { exact: true }).waitFor({ timeout: 20000 });
  const waiting = await routingSays();
  assert.ok(waiting.seconds >= 8, `The reason stands with the seconds the card counts: ${JSON.stringify(waiting)}`);
  assert.match(waiting.text, /Waiting for the routing service · \d+s\. Your task has not started yet\./, "The card goes on counting under the reason.");
  assert.equal(await routingCard.getByRole("button", { name: "Cancel routing", exact: true }).isEnabled(), true, "Cancel routing stays beside the reason.");
  await capture("routing-wait-reason-black.png");
  // 460 px is under the 540 px at which the card lets Cancel routing wrap under its text (app/fileChanges.css); at the
  // 760 px of this check's other narrow step the card is as wide as in a wide window.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(460, 760)); await wait(250);
  await routingCard.scrollIntoViewIfNeeded(); await capture("routing-wait-reason-narrow.png");
  const cardFit = await routingCard.evaluate(card => {
    const box = card.getBoundingClientRect(), cancel = card.querySelector("button").getBoundingClientRect(), status = card.querySelector("[role=status]");
    return { card: card.scrollWidth <= card.clientWidth + 1, status: status.scrollWidth <= status.clientWidth + 1, cancel: cancel.right <= box.right + 1 && cancel.left >= box.left - 1 };
  });
  assert.deepEqual(cardFit, { card: true, status: true, cancel: true }, "The routing card with its reason fits a narrow window, Cancel routing inside it.");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 1000)); await wait(250);
  for (const theme of ["dark", "light"]) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await capture(`routing-wait-reason-${theme}.png`);
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "black"; });
  assert.equal(await routingStatus.getByText(reasonSentence, { exact: true }).count(), 1, "The reason stays for as long as the answer is waited for.");
  proof.routingWait = { reason: reasonSentence, shownAfterSeconds: waiting.seconds, countedUnderIt: true, blackDarkLightAndNarrow: true };
  const staleCount = { sent: sent.length, created: created.length };
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await until(() => textbox().isEditable(), "new chat after cancelled routing");
  await textbox().fill("Keep this new draft."); release(); heldSuggestion = null; await wait(500);
  assert.equal(sent.length, staleCount.sent); assert.equal(created.length, staleCount.created);
  assert.equal(await dialog().count(), 0); assert.equal(await textbox().inputValue(), "Keep this new draft.");
  assert.equal(await activeBot(spark).isVisible(), true);
  proof.navigation = { staleSuggestionCannotMoveOrSubmit: true, newDraftPreserved: true, modelPickerDisabledDuringRouting: true };

  proposal = "none";
  await sendButton().click(); request = await finished(9);
  assert.equal(request.model, spark.model); assert.equal(request.codingTask, undefined);
  proof.stayDecision = { noConfirmationRequired: true };
  assert.deepEqual(errors, []); assert.deepEqual(providerErrors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ ...proof, darkLightAndNarrow: true, sent: sent.length, created: created.length, errors }, null, 2));
  console.log("PASS: routing confirmation before mutations, cancel/stay/accept, exact models and attachments, coding reviewer, the coder's own chat choosing alone or reviewed, same-team continuation, duplicate guard, the routing card's reason for a wait of eight seconds, and stale navigation/reload. Isolated mocked UI; no inference.");
} catch (error) {
  if (page && !page.isClosed()) { console.error((await page.locator("body").innerText()).slice(-6000)); await capture("failure.png").catch(() => {}); }
  throw error;
} finally {
  await app?.close().catch(() => {});
  if (server && server.exitCode === null) { server.kill(); await Promise.race([once(server, "exit"), wait(4000)]); }
  await provider.close(); writeFileSync(join(output, "server.log"), log); temp.cleanup();
}
