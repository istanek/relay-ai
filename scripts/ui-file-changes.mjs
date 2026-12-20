import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

// Run in a source-only checkout after its production build/bundle, with SPARK_BUILD_DIR and
// SPARK_PLAYWRIGHT_MODULE=<installed playwright/index.mjs>. No provider calls leave this fixture.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  assert.equal(existsSync(join(root, file)), false, `Run from an isolated source-only checkout without ${file}.`);
}
assert.ok(process.env.SPARK_PLAYWRIGHT_MODULE, "Set SPARK_PLAYWRIGHT_MODULE to the installed playwright/index.mjs.");
assert.ok(process.env.SPARK_BUILD_DIR, "Select the freshly built bundle with SPARK_BUILD_DIR.");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const temp = tempWorkspace(), workspace = join(temp.path, "workspace"), output = join(root, "tests/.tmp/ui-file-changes");
mkdirSync(join(workspace, "generated"), { recursive: true });
const original = "// Original retained verbatim: Žluťoučký\nexport const version = 1;\n";
const middle = original.replace("version = 1", "version = 2"), final = original.replace("version = 1", "version = 3");
const external = original.replace("version = 1", "version = 77"), manual = original.replace("version = 1", "version = 88");
const created = 'export const imageMarkup = \'<img src=x onerror="window.diffExecuted = true">\';\n';
const mainPath = join(workspace, "main.ts"), createdPath = join(workspace, "generated/created.ts"), siblingPath = join(workspace, "generated/keep.txt");
writeFileSync(mainPath, original); writeFileSync(siblingPath, "Keep this sibling.");
const hash = text => createHash("sha256").update(text).digest("hex");
const errors = [], proof = {}; let app, server, page, url, stage = 0;
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "File change fixture" }, finish_reason: "stop" }] }));
  const actions = [
    { name: "write_file", args: { path: "main.ts", content: middle, expected_hash: hash(original) } },
    { name: "edit_file", args: { path: "main.ts", old_text: "version = 2", new_text: "version = 3", expected_hash: hash(middle) } },
    { name: "write_file", args: { path: "generated/created.ts", content: created, expected_hash: "" } },
  ];
  const action = actions[stage++];
  return action ? reply(response, { calls: [action] }) : reply(response, { content: "File change fixture completed. Updated main.ts in two recorded steps and created generated/created.ts." });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", SPARK_MCP_HIDDEN: "*",
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: workspace, LLAMA_MODEL_DIRS: join(temp.path, "no-models"),
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Test model",
  LLM_TEST_MODEL: "", LLM_MODEL: "test-model", OLLAMA_LAN_DISCOVERY: "false", SPARK_TEAM_VIEW_ON_TASK: "open", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
  REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "", IMAGE_GENERATOR_ENDPOINT: "" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];

