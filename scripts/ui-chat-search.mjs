import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { activeBot } from "./bot-menu-driver.mjs";

// Real search/navigation against disposable history. No user profile or model calls.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-chat-search"), errors = [];
mkdirSync(output, { recursive: true });
let app, server, log = "", releaseSlow;
const provider = await fakeProvider((_body, response, _n, request) => {
  assert.equal(request.method, "GET", "Searching history must not invoke inference");
  response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
}, { metadata: true });
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env }, token = randomBytes(32).toString("hex");
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  Object.assign(env, {
    SPARK_DEFAULT_TEAM: "presets", NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_HTTP_TOKEN: token, SPARK_HTTP_ORIGIN: base,
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test",
    LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "test-model", LLAMA_MODEL_DIRS: join(temp.path, "no-models"),
  });
  // Use the same schema and snapshots as persisted chats, without generating runs.
  const seed = `
    import { db, createConversation, addMessage, deleteConversation } from ${JSON.stringify(pathToFileURL(join(root, "lib/storage/db.ts")).href)};
    import { bots } from ${JSON.stringify(pathToFileURL(join(root, "lib/team/bots.ts")).href)};
    const profiles = bots(), snapshot = id => JSON.stringify(profiles.find(bot => bot.id === id));
    const title = createConversation("Nebula project overview", "spark");
    addMessage(title.id, "user", "Keep these planning notes.");
    addMessage(title.id, "assistant", "These are the saved planning notes.", { botSnapshot: snapshot("spark") });
    const research = createConversation("Archive of telescope observations", "researcher");
    addMessage(research.id, "assistant", "hidden-only-token private preamble");
    let answer, prompt;
    for (let index = 0; index < 28; index++) {
      const question = addMessage(research.id, "user", index === 3 ? "Vysvětli příliš žluťoučký vzorek." : "Observation request number " + index);
      const reply = addMessage(research.id, "assistant", index === 3 ? "Nebula constellationneedle: the archived result is safe text <img src=x onerror=alert(1)> and includes its original evidence." : "Observation " + index + ": " + "Saved text for scrolling through this archive. ".repeat(8), { botSnapshot: snapshot("researcher") });
      if (index === 3) {
        answer = reply.id; prompt = question.id;
        addMessage(research.id, "assistant", "The observation has been summarized.", { botSnapshot: snapshot("researcher") });
      }
    }
    addMessage(research.id, "assistant", "hidden-only-token withdrawn response", { state: "rejected", botSnapshot: snapshot("researcher") });
    addMessage(research.id, "tool", "hidden-only-token tool output");
    addMessage(research.id, "assistant", "Public closing note.", { reasoning: "hidden-only-token private reasoning", botSnapshot: snapshot("researcher") });
    const deleted = createConversation("Nebula removed archive", "coder");
    addMessage(deleted.id, "user", "Nebula deletionneedle"); deleteConversation(deleted.id);
    const removable = createConversation("Disposable click result", "coder");
    addMessage(removable.id, "user", "vanishingneedle");
    console.log(JSON.stringify({ title: title.id, research: research.id, answer, prompt, removable: removable.id, names: Object.fromEntries(profiles.map(bot => [bot.id, bot.name])) }));
    db().close();
  `;
  const fixtures = JSON.parse(execFileSync(process.execPath, ["--experimental-strip-types", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, "--input-type=module", "-e", seed], { cwd: temp.path, env, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  const authenticatedFetch = (path, init = {}) => globalThis.fetch(base + path, { ...init, headers: { ...init.headers, "x-spark-desktop-session": token } });
  const build = buildDirectory(root, ".next-handoff");
  server = spawn(process.execPath, [join(root, build, "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", data => log += data); server.stderr.on("data", data => log += data);
  let ready = false;
  for (let index = 0; index < 150; index++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await authenticatedFetch("/")).ok) { ready = true; break; } } catch { /* Startup. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "Isolated production server must start");
  const theme = await authenticatedFetch("/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) });
  assert.ok(theme.ok, "Use the user's usual dark theme for visual checks");
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  const page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  const searchButton = page.getByRole("button", { name: "Search chats", exact: true });
  const dialog = page.getByRole("dialog", { name: "Search chats", exact: true });
  const input = dialog.getByRole("searchbox", { name: "Search all chats", exact: true });
  const results = dialog.locator("[data-search-result]");
  const chatRow = id => page.getByRole("navigation", { name: "Chats", exact: true }).locator(`[data-conversation-id="${id}"]`);
  const capture = async name => {
    // A hidden Electron surface can retain its previous compositor frame until captured.
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
    await page.waitForTimeout(150);
    const value = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(value, "base64"));
  };
  const search = async (query, count) => {
    const response = page.waitForResponse(response => {
      const url = new URL(response.url()); return url.pathname === "/api/conversations" && url.searchParams.get("search") === query;
    });
    await input.fill(query);
    assert.ok((await response).ok(), "Saved chat search must succeed");
    await page.waitForFunction(({ query, count }) => {
      const input = document.querySelector('dialog input[type="search"]');
      const list = document.querySelector('dialog [aria-busy]');
      return input?.value === query && list?.getAttribute("aria-busy") === "false" && document.querySelectorAll("dialog [data-search-result]").length === count;
    }, { query, count });
  };
  const assertTarget = async messageId => {
    const target = page.locator(`[data-message-id="${messageId}"][data-search-match="true"]`);
    await target.waitFor();
    await page.waitForFunction(id => {
      const node = document.querySelector(`[data-message-id="${id}"][data-search-match="true"]`);
      if (!node || document.activeElement !== node) return false;
      const box = node.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight && box.width > 0;
    }, messageId);
    // 2026-11-12: this read aria-pressed of the bot's button in the "Bots" bar. Release 2.0.0 (c88b31e of 2026-10-14)
    // replaced that always-present bar with the header's bot menu (app/BotMenu.tsx): the "Bots" list is mounted only
    // while the menu is open, and the header button "Choose bot: <name>" names the active bot, from the same value the
    // list's aria-pressed is computed from (scripts/bot-menu-driver.mjs). The active bot is read there, without
    // opening the menu, so the focus this function has just checked stays on the matched message.
    assert.equal(await activeBot(page, fixtures.names.researcher).count(), 1, "The matched message's bot is the active bot");
    // 2026-11-12: counted over the whole page until the header's activity button began to carry the open chat's id as
    // well (e95f575 of 2026-10-29), which made it two; that button was removed on 2026-12-11. What is checked is the
    // chat list: the opened chat is listed once in the sidebar of the bot now active.
    assert.equal(await chatRow(fixtures.research).count(), 1);
    const selected = page.locator("#conversation-sidebar [aria-current=page]");
    assert.equal(await selected.count(), 1, "the current conversation is the sidebar's only selection");
    assert.equal(await selected.evaluate(node => node.closest("[data-conversation-id]")?.dataset.conversationId), fixtures.research);
  };
  // 2026-11-12: the page is rendered on the server, so "Search chats" is on screen before its click handler is attached,
  // and on a loaded machine the click below came first and opened nothing (the group run of 2026-11-12: no dialog in
  // 20 s; run alone, the check passed this line). The chat list is loaded by the page's own code (loadConversations in
  // app/page.tsx), so the seeded chat in the sidebar says the page is ready for input.
  await chatRow(fixtures.title).waitFor();
  assert.equal(await page.locator("#conversation-sidebar .sp-new-chat").getAttribute("aria-current"), "page");
  await searchButton.click(); await dialog.waitFor();
  assert.equal(await input.evaluate(node => node === document.activeElement), true, "Opening search focuses its input");
  await search("Nebula", 2);
  assert.ok((await results.allTextContents()).some(text => text.includes(fixtures.names.spark) && text.includes("project overview")));
  assert.ok((await results.allTextContents()).some(text => text.includes(fixtures.names.researcher) && text.includes("constellationneedle")));
  assert.equal(await dialog.locator("img").count(), 0, "Saved text is never rendered as HTML in search results");
  await capture("global-results.png");
  await results.filter({ hasText: "Nebula project overview" }).click();
  await dialog.waitFor({ state: "hidden" });
  const draft = "Keep this unsent planning draft while I inspect another bot's archived answer.";
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(draft);
  await searchButton.click(); await search("constellationneedle", 1);
  await results.filter({ hasText: "constellationneedle" }).click();
  await dialog.waitFor({ state: "hidden" }); await assertTarget(fixtures.answer);
  assert.equal(await page.locator(`[data-message-id="${fixtures.answer}"]`).evaluate(node => node.closest("details")?.open), true, "A matching intermediate answer expands its Run activity history");
  await capture("matched-response.png");
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "", "The original draft must not move into another bot's chat");
  await searchButton.click(); await search("Nebula project overview", 1);
  await results.first().click(); await dialog.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), draft, "Returning through a title search restores the original unsent draft");
  assert.equal(await activeBot(page, fixtures.names.spark).count(), 1, "Returning through a title search makes the chat's bot active again"); // 2026-11-12: the header's bot button, as in assertTarget.

  await page.keyboard.press("Control+k"); await dialog.waitFor();
  await search("prilis zlutoucky", 1);
  await input.press("ArrowDown");
  assert.equal(await results.first().evaluate(node => node === document.activeElement), true, "Keyboard can reach a search result");
  await page.keyboard.press("Enter"); await dialog.waitFor({ state: "hidden" }); await assertTarget(fixtures.prompt);

  await searchButton.click(); await search("hidden-only-token", 0);
  await dialog.getByText("No chats found.", { exact: true }).waitFor();
  await search("deletionneedle", 0); // Deleted records must not come back via search.
  await input.fill(""); await dialog.getByText("Type at least two characters.", { exact: true }).waitFor();
  assert.equal(await results.count(), 0, "Clearing the query clears prior results");
  await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" });
  assert.equal(await searchButton.evaluate(node => node === document.activeElement), true, "Escape restores the search opener");

  // A slow earlier request cannot replace a newer query's results.
  await searchButton.click();
  let markSlowStarted, markSlowFinished;
  const bounded = async promise => {
    let timer;
    try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out checking an obsolete search request")), 20000); })]); }
    finally { clearTimeout(timer); }
  };
  const slowStarted = new Promise(resolve => markSlowStarted = resolve);
  const slowFinished = new Promise(resolve => markSlowFinished = resolve);
  const slowGate = new Promise(resolve => releaseSlow = resolve);
  await page.route(url => url.pathname === "/api/conversations" && url.searchParams.get("search") === "Nebula", async route => {
    const response = await authenticatedFetch("/api/conversations?search=Nebula&limit=40"), body = await response.text();
    markSlowStarted(); await slowGate;
    try { await route.fulfill({ status: response.status, contentType: "application/json", body }); } catch { /* Aborted obsolete request. */ }
    finally { markSlowFinished(); }
  });
  await input.fill("Nebula"); await bounded(slowStarted);
  await search("constellationneedle", 1);
  releaseSlow(); await bounded(slowFinished); await page.waitForTimeout(100);
  assert.equal(await results.count(), 1); assert.match(await results.first().innerText(), /constellationneedle/);
  assert.equal(await input.inputValue(), "constellationneedle");
  await page.unrouteAll({ behavior: "wait" });

  // A match deleted after listing reports a recoverable error; it is not recreated.
  await search("vanishingneedle", 1);
  const removed = await authenticatedFetch(`/api/conversations/${fixtures.removable}`, { method: "DELETE" });
  assert.ok(removed.ok);
  await results.first().click(); await dialog.getByRole("alert").waitFor();
  assert.match(await dialog.getByRole("alert").innerText(), /deleted|no longer|could not open/i);
  await search("vanishingneedle missing", 0); await search("vanishingneedle", 0);
  assert.equal((await authenticatedFetch(`/api/conversations/${fixtures.removable}`)).status, 404);
  await dialog.getByRole("button", { name: "Close search", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ passed: true, buildDirectory: build, isolatedData: true, inferenceRequests: false,
    checks: ["global title and public message matches across bots", "literal HTML stays text", "assistant and user target focus and scroll", "unsent draft survives cross-bot search and title return", "accent-insensitive search", "keyboard open/select/close", "deleted/private/rejected content excluded", "clear and empty state", "late response ignored", "deleted result fails without recreation"] }, null, 2));
  console.log(`PASS: Global chat search across bots, title/message results, matched message scrolling, keyboard controls, stale requests and deleted/private content. Isolated data only. Screenshots: ${output}`);
} catch (error) {
  console.error(log.slice(-4000));
  if (app) { const page = await app.firstWindow(); console.error((await page.locator("body").innerText()).slice(-6000)); console.error(errors); }
  throw error;
} finally {
  releaseSlow?.();
  if (app) await app.close();
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); temp.cleanup();
}
