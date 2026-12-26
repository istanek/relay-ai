import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

/**
 * Regression for the 2.0 focused appearance: Light, Dark and Black use solid
 * surfaces, and System follows the OS. The older wallpaper remains a bundled
 * asset but is intentionally no longer painted behind the chat.
 *
 * The pinned colours follow the redesign of 3.3.0, which replaced the focused palette (it was in app/focusedChat.css)
 * by its own in app/interface.css: `:root` has --sp-pane-side: light-dark(#f1f0ea, #151715) and
 * --sp-bg: light-dark(#fcfbf7, #191b1a), `:root[data-theme="black"]` has --sp-pane-side: #080808 and --sp-bg: #000.
 * The sidebar paints --sp-pane-side (`.sp-body > .sp-sidebar`); the chat column, its panel and the top bar paint
 * --sp-bg through --sp-pane and --sp-panel (`.sp-main`, `.sp-panel`, `.sp-topbar`). System is `color-scheme: light dark`
 * there, so it takes the light or the dark half of the same values with the OS.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-light-wallpaper.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app;
const errors = [], output = join(root, "tests/.tmp/ui-light-wallpaper");
const ANSWER = "Here is what I can do in this workspace:\n\n- **Plan** multi-step tasks and hand parts to specialists.\n- **Work on files**: read, write and review code.\n- **Research** the web and cite sources.\n\n```js\nconsole.log(\"hello from Spark\");\n```";
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Wallpaper fixture" }, finish_reason: "stop" }] }));
  return reply(response, { content: ANSWER });
}, { metadata: true });
try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18094", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.waitFor();
  mkdirSync(output, { recursive: true });
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(350);
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };
  const choose = async theme => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Appearance", exact: true }).click();
    await page.getByRole("group", { name: "Color theme", exact: true }).getByRole("button", { name: theme, exact: true }).click();
    await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme.toLowerCase());
    await page.getByRole("button", { name: "Close settings", exact: true }).click();
  };
  const paint = () => page.evaluate(() => {
    const style = selector => getComputedStyle(document.querySelector(selector));
    return { shellImage: style(".sp-shell").backgroundImage, sidebar: style(".sp-sidebar").backgroundColor, main: style(".sp-main").backgroundColor, panel: style(".sp-panel").backgroundColor, topbar: style(".sp-topbar").backgroundColor };
  });
  const alpha = color => { const match = /rgba?\(([^)]+)\)/.exec(color); const parts = match ? match[1].split(/[\s,/]+/).filter(Boolean) : []; return parts.length === 4 ? Number(parts[3]) : 1; };
  const expectLight = (colors, label) => {
    assert.equal(colors.shellImage, "none", `${label}: the focused layout has no wallpaper`);
    for (const pane of ["sidebar", "main", "topbar"]) assert.equal(alpha(colors[pane]), 1, `${label}: the ${pane} is solid`);
    // #f1f0ea and #fcfbf7: the light halves of --sp-pane-side and --sp-bg (app/interface.css, `:root`).
    assert.deepEqual([colors.sidebar, colors.main, colors.panel], ["rgb(241, 240, 234)", "rgb(252, 251, 247)", "rgb(252, 251, 247)"], `${label}: the light palette`);
  };
  // Light: the retained asset still decodes, but the approved focused layout is solid.
  await choose("Light");
  const asset = await page.evaluate(async () => {
    const response = await fetch("/backgrounds/spark-light.webp");
    const image = new Image(); image.src = "/backgrounds/spark-light.webp"; await image.decode();
    return { status: response.status, type: response.headers.get("content-type"), width: image.naturalWidth, height: image.naturalHeight };
  });
  assert.equal(asset.status, 200); assert.equal(asset.type, "image/webp"); assert.deepEqual([asset.width, asset.height], [3840, 2160]);
  const light = await paint(); expectLight(light, "light");
  const composer = page.locator(".sp-panel .sp-composer");
  const composerPaint = () => composer.evaluate(el => {
    const channel = color => Number(color.match(/\d+/)[0]);
    const style = getComputedStyle(el);
    return { surface: channel(style.backgroundColor), finish: style.backgroundImage, radius: style.borderRadius,
      placeholder: channel(getComputedStyle(el.querySelector("textarea"), "::placeholder").color) };
  });
  const lightField = await composerPaint();
  assert.ok(lightField.surface > lightField.placeholder, "light welcome composer has dark text");
  await choose("Gradient");
  const background = () => page.locator(".sp-panel").evaluate(panel => getComputedStyle(panel).backgroundImage);
  const welcomeGradient = await background();
  assert.match(welcomeGradient, /radial-gradient/);
  const darkField = await composerPaint();
  assert.ok(darkField.surface < darkField.placeholder, "gradient welcome composer has light text");
  await choose("Light");
  await capture("light-empty.png");
  await box.fill("What can you do?");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("hello from Spark", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  assert.deepEqual(await composerPaint(), lightField, "composer keeps its floating surface after sending");
  assert.match(await composer.evaluate(el => getComputedStyle(el).boxShadow), /inset/, "composer retains its raised edge");
  const stream = await page.locator(".sp-stream").boundingBox();
  assert.ok(stream.y + stream.height <= (await composer.boundingBox()).y, "conversation stays above the composer");
  await capture("light-chat.png");
  // System follows the OS while retaining the focused layout.
  await page.emulateMedia({ colorScheme: "light" });
  await choose("System");
  await page.waitForFunction(() => matchMedia("(prefers-color-scheme: light)").matches);
  expectLight(await paint(), "system on a light OS");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const systemDark = await paint();
  assert.equal(systemDark.shellImage, "none", "system on a dark OS has no wallpaper");
  // Dark and Black are unchanged: no wallpaper, solid panes in their own colours.
  await choose("Dark");
  const dark = await paint();
  assert.equal(dark.shellImage, "none");
  // #151715 and #191b1a: the dark halves of --sp-pane-side and --sp-bg (app/interface.css, `:root`).
  assert.deepEqual([dark.sidebar, dark.main, dark.panel, dark.topbar], ["rgb(21, 23, 21)", "rgb(25, 27, 26)", "rgb(25, 27, 26)", "rgb(25, 27, 26)"], "dark has its own solid colours");
  assert.deepEqual(systemDark, dark, "System-dark and explicit Dark paint the same surfaces");
  await capture("dark-chat.png");
  await choose("Gradient");
  assert.deepEqual(await composerPaint(), darkField, "gradient chat retains the welcome composer's finish");
  assert.equal(await background(), welcomeGradient, "the gradient stays the same from new chat to conversation");
  assert.equal(await page.locator(".sp-stream").evaluate(stream => getComputedStyle(stream).backgroundColor), "rgba(0, 0, 0, 0)");
  await capture("gradient-chat.png");
  await page.reload(); await box.waitFor();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "gradient");
  assert.match(await background(), /radial-gradient/);
  await choose("Black");
  assert.equal(await background(), "none", "returning to Black removes the gradient");
  const black = await paint();
  assert.equal(black.shellImage, "none");
  // #080808 and #000: --sp-pane-side and --sp-bg of `:root[data-theme="black"]` (app/interface.css).
  assert.deepEqual([black.sidebar, black.main, black.panel], ["rgb(8, 8, 8)", "rgb(0, 0, 0)", "rgb(0, 0, 0)"], "black separates the sidebar from the black canvas");
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ asset, light, systemDark: systemDark.shellImage, dark, black, errors }, null, 2));
  console.log(`Focused theme UI passed: Light, Dark and Black have their solid palettes; System follows the OS; the retained ${asset.width}x${asset.height} asset decodes without being painted.`);
} finally {
  await app?.close().catch(() => {});
  await provider.close?.();
  temp.cleanup();
}
