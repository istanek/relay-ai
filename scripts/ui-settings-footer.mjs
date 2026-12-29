import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

// Settings keeps its footer (Save settings / Done) in view in every section and window. The card has two rows: the
// section list and the content scroll inside the first, the footer is the second. Above 820 px wide and below about
// 730 px tall the list of 13 sections used to set the card's only row, so the footer fell below the window, where the
// view clips it and no mouse can scroll (1024x600, 1280x680).
// Every section at 1024x600, 1280x680 and 1440x900 in light and dark; in light also 1024x800 (the narrower padding in
// a tall window) and the stacked narrow layout at 800x600 and the app's smallest 720x520: the footer's buttons are in
// view and take the click, the list reaches its last section by scrolling inside the card with whole focus rings, the
// content ends above the footer, and neither the page nor the clipped view scrolls. Done and Save settings are
// clicked with the mouse at 1024x600. App-only captures.
// geometry.json records where everything sits. SPARK_SETTINGS_BASELINE=<a geometry.json from an earlier build> also
// checks that nothing else moved: everything where that build's footer fitted, elsewhere all but the footer row.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-settings-footer"); mkdirSync(output, { recursive: true });
const wide = [[1024, 600], [1280, 680], [1440, 900]], lightOnly = [[1024, 800], [800, 600], [720, 520]];
let app, server, page, log = "", captures = 0;
const errors = [], problems = [], geometry = {};
const provider = await fakeProvider((_body, response, _n, request) => { assert.equal(request.method, "GET", "This check must not run inference"); response.end(JSON.stringify({ data: [{ id: "test-model" }] })); }, { metadata: true });
async function capture(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, name), Buffer.from(png, "base64")); captures++;
}
const resize = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
  await page.waitForFunction(([w, h]) => Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1, [width, height]); await page.waitForTimeout(150);
};
const slug = label => label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// Where the shell's parts sit (relative to the card) and what keeps the footer or a section out of reach.
const measure = () => page.evaluate(() => {
  const view = document.querySelector(".sp-settings-view"), card = view.querySelector(".sp-settings-card");
  const chooser = card.querySelector("select[aria-label='Settings section']");
  const list = chooser.getClientRects().length ? chooser : card.querySelector(".relay-nav-list");
  // The card's own footer (sections can hold footers of their own); an earlier build, measured for a baseline, kept it in the content.
  const footer = card.querySelector(":scope > footer, :scope > .sp-settings-content > footer"), body = card.querySelector(".sp-settings-body") ?? card.querySelector(".sp-settings-content > p:last-of-type");
  const found = [];
  // The view clips (overflow hidden), so a mouse cannot scroll it. Clicking a section scrolls whatever holds its button,
  // as the wheel over the list would: the list may scroll, the view must never have to.
  if (view.scrollTop > 0.5 || view.scrollLeft > 0.5) found.push(`the clipped view had to scroll ${Math.round(view.scrollTop)} px to reach the section`);
  view.scrollTop = 0; view.scrollLeft = 0;
  const listScroll = list.scrollTop; list.scrollTop = 0;
  const origin = card.getBoundingClientRect(), round = value => Math.round(value * 2) / 2;
  const rect = node => { if (!node) return null; const r = node.getBoundingClientRect(); return [r.left - origin.left, r.top - origin.top, r.width, r.height].map(round); };
  const sections = list === chooser ? [chooser] : [...list.querySelectorAll("button")], actions = [...footer.querySelectorAll("button")];
  const shape = { card: [origin.left, origin.top, origin.width, origin.height].map(round), list: rect(list), scrollbar: round(list.offsetWidth - list.clientWidth), sections: sections.map(rect),
    title: rect(card.querySelector(".sp-settings-content > header h2")), close: rect(card.querySelector(".sp-settings-content > header button")),
    body: rect(body), footer: rect(footer), note: rect(footer.querySelector("span")), actions: actions.map(rect) };
  const shown = view.getBoundingClientRect(), bottom = Math.min(innerHeight, shown.bottom), right = Math.min(innerWidth, shown.right);
  const takesClick = node => { const r = node.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return x >= 0 && y >= 0 && x <= right && y <= bottom && node.contains(document.elementFromPoint(x, y)); };
  const edge = footer.getBoundingClientRect();
  if (edge.bottom > bottom + 0.5) found.push(`the footer ends ${Math.round(edge.bottom - bottom)} px below the window`);
  for (const action of actions) if (!takesClick(action)) found.push(`"${action.textContent.trim()}" does not take a click`);
  if (body && body.getBoundingClientRect().bottom > edge.top + 0.5) found.push("the content runs under the footer");
  if (list.getBoundingClientRect().bottom > bottom + 0.5) found.push(`the section list ends ${Math.round(list.getBoundingClientRect().bottom - bottom)} px below the window`);
  if (list.scrollWidth > list.clientWidth + 1) found.push("the section list scrolls sideways");
  // Every section is reachable: scrolled to its end, the list shows its last section whole, under the mouse.
  list.scrollTop = list.scrollHeight;
  const last = sections.at(-1), end = Math.min(list.getBoundingClientRect().bottom, bottom);
  if (last.getBoundingClientRect().bottom > end + 0.5 || !takesClick(last)) found.push(`the last section, ${last.textContent}, cannot be brought into view`);
  if (document.documentElement.scrollHeight > innerHeight + 1 || document.documentElement.scrollWidth > innerWidth + 1) found.push("the page itself scrolls");
  list.scrollTop = listScroll;
  const visible = body ? Math.round(Math.min(body.getBoundingClientRect().bottom, bottom) - body.getBoundingClientRect().top) : 0;
  return { shape, found, visible };
});
// Each section focused as from the keyboard, which scrolls the list just enough: no scrolling box may cut its ring.
const listRings = () => page.evaluate(() => {
  const list = document.querySelector(".sp-settings-card .relay-nav-list"), cut = [];
  for (const node of list.querySelectorAll("button")) {
    node.focus();
    const style = getComputedStyle(node);
    if (!node.matches(":focus-visible") || style.outlineStyle === "none") { cut.push(`${node.textContent}: no ring`); continue; }
    const grow = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth), r = node.getBoundingClientRect();
    for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const p = getComputedStyle(parent);
      if (p.overflowX === "visible" && p.overflowY === "visible") continue;
      const box = parent.getBoundingClientRect(), left = box.left + parent.clientLeft, top = box.top + parent.clientTop;
      const sides = { left: left - (r.left - grow), right: r.right + grow - (left + parent.clientWidth), top: top - (r.top - grow), bottom: r.bottom + grow - (top + parent.clientHeight) };
      for (const [side, amount] of Object.entries(sides)) if (amount > 0.5) cut.push(`${node.textContent}: ${side} ${amount.toFixed(1)} px by ${parent.className || parent.tagName}`);
    }
  }
  list.scrollTop = 0; document.querySelector(".sp-settings-view").scrollTop = 0;
  return cut;
});
// A user's click: at the button's centre as it is on screen, without anything scrolling it into view first.
async function mouseClick(locator) {
  const box = await locator.boundingBox(), size = await page.evaluate(() => [innerWidth, innerHeight]);
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size[0] && box.y + box.height <= size[1], `${await locator.innerText()} is in the window: ${JSON.stringify(box)}`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "test-model", LLAMA_MODEL_DIRS: join(temp.path, "no-models") });
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next-preview"), "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let i = 0; i < 150; i++) { if (server.exitCode !== null) throw new Error(log); try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ } await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.ok(ready); delete env.ELECTRON_RUN_AS_NODE;
  await sessionFetch(env, base + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "light" }) });
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Local models asks for recommendations; no catalog or Hugging Face request leaves this machine.
  await page.route("**/api/model-recommendations*", route => route.fulfill({ status: 503, json: { error: "Catalog disabled in this isolated layout check." } }));
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".sp-model-current strong")?.textContent === "test-model");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true }), list = settings.getByRole("navigation", { name: "Settings sections", exact: true });
  const footer = settings.locator(".sp-settings-card > footer");
  await settings.locator("fieldset.sp-settings-body").waitFor();
  const chooser = list.getByRole("combobox", { name: "Settings section", exact: true });
  const labels = await list.locator(".relay-nav-list button").allInnerTexts();
  // Pairing from the desktop adds a dedicated Telegram page. Keep all earlier pages reachable too.
  assert.deepEqual(labels, [
    "Connections", "Local models", "Image generator", "Voice", "Search",
    "Agent", "Answer checks", "Identity & memory", "Skills",
    "Google Workspace", "MCP servers", "Telegram", "Obsidian",
    "Appearance", "Import & export", "Backup & restore", "Diagnostics", "About",
  ], "The grouped navigation contains every settings page");
  assert.deepEqual(await list.locator("select option").allTextContents(), labels, "The compact section picker reaches the same pages");
  const smallest = {};
  for (const theme of ["light", "dark"]) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    for (const [width, height] of theme === "light" ? [...wide, ...lightOnly] : wide) {
      await resize(width, height);
      for (const label of labels) {
        if (width <= 860) await chooser.selectOption({ label });
        else await list.getByRole("button", { name: label, exact: true }).click();
        await settings.getByRole("heading", { name: label, level: 2, exact: true }).waitFor();
        // Sections that read their data show it before the capture (bounded: a slow route is not this check's subject).
        await page.waitForFunction(() => !/Loading|Checking the local server/.test(document.querySelector(".sp-settings-content")?.innerText ?? ""), null, { timeout: 3000 }).catch(() => {});
        const key = `${theme} ${width}x${height} ${label}`, result = await measure();
        geometry[key] = result.shape; for (const message of result.found) problems.push({ key, message });
        smallest[`${width}x${height}`] = Math.min(smallest[`${width}x${height}`] ?? Infinity, result.visible);
        await capture(`${slug(label)}-${theme}-${width}x${height}.png`);
      }
      if (theme === "light" && width > 860) {
        await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab");
        for (const message of await listRings()) problems.push({ key: `${theme} ${width}x${height} focus`, message });
      }
    }
  }
  console.log(`Sections: ${labels.length} in ${Object.keys(geometry).length} layouts measured; the content shows at least ${Object.entries(smallest).map(([size, px]) => `${px} px at ${size}`).join(", ")}.`);

  // The mouse reaches the footer in the smallest wide window: Save settings keeps the current editor open and Done closes it.
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await resize(1024, 600);
  await list.getByRole("button", { name: "Local models", exact: true }).click();
  await mouseClick(footer.getByRole("button", { name: "Done", exact: true }));
  await settings.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settings.locator("fieldset.sp-settings-body").waitFor();
  assert.equal(await settings.getByRole("heading", { level: 2 }).innerText(), "Connections");
  await settings.getByRole("region", { name: "Fixture provider", exact: true }).locator(".sp-connection-heading").click();
  await settings.getByRole("textbox", { name: "Name", exact: true }).fill("Updated fixture");
  const saved = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
  await mouseClick(footer.getByRole("button", { name: "Save settings", exact: true }));
  assert.equal((await saved).status(), 200);
  const done = footer.getByRole("button", { name: "Done", exact: true });
  await done.waitFor();
  await settings.getByRole("region", { name: "Updated fixture", exact: true }).waitFor();
  await mouseClick(done);
  await settings.waitFor({ state: "detached" });
  console.log("Mouse: Done on Local models and Save settings on Connections at 1024x600 passed.");

  writeFileSync(join(output, "geometry.json"), JSON.stringify({ geometry, problems }, null, 1));
  if (process.env.SPARK_SETTINGS_BASELINE) {
    const before = JSON.parse(readFileSync(process.env.SPARK_SETTINGS_BASELINE, "utf8")), broken = new Set(before.problems.map(problem => problem.key));
    let compared = 0;
    for (const [key, now] of Object.entries(geometry)) {
      const old = before.geometry[key]; if (!old) continue;
      compared++;
      // Where the footer fitted, everything sits where it sat. Elsewhere only the footer row may move up and the content
      // get shorter. The list's own box is left out (it gains room for focus rings around its sections), and a list that
      // scrolls shows its scrollbar, so its sections are that much narrower; their places and heights stay.
      const fitted = !broken.has(key), widen = (box, shape) => box && [box[0], box[1], box[2] + (shape.scrollbar ?? 0), box[3]];
      const kept = { card: [0, 1, 2, 3], title: [0, 1, 2, 3], close: [0, 1, 2, 3], section: [0, 1, 2, 3], body: [0, 1, 2], footer: [0, 2], note: [0, 2], action: [0, 2] };
      const pairs = [["card", now.card, old.card], ["title", now.title, old.title], ["close", now.close, old.close], ["body", now.body, old.body], ["footer", now.footer, old.footer], ["note", now.note, old.note],
        ...now.sections.map((box, index) => [`section ${index + 1}`, widen(box, now), widen(old.sections[index], old)]), ...now.actions.map((box, index) => [`action ${index + 1}`, box, old.actions[index]])];
      for (const [name, a, b] of pairs) {
        if (!a || !b) { if (a !== b) problems.push({ key, message: `${name} appeared or vanished` }); continue; }
        for (const index of fitted ? [0, 1, 2, 3] : kept[name.split(" ")[0]]) if (Math.abs(a[index] - b[index]) > 1) problems.push({ key, message: `${name} moved: ${JSON.stringify(b)} -> ${JSON.stringify(a)}` });
      }
    }
    assert.ok(compared > 0, "the baseline names the same layouts");
    console.log(`Baseline: ${compared} layouts compared with ${process.env.SPARK_SETTINGS_BASELINE}.`);
  }
  assert.deepEqual(problems.map(problem => `${problem.key}: ${problem.message}`), [], "Settings keeps its footer and sections in reach");
  assert.deepEqual(errors, []);
  console.log(`PASS: Settings footer in view and clickable in all ${labels.length} sections at 1024x600, 1280x680, 1440x900 (light and dark), 1024x800, 800x600 and 720x520; the section list scrolls inside the card with whole focus rings; ${captures} app-only captures in tests/.tmp/ui-settings-footer. No inference.`);
} catch (error) {
  writeFileSync(join(output, "geometry.json"), JSON.stringify({ geometry, problems }, null, 1));
  console.error(log.slice(-2000)); if (page) { await capture("failure.png").catch(() => {}); console.error((await page.locator("body").innerText().catch(() => "")).slice(-3000)); }
  throw error;
}
finally { if (app) await app.close(); if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; } await provider.close(); temp.cleanup(); }
