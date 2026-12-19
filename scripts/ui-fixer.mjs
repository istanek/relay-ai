import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

// Actual settings, migration, tool dispatch and chat APIs; isolated profile and local model fixture.
// The actual folder-picker endpoint and middleware are reached before mocking OS-dialog results.
// The OS dialog itself is not visually exercised.
// No live inference, arbitrary command or installation. Two approved fixture commands only print markers.
// Capture the application's own surface only.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  assert.equal(existsSync(join(root, file)), false, `Run from an isolated source-only checkout without ${file}.`);
}
assert.ok(process.env.SPARK_PLAYWRIGHT_MODULE, "Set SPARK_PLAYWRIGHT_MODULE to playwright/index.mjs.");
assert.ok(process.env.SPARK_BUILD_DIR, "Select the freshly built bundle with SPARK_BUILD_DIR.");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const temp = tempWorkspace(), workspace = join(temp.path, "workspace"), grant = join(temp.path, "read-only-logs");
const output = join(root, "tests/.tmp/ui-fixer");
for (const path of [workspace, grant, output]) mkdirSync(path, { recursive: true });
writeFileSync(join(grant, "fixture.log"), "Fixture-only application log.\n");
const answer = "Read-only diagnostics completed. No commands or installations were run.";
const repairAnswer = "Both fixture commands were approved individually.";
const fixtureCommand = index => process.platform === "win32" ? `Write-Output fixer-ui-${index}` : `printf fixer-ui-${index}`;
const errors = [], providerErrors = [], calls = [], proof = { isolatedProfile: true, localModelFixture: true };
let app, server, page, base, log = "", round = 0, phase = "diagnostics";
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixer-test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Computer diagnostics" }, finish_reason: "stop" }] }));
  try {
    assert.equal(body.model, "fixer-test-model");
    if (phase === "repair") {
      assert.ok(body.tools?.some(tool => tool.function.name === "run_command"));
      assert.ok(!body.tools?.some(tool => tool.function.name === "write_file"));
      if (round > 0) {
        const result = JSON.parse(body.messages.findLast(message => message.role === "tool" && message.name === "run_command").content);
        assert.equal(result.exitCode, 0);
        assert.match(result.stdout, new RegExp(`fixer-ui-${round}`));
      }
      if (++round <= 2) return reply(response, { calls: [{ name: "run_command", args: { command: fixtureCommand(round) } }] });
      assert.equal(round, 3);
      return reply(response, { content: repairAnswer });
    }
    assert.ok(body.tools?.some(tool => tool.function.name === "computer_info"));
    assert.ok(!body.tools?.some(tool => ["run_command", "ensure_runtime", "write_file", "edit_file", "mcp_call", "dispatch_coding_worker", "update_bot"].includes(tool.function.name)), "Read-only Fixer cannot discover mutation tools.");
    if (round++ === 0) {
      calls.push("computer_info");
      return reply(response, { calls: [{ name: "computer_info", args: {} }] });
    }
    assert.equal(round, 2, "The diagnostics fixture finishes after one tool action.");
    const result = body.messages.findLast(message => message.role === "tool" && message.name === "computer_info");
    assert.ok(result, "The model receives the actual computer_info result.");
    const info = JSON.parse(result.content);
    assert.equal(info.system.platform, process.platform);
    assert.equal(info.system.processArchitecture, process.arch);
    assert.ok(info.system.architecture);
    assert.equal(info.commands, "disabled");
    assert.deepEqual(info.readFolders, [{ folder: 0, path: realpathSync(grant), access: "read-only" }]);
    assert.ok(info.runtimes.every(runtime => runtime.versionChecked === false));
    proof.diagnostics = { actualToolExecuted: true, architecture: info.system.architecture,
      processArchitecture: info.system.processArchitecture, readOnlyGrantDelivered: true, commandsDisabled: true };
    calls.push("answer");
    return reply(response, { content: answer });
  } catch (error) { providerErrors.push(String(error)); throw error; }
}, { metadata: true });
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", SPARK_MCP_HIDDEN: "*",
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: workspace, LLAMA_MODEL_DIRS: join(temp.path, "no-models"),
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Isolated model fixture",
  LLM_MODEL: "fixer-test-model", LLM_MAX_ROUNDS: "8", LLM_MAX_TOKENS: "512", LLM_CONTEXT_TOKENS: "32768",
  AGENT_MAX_RUN_SECONDS: "60", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false" });