async function start() {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve)); assert.notEqual(port, 3000);
  url = `http://127.0.0.1:${port}`; Object.assign(env, standaloneSession(url).env);
  let log = "", ready = false;
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], {
    cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", chunk => log += chunk); server.stderr.on("data", chunk => log += chunk);
  for (let attempt = 0; attempt < 150; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, url)).ok) { ready = true; break; } } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "The isolated production server must start.");
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile") };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  page = await appWindow(app); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
}
async function stop() {
  if (app) { await app.close(); app = null; }
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  server = null;
}
async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
async function api(path, init) {
  const response = await sessionFetch(env, url + path, init), data = await response.json();
  assert.equal(response.status, 200, `Fixture API ${path}: ${data.error || response.status}`); return data;
}
const panel = () => page.getByRole("complementary", { name: "Code review", exact: true });
const splitter = () => page.getByRole("separator", { name: "Side panel width", exact: true });
async function expectPanelWidth(width) {
  await page.waitForFunction(expected => {
    const panel = document.querySelector('.sp-code-review');
    return panel && Math.abs(panel.getBoundingClientRect().width - expected) <= 1;
  }, width);
}
// Since the redesign an answer leads with one file, the run's last (generated/created.ts here), and keeps the others
// under "N more files" (RunFiles in app/RunReceiptView.tsx), so main.ts is reached through that disclosure. It is
// closed again in a page that was loaded anew.
async function reviewMain() {
  const more = page.locator(".sp-result-files > details > summary").filter({ hasText: /^1 more file$/ });
  if (!await more.evaluate(summary => summary.parentElement.open)) await more.click();
  await page.getByRole("button", { name: "Review main.ts", exact: true }).click();
}
const diff = () => panel().getByRole("region", { name: "File changes", exact: true });
const undoButton = () => panel().getByRole("button", { name: "Undo this change", exact: true });
async function expectDiff(removed, added) {
  await diff().waitFor();
  if (removed) await diff().locator('.sp-change-line[data-kind="removed"] code').filter({ hasText: removed }).waitFor();
  if (added) await diff().locator('.sp-change-line[data-kind="added"] code').filter({ hasText: added }).waitFor();
}
async function undo(status = 200) {
  await undoButton().click();
  const confirmation = panel().getByRole("group", { name: "Confirm undo", exact: true }); await confirmation.waitFor();
  const response = page.waitForResponse(response => response.url().endsWith("/api/file-changes") && response.request().method() === "POST");
  await confirmation.getByRole("button", { name: "Confirm undo", exact: true }).click();
  assert.equal((await response).status(), status);
  if (status === 200) await panel().getByRole("button", { name: "Reverted", exact: true }).waitFor();
}
async function saveCurrent(text) {
  await panel().getByRole("button", { name: "Current file", exact: true }).click();
  await panel().getByRole("button", { name: "Edit file", exact: true }).click();
  const editor = panel().getByRole("textbox", { name: "Edit main.ts", exact: true }); await editor.waitFor();
  // Since the redesign the editor takes the reader's place, its row of views included (CurrentFileReview in
  // app/CodeReview.tsx), so Changes is not offered beside a draft where it used to be shown disabled; the switch the
  // panel still shows, Show files, is locked with the editor (app/TaskPanel.tsx).
  assert.equal(await panel().getByRole("button", { name: "Changes", exact: true }).count(), 0, "Changing tabs cannot discard the editor draft.");
  assert.equal(await page.getByRole("button", { name: "Show files", exact: true }).isDisabled(), true, "Changing views cannot discard the editor draft.");
  await editor.fill(text);
  const response = page.waitForResponse(response => response.url().endsWith("/api/workspace") && response.request().method() === "PATCH");
  await panel().getByRole("button", { name: "Save file", exact: true }).click(); assert.equal((await response).status(), 200);
  await editor.waitFor({ state: "detached" });
  await panel().locator(".sp-review-source").waitFor();
  assert.equal(readFileSync(mainPath, "utf8"), text);
  await panel().getByRole("button", { name: "Changes", exact: true }).click();
  await expectDiff("version = 2", "version = 3");
}
async function theme(name) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  const saved = page.waitForResponse(response => response.url().endsWith("/api/ui-preferences") && response.request().method() === "PATCH");
  await settings.getByRole("button", { name, exact: true }).click(); assert.equal((await saved).status(), 200);
  await settings.getByRole("button", { name: "Done", exact: true }).click(); await diff().waitFor();
}

