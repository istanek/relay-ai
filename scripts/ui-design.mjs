import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { SESSION_HEADER, sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";
import { checkSidebarResize } from "../tests/sidebar-resize.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const errors = [], usedPorts = new Set();
let app, server, page, url, modelAvailable = true;
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: ["qwen3.6:27b", ...(modelAvailable ? ["xai/xai/grok-4.6"] : [])].map(id => ({ id })) }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Session test" }, finish_reason: "stop" }] }));
  return reply(response, { content: "Keep the agent's context organized in three places:\n\n- **About you** — your background and communication preferences.\n- **Memory** — useful project facts and reusable notes.\n- **Workspace** — the files the agent is working on.\n\nOpen Settings to edit the profile, or browse the workspace in the sidebar. Original notes keep their source chat." });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1",
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "no-models"), AGENT_WORKSPACE: temp.path,
  LLM_ENDPOINTS: "test,nvidia,offline", LLM_NVIDIA_URL: provider.url, LLM_NVIDIA_TYPE: "openai", LLM_NVIDIA_LABEL: "NVIDIA Inference", LLM_OFFLINE_URL: "http://127.0.0.1:1/v1", LLM_OFFLINE_LABEL: "Local (llama.cpp)", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Ollama · Local network", LLM_TEST_TYPE: "openai",
  LLM_TEST_MODEL: "", LLM_MODEL: "qwen3.6:27b", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false",
  REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];

async function start() {
  let port;
  do {
    const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
    port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  } while (usedPorts.has(port));
  usedPorts.add(port); url = `http://127.0.0.1:${port}`; Object.assign(env, standaloneSession(url).env);
  let log = "", ready = false;
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], {
    cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
  });
  server.stdout.on("data", chunk => log += chunk); server.stderr.on("data", chunk => log += chunk);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, url)).ok) { ready = true; break; } } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "The isolated server must start.");
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile") };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("Ollama · Local network"));
}
async function stop() {
  if (page && !page.isClosed()) await page.unrouteAll({ behavior: "wait" });
  if (app) { await app.close(); app = null; }
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  server = null;
}