async function until(check, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  for (;;) { const value = await check(); if (value) return value; if (Date.now() >= deadline) throw new Error(`Timed out: ${label}`); await wait(50); }
}
async function api(path) {
  const response = await sessionFetch(env, base + path), data = await response.json();
  assert.equal(response.status, 200, `API ${path}: ${data.error || response.status}`); return data;
}
const settings = () => page.getByRole("dialog", { name: "Bot settings", exact: true });
const repair = () => settings().getByRole("checkbox", { name: "Allow repair commands", exact: true });
const folder = () => settings().getByRole("textbox", { name: "Read-only folder 1", exact: true });
const addFolder = () => settings().getByRole("button", { name: "Add folder", exact: true });
const fixerTab = () => page.getByRole("navigation", { name: "Bots", exact: true }).getByRole("button", { name: "Fixer", exact: true });
async function selectFixer() {
  // The new sidebar selects an agent. Chat options opens the current agent's settings.
  await page.getByRole("button", { name: "Agents", exact: true }).click();
  await fixerTab().click();
}
async function openSettings() {
  await page.getByLabel("Chat options", { exact: true }).click();
  await page.getByRole("button", { name: "Agent settings", exact: true }).click(); await settings().waitFor();
  await settings().getByRole("tab", { name: "Tools & access", exact: true }).click();
  await repair().scrollIntoViewIfNeeded();
}
async function saveSettings() {
  await settings().getByRole("button", { name: "Save bot", exact: true }).click();
  await settings().waitFor({ state: "hidden" });
}
async function savedAccess() { return (await api("/api/bots")).bots.find(bot => bot.id === "fixer").computerAccess; }
async function capture(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, name), Buffer.from(png, "base64"));
}