try {
  await start();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Update main.ts twice and create the example in generated/created.ts.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.locator(".sp-reply").filter({ hasText: "File change fixture completed." }).waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor({ timeout: 30000 });
  const conversation = (await api("/api/conversations")).conversations[0];
  const run = (await api(`/api/conversations/${conversation.id}`)).runs.at(-1);
  const changes = (await api(`/api/file-changes?runId=${run.id}`)).changes;
  assert.equal(changes.length, 3); assert.ok(changes.every(change => change.state === "completed" && change.available));
  const mainChanges = changes.filter(change => change.path === "main.ts"), latest = mainChanges[0], previous = mainChanges[1];
  assert.equal(latest.operation, "edit_file"); assert.equal(previous.operation, "write_file");
  assert.equal(readFileSync(mainPath, "utf8"), final);
  proof.runId = run.id; proof.changes = changes.map(({ id, path, kind }) => ({ id, path, kind }));

  if (await panel().count()) await page.getByRole("button", { name: "Close task panel" }).click();
  await reviewMain();
  assert.equal(await panel().getByRole("button", { name: "Changes", exact: true }).getAttribute("aria-pressed"), "true", "Receipt opens its recorded change.");
  await expectDiff("version = 2", "version = 3");
  assert.equal(await panel().getByRole("combobox", { name: "Recorded change", exact: true }).inputValue(), latest.id);
  assert.equal(await panel().getByRole("combobox", { name: "Recorded change", exact: true }).locator("option").count(), 2);

  // Exercise the actual divider, including cancellation and a fresh renderer loading its saved width.
  await splitter().waitFor();
  const initialWidth = Math.round((await panel().boundingBox()).width), grip = await splitter().boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 35);
  await page.mouse.down(); await page.mouse.move(grip.x + grip.width / 2 - 80, grip.y + 35, { steps: 5 }); await page.mouse.up();
  await expectPanelWidth(initialWidth + 80);
  await splitter().press("ArrowRight"); await expectPanelWidth(initialWidth + 70);
  const cancelGrip = await splitter().boundingBox();
  await page.mouse.move(cancelGrip.x + cancelGrip.width / 2, cancelGrip.y + 35);
  await page.mouse.down(); await page.mouse.move(cancelGrip.x + cancelGrip.width / 2 - 30, cancelGrip.y + 35);
  await page.keyboard.press("Escape"); await page.mouse.up(); await expectPanelWidth(initialWidth + 70);
  await splitter().press("End");
  await expectPanelWidth(Number(await splitter().getAttribute("aria-valuemax")));
  // The chat keeps 480 px beside the panel since the redesign (MIN_CHAT in app/ResizableReviewLayout.tsx; it was 360).
  assert.ok(await page.locator(".sp-chat-layout > .sp-panel").evaluate(node => node.getBoundingClientRect().width >= 479));
  await splitter().press("Home"); await expectPanelWidth(320);
  for (let step = 0; step < 5; step++) await splitter().press("Shift+ArrowLeft");
  await expectPanelWidth(520);
  assert.equal(await page.evaluate(() => localStorage.getItem("spark-chat.review-width")), "520");
  await page.getByRole("button", { name: "Close task panel" }).click();
  await reviewMain(); await expectPanelWidth(520);
  await page.reload();
  await page.locator(`[data-conversation-id="${conversation.id}"] .sp-rail-item`).click();
  await reviewMain();
  await expectDiff("version = 2", "version = 3"); await expectPanelWidth(520);
  proof.reviewSplitter = { drag: true, keyboard: true, cancel: true, limits: true, reopened: true, reload: true, savedWidth: 520 };

  await input.fill("Preserve this unsent review draft.");
  await theme("Light"); await shot("changes-light.png");
  await theme("Dark"); await shot("changes-dark.png");
  assert.equal(await input.inputValue(), "Preserve this unsent review draft.");

  await panel().getByRole("combobox", { name: "Recorded change", exact: true }).selectOption(previous.id);
  await expectDiff("version = 1", "version = 2");
  assert.equal(await undoButton().isDisabled(), true, "An earlier step cannot overwrite the later change.");
  await panel().getByRole("combobox", { name: "Recorded change", exact: true }).selectOption(latest.id);
  await expectDiff("version = 2", "version = 3");
  assert.equal(await undoButton().isEnabled(), true);

  // An external editor changes the bytes after the panel checked them. The POST must still refuse.
  writeFileSync(mainPath, external); await undo(409);
  await panel().getByRole("alert").filter({ hasText: "later edits" }).waitFor();
  assert.equal(readFileSync(mainPath, "utf8"), external);
  await panel().getByRole("button", { name: "Refresh changes", exact: true }).click(); await expectDiff("version = 2", "version = 3");
  await page.waitForFunction(() => [...document.querySelectorAll('.sp-code-review button')].some(button => button.textContent === "Undo this change" && button.disabled));
  assert.equal(await undoButton().isDisabled(), true); proof.staleUndoRefused = true;

  await saveCurrent(manual);
  assert.equal(await undoButton().isDisabled(), true, "Explicit editor Save makes the previous change stale.");
  await shot("changes-conflict.png");
  // The user explicitly restores the expected after-version through the editor; Undo can now run in order.
  await saveCurrent(final); assert.equal(await undoButton().isEnabled(), true);
  await undo(); assert.equal(readFileSync(mainPath, "utf8"), middle);
  await panel().getByRole("combobox", { name: "Recorded change", exact: true }).selectOption(previous.id);
  await expectDiff("version = 1", "version = 2"); await undo();
  assert.equal(readFileSync(mainPath, "utf8"), original); proof.originalRestoredExactly = true;

  const chooseFile = panel().getByRole("combobox", { name: "Changed file", exact: true });
  await chooseFile.selectOption("generated/created.ts");
  await expectDiff(null, "imageMarkup");
  assert.equal(await diff().locator('.sp-change-line[data-kind="removed"]').count(), 0, "A creation compares an absent file with the saved text.");
  assert.equal(await diff().locator("img,script").count(), 0); assert.equal(await page.evaluate(() => window.diffExecuted), undefined);
  // A smaller horizontal layout clamps the displayed width without overwriting the user's preference. The chat keeps
  // 480 px since the redesign, so a layout of 920 px leaves the panel 920 - 480 - 8 = 432 (800 px left it 432 beside a
  // chat of 360); under 808 px the redesigned layout gives the panel the chat's place instead of clamping it.
  const clampWindowWidth = await page.evaluate(() => Math.round(window.innerWidth - document.querySelector(".sp-chat-layout").getBoundingClientRect().width + 920));
  await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 850), clampWindowWidth);
  await expectPanelWidth(432);
  assert.equal(await page.evaluate(() => localStorage.getItem("spark-chat.review-width")), "520");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 740));
  await splitter().waitFor({ state: "hidden" });
  assert.ok(await panel().evaluate(node => node.scrollWidth <= node.clientWidth));
  assert.ok(await page.locator(".sp-shell").evaluate(node => node.scrollWidth <= node.clientWidth));
  await shot("created-change-narrow.png");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 1000));
  await splitter().waitFor(); await expectPanelWidth(520); proof.reviewSplitter.responsiveRestore = true;
  await undo(); assert.equal(existsSync(createdPath), false);
  assert.equal(readFileSync(siblingPath, "utf8"), "Keep this sibling."); assert.equal(existsSync(join(workspace, "generated")), true);
  proof.createdFileRemovedOnly = true;

  // Returning to main through the file picker chooses the latest record, not the oldest Map entry.
  await panel().getByRole("combobox", { name: "Changed file", exact: true }).selectOption("main.ts");
  await expectDiff("version = 2", "version = 3");
  assert.equal(await panel().getByRole("combobox", { name: "Recorded change", exact: true }).inputValue(), latest.id);
  await panel().getByRole("button", { name: "Current file", exact: true }).click();
  await panel().locator(".sp-review-source").waitFor();
  assert.equal(await panel().locator(".sp-review-source").textContent(), original.replaceAll("\r\n", "\n"));
  assert.equal(await input.inputValue(), "Preserve this unsent review draft.");
  const stored = (await api(`/api/file-changes?id=${latest.id}`)).change;
  assert.equal(stored.before.content, middle); assert.equal(stored.after.content, final); assert.ok(stored.undoneAt);
  assert.deepEqual(errors, []);
  proof.consoleErrors = errors; proof.currentFileEditing = true; proof.historySelection = true;
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2) + "\n");
  console.log("File changes: real tool snapshots, receipt linking, resizable panel with keyboard/reload/responsive checks, history selection, light/dark/narrow diff, stale Undo refusal, editor Save, exact original restoration and safe creation deletion passed.");
} catch (error) {
  if (page && !page.isClosed()) await shot("failure.png").catch(() => {});
  console.error({ error: String(error), errors }); throw error;
} finally {
  await stop(); await provider.close(); temp.cleanup();
}
