import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tempWorkspace } from "../tests/helpers.mjs";

// The window that reports a failed start, in the real main.js: an isolated copy whose server throws while it loads.
// Its page runs no script. Try again and Copy details are links, and the main process acts when the page is about to
// go to one (electron/start-failure.js); as links to about:blank they did nothing and blanked the page. The relaunch,
// the quit and the clipboard are spied on in the main process: the check starts no second app and never reads or
// changes the user's clipboard. No app or profile configuration is copied.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-start-failure"), version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
mkdirSync(output, { recursive: true });
const message = "Fixture: the server <could> not start & says why";
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let app;
try {
  const fixture = join(temp.path, "relay");
  mkdirSync(fixture, { recursive: true });
  cpSync(join(root, "electron"), join(fixture, "electron"), { recursive: true });
  mkdirSync(join(fixture, "build"));
  for (const name of ["icon.png", "icon.ico", "fixer-icon.png", "fixer-icon.ico"]) cpSync(join(root, "build", name), join(fixture, "build", name));
  writeFileSync(join(fixture, "package.json"), JSON.stringify({ name: "isolated-start-failure-fixture", version, type: "module", main: "launch.mjs" }));
  const standalone = join(fixture, ".next/standalone"); mkdirSync(standalone, { recursive: true });
  writeFileSync(join(standalone, "server.js"), `throw new Error(${JSON.stringify(message)});\n`);
  // What differs from the environment the app was launched with, at the moment of each call: a restart must begin with
  // exactly that environment (electron/launch-environment.js), and the app that asked for it keeps its own afterwards.
  writeFileSync(join(fixture, "launch.mjs"), `
    import { app, clipboard } from "electron";
    const launched = { ...process.env }, proof = globalThis.__failureProof = { relaunches: [], quits: [], copied: [], refuse: false };
    const changed = () => Object.keys({ ...launched, ...process.env }).filter(name => process.env[name] !== launched[name]).sort();
    globalThis.__failureQuit = app.quit.bind(app);
    app.relaunch = () => { proof.relaunches.push(changed()); };
    app.quit = () => { proof.quits.push(changed()); };
    clipboard.writeText = text => { proof.copied.push(text); return proof.refuse ? Promise.reject(new Error("Fixture clipboard failure")) : Promise.resolve(); };
    await import("./electron/main.js");
  `);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:SPARK_|LLM_|TYPESAFE_|SEARCH_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|LLAMA_|OLLAMA_|AGENT_|GOOGLE_|MCP_|HF_|HUGGING|NEXT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
  Object.assign(env, { SPARK_CHAT_PROFILE: join(fixture, "profile"), SPARK_CHAT_DB: join(fixture, "profile/test.db"), SPARK_CHAT_CONFIG_FILE: join(fixture, "profile/config.env") });
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [fixture], cwd: fixture, env, timeout: 30000 });

  // The splash is a window too: the failure window is the one whose heading says so.
  let page = null;
  for (let index = 0; index < 300 && !page; index++) {
    for (const candidate of app.windows()) {
      const heading = await candidate.locator("h1").first().textContent({ timeout: 500 }).catch(() => "");
      if (/could not start$/.test(heading ?? "")) page = candidate;
    }
    if (!page) await pause(100);
  }
  assert.ok(page, "A failed start opens the window that says so");
  const proof = () => app.evaluate(() => globalThis.__failureProof);
  const retry = page.getByRole("link", { name: "Try again", exact: true }), copy = page.getByRole("link", { name: "Copy details", exact: true });
  assert.equal(await page.locator("script").count(), 0, "The page runs no script");
  assert.match(await page.locator("meta[http-equiv='Content-Security-Policy']").getAttribute("content"), /^default-src 'none'/);
  assert.equal(await page.getByRole("status").textContent(), "");
  assert.deepEqual([await retry.getAttribute("href"), await copy.getAttribute("href")], ["relay-failure:retry", "relay-failure:copy"]);
  const centre = async link => { const box = await link.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
  const at = { retry: await centre(retry), copy: await centre(copy) };
  await page.screenshot({ path: join(output, "failure.png") });
  // The main process prevents every navigation a link starts, and the driver then goes on waiting for it to finish: from
  // the first press on, the page is read and focused through the debugger, and pressed with real pointer and key input.
  const read = () => page.evaluate(() => ({ heading: document.querySelector("h1").textContent, details: document.querySelector("pre").textContent,
    status: document.querySelector("[role=status]").textContent, address: location.href.slice(0, 15) }));
  const says = status => page.waitForFunction(expected => document.querySelector("[role=status]").textContent === expected, status);
  const focus = address => page.evaluate(href => document.querySelector(`a[href="${href}"]`).focus(), address);
  const shown = { heading: "Relay AI could not start", details: message, address: "data:text/html;" };
  assert.deepEqual(await read(), { ...shown, status: "" }, "The window names the app and gives the error as plain text");

  // Copy details by pointer: the text reaches the clipboard boundary, the page says so and keeps what it showed.
  await page.mouse.click(...at.copy);
  await says("Details copied");
  assert.deepEqual((await proof()).copied, [`Relay AI ${version}\n${message}`]);
  assert.deepEqual(await read(), { ...shown, status: "Details copied" }, "Copy details leaves the page as it was");
  // By keyboard, and a clipboard that refuses is said, not swallowed.
  await app.evaluate(() => { globalThis.__failureProof.refuse = true; });
  await focus("relay-failure:copy"); await page.keyboard.press("Enter");
  await says("Select the details and copy manually");
  assert.equal((await proof()).copied.length, 2);

  // Any other address the page could be sent to is prevented and means nothing.
  await page.evaluate(() => { location.href = "relay-failure:other"; });
  await page.evaluate(() => { location.href = "https://relay.invalid/retry"; });
  await pause(300);
  assert.deepEqual(await read(), { ...shown, status: "Select the details and copy manually" }, "The window goes nowhere");
  assert.deepEqual({ relaunches: (await proof()).relaunches, quits: (await proof()).quits, copied: (await proof()).copied.length }, { relaunches: [], quits: [], copied: 2 });

  // Try again, from the keyboard: one restart, begun with exactly the environment the app was launched with, then the
  // quit with the app's own environment back (PORT is one of the names the app adds before it loads the server).
  await focus("relay-failure:retry"); await page.keyboard.press("Enter");
  for (let index = 0; index < 100 && !(await proof()).quits.length; index++) await pause(50);
  await page.mouse.click(...at.retry); await page.keyboard.press("Enter");
  await pause(300);
  const after = await proof();
  assert.deepEqual(after.relaunches, [[]], "Try again restarts once, with nothing the app added to its environment since it was launched");
  assert.equal(after.quits.length, 1, "The app that asked for the restart quits once");
  assert.ok(after.quits[0].includes("PORT"), "Its own environment is back when it quits");
  assert.deepEqual(await read(), { ...shown, status: "Select the details and copy manually" }, "Try again leaves the page as it was until the app has gone");

  writeFileSync(join(output, "proof.json"), JSON.stringify({ passed: true, actualMainProcess: true, isolatedFailingServer: true, ...after }, null, 2));
  console.log(`PASS: the failed-start window gives the error as text, Copy details and Try again act by pointer and by keyboard, the restart begins with the launch environment, and the page goes nowhere else. App-only capture: ${output}`);
} finally {
  if (app) {
    await app.evaluate(({ app: electronApp }) => { electronApp.quit = globalThis.__failureQuit; }).catch(() => {});
    await app.close().catch(() => {});
  }
  temp.cleanup();
}