try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve)); assert.notEqual(port, 3000);
  base = `http://127.0.0.1:${port}`; Object.assign(env, standaloneSession(base).env, { PORT: String(port) });
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next-fixer"), "standalone/server.js")],
    { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  await until(async () => { if (server.exitCode !== null) throw new Error(log); try { return (await sessionFetch(env, base)).ok; } catch { return false; } }, "isolated server starts");
  // Do not let the OS-result fixture hide a missing middleware policy or broken real route.
  const pickerEndpoint = await sessionFetch(env, base + "/api/bots/folders", {
    method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ current: workspace }),
  });
  assert.equal(pickerEndpoint.status, 200, "The authenticated folder-picker POST reaches the real standalone route through middleware.");
  assert.deepEqual(await pickerEndpoint.json(), { canBrowse: false, folder: null }, "A standalone Node server accurately reports its absent native dialog.");
  assert.equal((await sessionFetch(env, base + "/api/bots/folders")).status, 405, "The folder-picker route allows POST only.");
  proof.folderPickerEndpoint = { actualEndpointReached: true, authenticatedPostThroughMiddleware: true, unavailableNativePickerReported: true, getRejected: true };
  const fresh = await api("/api/bots"), initial = fresh.bots.find(bot => bot.id === "fixer");
  assert.ok(initial, "Fresh bundled team automatically includes Fixer.");
  assert.equal(fresh.bots.filter(bot => bot.id === "fixer").length, 1);
  assert.deepEqual(initial.computerAccess, { commands: "disabled", readFolders: [] });
  proof.freshFixer = { presentOnce: true, readOnlyByDefault: true };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)("electron"), args: [join(root, "scripts/ui-shell.cjs")],
    cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on("pageerror", error => errors.push(error.message));
  const pickerCalls = [];
  let pickerResponse = { status: 200, body: { canBrowse: true, folder: null } };
  await page.route("**/api/bots/folders", async route => {
    assert.equal(route.request().method(), "POST");
    assert.match(route.request().headers()["content-type"], /application\/json/);
    pickerCalls.push(route.request().postDataJSON());
    await route.fulfill({ status: pickerResponse.status, contentType: "application/json", body: JSON.stringify(pickerResponse.body) });
  });
  async function chooseFolder(response) {
    pickerResponse = response;
    const before = pickerCalls.length;
    const finished = page.waitForResponse(result => result.url().endsWith("/api/bots/folders"));
    await addFolder().click();
    await (await finished).finished();
    await until(() => pickerCalls.length > before, "folder picker requested");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await selectFixer(); await openSettings();
  const protection = settings().getByRole("checkbox", { name: "Computer troubleshooting access", exact: true });
  assert.equal(await protection.isChecked(), true); assert.equal(await protection.isDisabled(), true);
  assert.equal(await repair().isChecked(), false);
  assert.equal(await settings().getByText("Troubleshooting runs stay with this bot. Switch bots explicitly for other work.", { exact: true }).count(), 1);
  await chooseFolder({ status: 200, body: { canBrowse: true, folder: null } });
  assert.equal(await folder().count(), 0, "Cancelling the folder dialog adds no empty grant row.");
  await chooseFolder({ status: 400, body: { error: "Fixture folder cannot be read." } });
  await settings().getByText("Fixture folder cannot be read.", { exact: true }).waitFor();
  assert.equal(await folder().count(), 0, "Picker failure leaves the draft unchanged.");
  await chooseFolder({ status: 200, body: { canBrowse: true, folder: realpathSync(grant) } });
  assert.equal(await folder().inputValue(), realpathSync(grant), "Picking a folder fills the draft without typing.");
  assert.equal(await settings().getByText("Fixture folder cannot be read.", { exact: true }).count(), 0);
  await chooseFolder({ status: 200, body: { canBrowse: true, folder: process.platform === "win32" ? realpathSync(grant).replaceAll("\\", "/").toUpperCase() : realpathSync(grant) } });
  assert.equal(await settings().getByRole("textbox", { name: /^Read-only folder / }).count(), 1, "Picking the same folder twice does not duplicate grants.");
  assert.deepEqual(await savedAccess(), { commands: "disabled", readFolders: [] }, "Selecting a folder alone does not grant access before Save bot.");
  proof.folderPicker = { resultBoundaryMocked: true, osDialogVisuallyExercised: false,
    cancelledWithoutRow: true, errorWithoutMutation: true, fillsDraft: true, duplicateIgnored: true, noGrantBeforeSave: true };
  await repair().check(); await saveSettings();
  assert.deepEqual(await savedAccess(), { commands: "ask", readFolders: [realpathSync(grant)] });
  await page.reload(); await selectFixer(); await openSettings();
  assert.equal(await repair().isChecked(), true); assert.equal(await folder().inputValue(), realpathSync(grant));
  proof.savedAccess = { repairSettingAndFolderPersistAfterReload: true, protectedModeCannotBeRemoved: true };

  const remove = settings().getByRole("button", { name: "Remove read-only folder 1", exact: true });
  // The unframed remove icon now gains the shared focus ring when reached by keyboard.
  const appearance = () => remove.evaluate(element => {
    const style = getComputedStyle(element);
    return { border: style.borderTopWidth, radius: style.borderTopLeftRadius, background: style.backgroundColor, outline: style.outlineStyle, svg: Boolean(element.querySelector("svg")) };
  });
  const icon = { border: "0px", radius: "0px", background: "rgba(0, 0, 0, 0)", outline: "none", svg: true };
  await folder().focus();
  const plain = await appearance();
  assert.deepEqual(plain, icon);
  await page.keyboard.press("Tab");
  assert.ok(await remove.evaluate(element => element.matches(":focus-visible")));
  // This check runs with reduced motion, where the redesign turns every change in the shell into a .01ms transition
  // (app/relay.css:273-275). The ring's width then starts from the unfocused `medium` (3px, which a 150% display draws
  // and reports as 2.66667px) and reaches the 2px of the shared ring (app/relay.css:13-16) when the button's
  // transitions end, a frame later. Read at once it is still the start; the ring is read after they have ended.
  await remove.evaluate(async element => { await Promise.allSettled(element.getAnimations().map(animation => animation.finished)); });
  const ringed = await appearance(), ringWidth = await remove.evaluate(element => getComputedStyle(element).outlineWidth);
  assert.deepEqual(ringed, { ...icon, outline: "solid" });
  assert.equal(ringWidth, "2px");
  for (const theme of ["dark", "light"]) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await capture(`settings-${theme}.png`);
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 920));
  assert.equal(await settings().locator("form").evaluate(element => element.scrollWidth > element.clientWidth + 1), false, "Settings fit the narrow application window.");
  await capture("settings-narrow.png");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 1000));
  await remove.click(); assert.equal(await folder().count(), 0);
  await chooseFolder({ status: 200, body: { canBrowse: false, folder: null } });
  assert.equal(await folder().inputValue(), "", "Browser-only fallback provides an editable empty path.");
  assert.match(await settings().innerText(), /Enter an absolute folder path here/);
  await folder().fill(grant);
  await repair().uncheck(); await saveSettings();
  assert.deepEqual(await savedAccess(), { commands: "disabled", readFolders: [realpathSync(grant)] });
  // The readings themselves: `appearance` is a function since the ring was added, and JSON leaves a function out.
  proof.controls = { plainRemoveX: plain, removeFocusRing: { ...ringed, width: ringWidth }, folderRemoveAndAdd: true, browserFallback: true, repairSettingRevoked: true, darkLightAndNarrow: true };

  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const textbox = page.getByRole("textbox", { name: "Message", exact: true }); await textbox.fill("Show this computer's architecture using read-only diagnostics. Do not install or change anything.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText(answer, { exact: true }).waitFor();
  await until(() => page.getByRole("button", { name: "Send message", exact: true }).isVisible(), "diagnostics run finishes");
  assert.equal(await page.getByRole("button", { name: "Choose bot: Fixer", exact: true }).count(), 1);
  assert.equal(await page.getByRole("dialog", { name: "Confirm task transfer", exact: true }).count(), 0);
  assert.deepEqual(calls, ["computer_info", "answer"]); assert.deepEqual(providerErrors, []); assert.deepEqual(errors, []);
  await capture("diagnostics-dark.png");

  await openSettings(); await repair().check(); await saveSettings();
  assert.equal((await api("/api/tool-approvals")).approvalMode, "auto");
  phase = "repair"; round = 0;
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await textbox.fill("Run the two fixture commands, each printing its own marker. I will approve them individually.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const card = page.getByRole("region", { name: "Approval required", exact: true });
  for (let index = 1; index <= 2; index++) {
    // The new approval shows the command in both the announcement and the full review.
    await card.getByRole("alert").getByText(fixtureCommand(index), { exact: true }).waitFor();
    await card.getByRole("region", { name: "Review this action" }).getByText(fixtureCommand(index), { exact: true }).waitFor();
    assert.equal(await card.getByText("Approval required even in Auto mode", { exact: true }).count(), 1);
    assert.match(await card.innerText(), /computer access settings.*every repair command or installation, even in Auto mode/);
    assert.equal(await card.getByRole("button", { name: "Approve and stop asking", exact: true }).count(), 0);
    assert.equal(await card.getByText("Change approvals for all agents…", { exact: true }).count(), 0);
    assert.equal(await card.getByRole("button", { name: /Auto/, includeHidden: true }).count(), 0);
    if (index === 1) await capture("repair-approval.png");
    await card.getByRole("button", { name: "Approve once", exact: true }).click();
  }
  await page.getByText(repairAnswer, { exact: true }).waitFor();
  await until(() => page.getByRole("button", { name: "Send message", exact: true }).isVisible(), "repair fixture finishes");
  assert.deepEqual(providerErrors, []); assert.deepEqual(errors, []);
  proof.repairApprovals = { globalMode: "auto", commandsApprovedOnce: 2, reasonVisible: true, stopAskingAbsent: true };
  writeFileSync(join(output, "proof.json"), JSON.stringify({ ...proof, calls, errors, noInstallation: true }, null, 2));
  console.log("PASS: fresh Fixer, settings and folder grants, read-only diagnostics, and two repair command cards in Auto with individual consent, a visible explanation and no ineffective stop-asking button. Only fixture commands printed markers; no installations.");
} catch (error) {
  if (page && !page.isClosed()) { console.error((await page.locator("body").innerText()).slice(-7000)); await capture("failure.png").catch(() => {}); }
  throw error;
} finally {
  await app?.close().catch(() => {});
  if (server && server.exitCode === null) { server.kill(); await Promise.race([once(server, "exit"), wait(4000)]); }
  await provider.close(); writeFileSync(join(output, "server.log"), log); temp.cleanup();
}
