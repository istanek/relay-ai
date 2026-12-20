import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tempWorkspace } from "../tests/helpers.mjs";

// Observe the real main.js splash lifecycle in an isolated copy with a delayed,
// local-only page standing in for Next. No app/profile configuration is copied.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-splash"), version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
mkdirSync(output, { recursive: true });
const results = [];
const inspectFrame = async () => {
  let ready = false;
  window.sparkSplash?.ready.then(() => { ready = true; });
  await Promise.resolve();
  const icon = document.querySelector("#fixer-icon");
  const mark = icon.hidden ? document.querySelector(".mark svg") : icon;
  const subtitle = document.querySelector("#app-description");
  const markBox = mark.getBoundingClientRect(), subtitleBox = subtitle.getBoundingClientRect();
  return { ready, fontStatus: document.fonts.status, title: document.title,
    heading: document.querySelector("h1").textContent,
    version: document.querySelector("#version").textContent,
    bodyBackground: getComputedStyle(document.body).backgroundColor,
    iconReady: icon.hidden || (icon.complete && icon.naturalWidth > 0),
    geometry: { markRight: markBox.right, subtitleLeft: subtitleBox.left, subtitle: subtitle.textContent } };
};
let app;
try {
  for (const { portable, slow } of [{ portable: false, slow: false }, { portable: true, slow: false }, { portable: true, slow: true }]) {
    const label = `${portable ? "fixer" : "relay"}${slow ? "-delayed" : ""}`;
    const fixture = join(temp.path, label);
    mkdirSync(fixture, { recursive: true });
    cpSync(join(root, "electron"), join(fixture, "electron"), { recursive: true });
    if (slow) {
      // Test only: stall renderer readiness beyond its timeout and the server import beyond
      // that timeout too. Closing the last (hidden splash) window must not quit startup.
      const source = readFileSync(join(fixture, "electron/splash.js"), "utf8");
      assert.ok(source.includes("await document.fonts.ready;"));
      writeFileSync(join(fixture, "electron/splash.js"), source.replace("await document.fonts.ready;", "await new Promise(resolve => setTimeout(resolve, 6500)); await document.fonts.ready;"));
    }
    mkdirSync(join(fixture, "build"));
    for (const name of ["icon.png", "icon.ico", "fixer-icon.png", "fixer-icon.ico"]) cpSync(join(root, "build", name), join(fixture, "build", name));
    writeFileSync(join(fixture, "package.json"), JSON.stringify({ name: "isolated-splash-fixture", version, type: "module", main: "launch.mjs" }));
    const standalone = join(fixture, ".next/standalone"); mkdirSync(standalone, { recursive: true });
    writeFileSync(join(standalone, "server.js"), `
      import { createServer } from "node:http";
      await new Promise(resolve => setTimeout(resolve, ${slow ? 5200 : 0}));
      let count = 0;
      const server = createServer((request, response) => {
        const send = () => { response.writeHead(200, { "content-type": "text/html" }); response.end("<!doctype html><title>Local splash fixture</title><p>Local fixture is ready.</p>"); };
        if (++count === 1) send(); else setTimeout(send, 1400);
      });
      server.listen(Number(process.env.PORT), "127.0.0.1");
      globalThis.__sparkChatShutdown = () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    `);
    writeFileSync(join(fixture, "launch.mjs"), `
      import { app } from "electron";
      globalThis.__splashProof = { shows: 0, mainShows: 0, closed: false, errors: [], windows: [] };
      app.on("browser-window-created", (_event, window) => {
        const state = globalThis.__splashProof;
        const observed = { bounds: window.getBounds(), events: [] }; state.windows.push(observed);
        for (const name of ["show", "ready-to-show", "closed"]) window.on(name, () => observed.events.push({ event: name, time: Date.now() }));
        window.webContents.on("did-finish-load", () => observed.url = window.webContents.getURL());
        if (window.isResizable()) {
          window.on("show", () => state.mainShows++); return;
        }
        window.on("closed", () => state.closed = true);
        window.on("show", () => {
          state.shows++; state.mainAlreadyVisible = state.mainShows > 0;
          state.background = window.getBackgroundColor();
          void window.webContents.executeJavaScript(${JSON.stringify(`(${inspectFrame.toString()})()`)}).then(async rendered => {
            state.rendered = rendered;
            const image = await window.webContents.capturePage();
            const bitmap = image.getBitmap();
            state.opaquePixels = bitmap.every((value, index) => index % 4 !== 3 || value === 255);
            state.png = image.toPNG().toString("base64");
          }).catch(error => state.errors.push(String(error)));
        });
      });
      await import("./electron/main.js");
    `);
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:SPARK_|LLM_|TYPESAFE_|SEARCH_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|LLAMA_|OLLAMA_|AGENT_|GOOGLE_|MCP_|HF_|HUGGING|NEXT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
    Object.assign(env, { SPARK_CHAT_PROFILE: join(fixture, "profile"), SPARK_CHAT_DB: join(fixture, "profile/test.db"), SPARK_CHAT_CONFIG_FILE: join(fixture, "profile/config.env") });
    if (portable) Object.assign(env, { SPARK_PORTABLE_FIXER: "1", SPARK_PORTABLE_ROOT: fixture });
    app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [fixture], cwd: fixture, env, timeout: 30000 });
    let proof;
    for (let index = 0; index < 100; index++) {
      proof = await app.evaluate(() => globalThis.__splashProof);
      if (proof.closed && proof.mainShows && (slow || proof.png)) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    writeFileSync(join(output, `${label}-lifecycle.json`), JSON.stringify({ ...proof, png: undefined }, null, 2));
    assert.deepEqual(proof.errors, []);
    assert.equal(proof.closed, true); assert.equal(proof.mainShows, 1);
    if (slow) {
      assert.equal(proof.shows, 0, "The stalled hidden splash is skipped without quitting the app");
    } else {
      assert.equal(proof.shows, 1, "The actual splash shows once");
      assert.equal(proof.mainAlreadyVisible, false, "Splash never appears over an already visible main window");
      // The Relay redesign starts on the same opaque paper surface as the workspace.
      assert.match(proof.background, /^#(?:ff)?fcfbf7$/i);
      const { geometry, ...rendered } = proof.rendered;
      assert.ok(geometry.subtitleLeft > geometry.markRight, "Subtitle must not overlap the icon");
      assert.equal(geometry.subtitle, portable ? "Your portable computer assistant" : "Your personal agent workspace");
      assert.deepEqual(rendered, { ready: true, fontStatus: "loaded", title: portable ? "Fixer" : "Relay AI", heading: portable ? "Fixer" : "Relay AI", version,
        bodyBackground: "rgba(0, 0, 0, 0)", iconReady: true });
      assert.equal(proof.opaquePixels, true, "Actual visible splash has no transparent pixels");
      writeFileSync(join(output, `${label}-first-show.png`), Buffer.from(proof.png, "base64"));
    }
    delete proof.png;
    results.push({ portable, slow, ...proof });
    const closed = app.waitForEvent("close", { timeout: 10000 });
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith("http"));
      setTimeout(() => window.close(), 0);
    });
    await closed; app = null;
  }
  writeFileSync(join(output, "proof.json"), JSON.stringify({ passed: true, actualMainProcess: true, isolatedLocalPage: true, results }, null, 2));
  console.log(`PASS: Relay AI and Fixer splash readiness/opaque pixels, correct branding, delayed startup survives hidden splash timeout, and closing the main window quits. App-only captures: ${output}`);
} finally { if (app) await app.close(); temp.cleanup(); }