const output = join(root, "tests/.tmp/ui-artifacts");
async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
async function preferences() { return (await (await sessionFetch(env, url + "/api/ui-preferences")).json()).preferences; }
async function saveAction(action) {
  const saved = page.waitForResponse(response => response.url().endsWith("/api/ui-preferences") && response.request().method() === "PATCH");
  await action(); assert.equal((await saved).status(), 200);
}
try {
  await start(); await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 820));
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Help me organize my agent workspace.");
  await page.getByRole("button", { name: "Send message" }).click();
  await page.locator(".sp-reply").filter({ hasText: "Original notes keep their source chat." }).waitFor();
  await page.waitForFunction(() => !document.querySelector("textarea.sp-input").disabled);
  await checkSidebarResize({ page, app, preferences, saveAction, shot });
  const chat = (await (await sessionFetch(env, url + "/api/conversations")).json()).conversations[0];
  // Outcome hierarchy (step R): a Jev abstention completes the run with only its badge, a lean toward a problem needs review
  // under one warning banner, a failure gets one error banner. The request fit unclear at 0.50 is an abstention; at 0.35
  // (65 % against it) it leans, since this receipt (probabilities only, no stored margin) reads at step R's 0.60 as it
  // ended, not at today's 0.70. Each run and its Jev step are stored as the server stores them.
  const leanReason = "Jev could not decide, but leans toward a problem: Addresses your request (leaning Flagged).";
  let fixture = "not-verified";
  // 2026-11-12: maxRetries. This fetch is the check's own request, from Node, over a connection Playwright keeps open
  // between calls. Node 22.19 and later close an idle connection 6 s after its last answer (keepAliveTimeout 5 s plus
  // keepAliveTimeoutBuffer 1 s), and a click in this unshown window lands on the app's 2 s refresh, so the three clicks
  // between two openings of the chat put the next fetch on that very moment: read ECONNRESET, about every second run.
  // A browser repeats a GET whose idle connection the server had just closed; one retry, of that error only, does so
  // here. No connection of the app's is involved: a routed request is sent to the server by this script.
  await page.route("**/api/conversations/" + chat.id, async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), [SESSION_HEADER]: env.SPARK_HTTP_TOKEN }, maxRetries: 1 }), data = await response.json(), run = data.runs[0], receipt = JSON.parse(run.receipt);
    const [status, error, step, reason] = { "not-verified": ["completed", "", "unverified", "Jev could not verify this result."], leaning: ["needs_review", leanReason, "warning", leanReason], failed: ["failed", "Test provider disconnected.", "warning", leanReason] }[fixture];
    run.status = status; run.error = error;
    receipt.semanticReview = { status: "uncertain", coverage: "complete", probabilities: { addresses_request: fixture === "not-verified" ? .5 : .35, unsupported_completion: .15 }, detail: "Jev could not verify this result.", model: "fixture", ms: 1, inputHash: "fixture", usage: null };
    run.receipt = JSON.stringify(receipt);
    data.messages.find(message => message.role === "assistant").toolCalls = [{ id: "review-fixture", name: "review_answer", state: step, detail: reason }];
    await route.fulfill({ json: data });
  });
  const row = page.locator('[data-conversation-id="' + chat.id + '"] .sp-rail-item'), badge = page.locator(".sp-receipt > summary .sp-review-note");
  // 2026-11-12: Run details builds what is inside it (the badge's reason, the steps, the record) only while it is open
  // and releases it on collapse, so that a long run's thousands of rows are not kept in the page (app/RunReceiptView.tsx,
  // commit 5aecc14 of 2026-11-05). Closed, the reason is absent, not hidden: it is read in the open details. The
  // abstention has no banner to open them with, so its details are opened by their summary and closed again, and the
  // lean is still found closed below.
  const details = page.locator("details.sp-receipt").last(), reviewReason = details.locator(".sp-review-reason");
  const setDetails = async open => { if ((await details.getAttribute("open") !== null) !== open) await details.locator(":scope > summary").click(); };
  await row.click(); await badge.filter({ hasText: "Jev: not verified" }).waitFor();
  // An abstention is no warning: the badge, with Jev's reason first in the open details, is the only marker, and a
  // completed run has no Continue.
  await setDetails(true);
  assert.deepEqual([await badge.getAttribute("data-tone"), await reviewReason.textContent()], ["unverified", "No clear judgment on: Addresses your request. This is not a confirmed error or a verification pass."]);
  assert.deepEqual([await page.locator(".sp-run-outcome").count(), await page.locator(".sp-run-result .sp-continue").count()], [0, 0]);
  await setDetails(false);
  fixture = "leaning"; await row.click(); await page.locator('.sp-run-outcome[data-tone="warning"]').waitFor();
  assert.equal(await page.locator(".sp-run-outcome").count(), 1);
  await page.locator(".sp-run-outcome").getByText(leanReason, { exact: false }).waitFor();
  assert.deepEqual([await badge.innerText(), await badge.getAttribute("data-tone")], ["Jev: possible concern", "warning"]);
  assert.equal(await page.getByText("Failed", { exact: true }).count(), 0);
  assert.equal(await page.locator(".sp-receipt[open]").count(), 0);
  // 2026-12-19: the redesigned top bar names the chat after its working folder, at 14px (app/relay.css:70,
  // `.sp-topbar .sp-page-title`). The 12px pinned here until then was app/focusedChat.css:49, which the redesign removed.
  assert.equal(await page.locator(".sp-page-title").evaluate(node => getComputedStyle(node).fontSize), "14px");
  await shot("design-light.png");
  await page.getByRole("button", { name: "View details" }).click();
  // The badge's reason, once the banner's button has opened the details (2026-11-12, as above).
  assert.equal(await reviewReason.textContent(), "Leans toward a problem: Addresses your request (leaning Flagged). Check the answer before relying on it.");
  // The Jev step gives the run's reason; Run details does not repeat it as an error line.
  const reviewStep = page.locator(".sp-run-steps li").filter({ hasText: "Reviewing the answer with Jev" });
  assert.deepEqual([await reviewStep.getAttribute("data-state"), (await reviewStep.locator("small").first().textContent()).trim()], ["warning", leanReason]);
  assert.equal(await page.locator(".sp-run-error-detail").count(), 0);
  // This fixture's review leans toward a problem, so continuationBrief has something to hand the next run and the
  // button says so (lib/review/reviewPresentation.ts). "Continue task" is the label when there is no brief to carry.
  await page.getByRole("button", { name: "Continue and address the review", exact: true }).waitFor();
  await page.getByRole("button", { name: "Hide details" }).click();
  fixture = "failed"; await row.click(); await page.locator('.sp-run-outcome[data-tone="error"]').waitFor();
  assert.equal(await page.locator(".sp-run-outcome").count(), 1);
  assert.equal(await page.locator(".sp-error").count(), 0);
  // A real run error, unlike Jev's reason, is spelled out in Run details: once, under the banner's general message.
  await page.getByRole("button", { name: "View details" }).click();
  const runError = page.locator(".sp-receipt[open] .sp-run-error-detail");
  await runError.waitFor();
  assert.deepEqual([await runError.count(), (await runError.textContent()).trim(), await page.getByText("Technical detail: Test provider disconnected.", { exact: true }).count()], [1, "Technical detail: Test provider disconnected.", 1]);
  await page.getByRole("button", { name: "Hide details" }).click();
  fixture = "leaning"; await row.click(); await page.locator('.sp-run-outcome[data-tone="warning"]').waitFor();

  assert.equal(await page.locator(".sp-connected, .sp-tools").count(), 0);
  await input.fill("Draft stays here while I edit Settings.");
  // 2026-12-19: the model menu is used here, before Settings, with the draft already in the message box. Until the
  // redesign it was opened over the open Settings ("Opening the model picker while Settings is open remains possible");
  // Settings now owns the window and the top bar with the Model button is not shown under it (app/relay.css:103 for
  // .rs-settings, set by app/ResizableChatLayout.tsx:64), which is asserted below as the redesign's own
  // scripts/ui-local-model-connection.mjs asserts it: "The model picker belongs to chat."
  await page.getByRole("button", { name: "Model", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Choose model" });
  const groupNames = await picker.getByRole("group").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")));
  assert.equal(groupNames.at(-1), "Local (llama.cpp)");
  // The first connection that has models opens by itself (app/ModelPicker.tsx:131; scripts/ui-model-picker.mjs checks
  // the same): it lists the provider's two models and is collapsed by its own button.
  const firstGroup = picker.getByRole("group", { name: "Ollama · Local network", exact: true });
  assert.equal(await firstGroup.getByRole("option").count(), 2, "the first connection with models opens by itself");
  await firstGroup.getByRole("button", { name: "Collapse Ollama · Local network", exact: true }).click();
  // Collapsed groups list no models; the Reasoning select's own options are not model options.
  assert.equal(await picker.locator(".sp-model-options").getByRole("option").count(), 0);
  await picker.getByLabel("Search models").fill("grok");
  await saveAction(() => picker.getByRole("button", { name: "Pin xai/xai/grok-4.6 on NVIDIA Inference", exact: true }).click());
  await saveAction(() => picker.getByRole("button", { name: "Pin xai/xai/grok-4.6 on Ollama · Local network", exact: true }).click());
  assert.equal((await preferences()).pinnedModels.length, 2, "pins identify a connection and model together");
  assert.equal(await picker.locator(".sp-model-options").getByRole("option", { name: "xai/xai/grok-4.6", exact: true }).count(), 2,
    "search shows each pinned match once per connection");
  await picker.getByLabel("Search models").fill("");
  const pinnedModels = picker.getByRole("listbox", { name: "Pinned models", exact: true });
  assert.equal(await pinnedModels.getByRole("option").count(), 2);
  await shot("design-models.png");
  // With the search cleared the first connection is open again and shows this model with the same button, so the pin
  // is removed where it is listed as pinned.
  await saveAction(() => pinnedModels.getByRole("button", { name: "Unpin xai/xai/grok-4.6 on Ollama · Local network", exact: true }).click());
  await picker.getByLabel("Search models").press("Escape");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.locator(".sp-connection-heading").first().waitFor();
  assert.equal(await settings.locator(".sp-connection-editor").count(), 0);
  await settings.locator(".sp-connection-heading").first().click();
  await settings.getByLabel("Name", { exact: true }).fill("My local models");
  await settings.locator(".sp-connection-heading").nth(1).click();
  assert.equal(await settings.locator(".sp-connection-editor").count(), 1);
  await settings.locator(".sp-connection-heading").first().click();
  assert.equal(await settings.getByLabel("Name", { exact: true }).inputValue(), "My local models");
  assert.equal(await settings.getByLabel("Base URL", { exact: true }).isVisible(), false);
  assert.equal(await settings.getByRole("button", { name: "Save settings", exact: true }).isVisible(), true);
  await shot("design-settings.png");
  // The model menu belongs to the chat: while Settings is open its button is not shown (see above).
  assert.equal(await page.getByRole("button", { name: "Model", exact: true }).isVisible(), false);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await saveAction(() => settings.getByRole("button", { name: "Dark", exact: true }).click());
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  assert.match(await (await sessionFetch(env, url)).text(), /data-theme="dark"/, "the first HTML render already has the saved theme");
  // 2026-12-19: with unsaved edits the footer offers Save settings in place of Done (app/AgentSettings.tsx:601-603), so
  // Settings is left by its Close button, which asks about the unsaved connection name as Done did (requestClose, :194).
  await settings.getByRole("button", { name: "Close settings", exact: true }).click();
  await settings.getByRole("group", { name: "Unsaved changes", exact: true }).getByRole("button", { name: "Discard changes", exact: true }).click();
  assert.equal(await input.inputValue(), "Draft stays here while I edit Settings.");
  await input.fill(""); await shot("design-dark.png");
  await page.reload();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  assert.equal((await preferences()).pinnedModels.length, 1);
  await page.getByRole("button", { name: "Model", exact: true }).click();
  await picker.getByRole("listbox", { name: "Pinned models", exact: true }).getByRole("option").waitFor();
  await picker.getByRole("listbox", { name: "Pinned models", exact: true }).getByRole("option").click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await saveAction(() => settings.getByRole("button", { name: "System", exact: true }).click());
  // 2026-12-19: the redesign's theme colours are light-dark() pairs and System declares both schemes (app/interface.css:33,
  // `:root[data-theme="system"] { color-scheme: light dark; }`), where a media query used to switch color-scheme itself
  // to dark. The property now reads "light dark" under either system setting; what follows the system is the colour
  // the pairs resolve to. The page's background is --sp-surface (app/interface.css:42), light-dark(#fffefa, #222523)
  // (app/interface.css:5).
  const systemLook = () => page.locator("html").evaluate(node => { const style = getComputedStyle(node); return [style.colorScheme, style.backgroundColor]; });
  await page.emulateMedia({ colorScheme: "dark" });
  assert.deepEqual(await systemLook(), ["light dark", "rgb(34, 37, 35)"]);
  await page.emulateMedia({ colorScheme: "light" });
  assert.deepEqual(await systemLook(), ["light dark", "rgb(255, 254, 250)"]);
  await saveAction(() => settings.getByRole("button", { name: "Light", exact: true }).click());
  await settings.getByRole("button", { name: "Connections", exact: true }).click();
  await settings.locator(".sp-connection-heading").nth(1).click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 740));
  assert.ok(await settings.locator(".sp-settings-card").evaluate(node => node.scrollWidth <= node.clientWidth));
  await shot("design-narrow.png");
  assert.deepEqual(errors, []);
  console.log("Design: light/dark/system appearance, persisted pins per connection, collapsed settings with retained edits, hidden capability strip, outcome hierarchy (a Jev abstention only a badge with its reason in Run details, a lean one warning banner, a failure one error banner with its run error in Run details), draft preservation and narrow layout passed. App-only screenshots saved.");
} catch (error) {
  console.error({ error: String(error), errors }); throw error;
} finally {
  await stop(); await provider.close(); temp.cleanup();
}
