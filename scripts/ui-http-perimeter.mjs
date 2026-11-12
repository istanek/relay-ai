import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appWindow, buildDirectory, launchFolder } from "../tests/helpers.mjs";

// Actual main.js + Next, no route stubs, model requests or OS clipboard changes.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
assert.equal(existsSync(join(root, ".env.local")), false, "Do not load developer provider config");
const output = join(root, "tests/.tmp", `native-http-perimeter-${Date.now()}`);
const profile = join(output, "profile"), workspace = join(output, "workspace");
mkdirSync(profile, { recursive: true }); mkdirSync(workspace);
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
Object.assign(env, { NODE_ENV: "production", SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, "spark-chat.db"), SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace,
  SPARK_BUILD_DIR: buildDirectory(root, ".next-perimeter"), AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false", LLAMA_MODEL_DIRS: join(output, "no-models"), LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", IMAGE_GENERATOR_ENDPOINT: "" });
delete env.ELECTRON_RUN_AS_NODE;
// A stand-in CDN: the verifier may load public GET subresources. Chromium maps the
// fixture's public host names to loopback ports, so no request leaves this machine.
const cdnHits = [];
const cdn = createServer((request, response) => {
  cdnHits.push(request.url);
  const headers = { "access-control-allow-origin": "*", "content-type": "text/javascript" };
  if (request.url === "/three.module.js") return response.writeHead(200, headers).end('export const REVISION = "fixture"; export function draw(canvas) { const gl = canvas.getContext("webgl"); gl.clearColor(0.1, 0.5, 0.9, 1); gl.clear(gl.COLOR_BUFFER_BIT); }');
  response.writeHead(404, headers).end("missing");
});
await new Promise(resolve => cdn.listen(0, "127.0.0.1", resolve));
const closed = createServer(); await new Promise(resolve => closed.listen(0, "127.0.0.1", resolve));
const closedPort = closed.address().port; await new Promise(resolve => closed.close(resolve));
const hostRules = `MAP cdn.spark-test.example 127.0.0.1:${cdn.address().port}, MAP down.spark-test.example 127.0.0.1:${closedPort}`;
const launcher = join(output, "launch.cjs");
writeFileSync(launcher, `const { app } = require('electron'); app.commandLine.appendSwitch('host-resolver-rules', ${JSON.stringify(hostRules)}); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const proof = { application: "electron/main.js", sourceVersion: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, buildDirectory: env.SPARK_BUILD_DIR, mockedResponses: false, installedProfileUsed: false, clipboardTouched: false, providerRequests: false, internetRequests: false, hostRules, checks: {}, passed: false };
let app, receiver;
try {
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 45000 });
  const page = await appWindow(app);
  page.setDefaultTimeout(30000);
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  const origin = new URL(page.url()).origin;
  const pageErrors = []; page.on("pageerror", error => pageErrors.push(error.message));
  const fromApp = async (path, method = "GET", body) => page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }, { path, method, body });
  assert.equal((await fromApp("/api/conversations")).status, 200);
  const initial = (await fromApp("/api/conversations")).data.conversations.length;
  const denied = [];
  for (const [path, method] of [["/", "GET"], ["/api/conversations", "GET"], ["/api/chat", "POST"], ["/api/runs/absent/stop", "POST"], ["/api/tool-approvals", "POST"], ["/api/tasks", "POST"], ["/api/bots/transfer", "POST"], ["/api/obsidian", "POST"], ["/api/conversations/absent", "DELETE"]]) {
    const response = await fetch(origin + path, { method, headers: { "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) });
    assert.equal(response.status, 401, `${method} ${path}`); denied.push({ path, method, status: response.status });
  }
  proof.checks.unauthorizedReadsAndWrites = denied;
  for (const headers of [{ "x-middleware-subrequest": "proxy" }, { "x-middleware-subrequest": "middleware:middleware:middleware:middleware:middleware" }, { "x-nextjs-data": "1" }]) {
    assert.equal((await fetch(origin + "/api/conversations", { headers })).status, 401, "Client internal-looking headers cannot skip session authentication");
  }
  proof.checks.internalHeadersDoNotBypass = true;
  assert.equal((await fromApp("/api/conversations")).data.conversations.length, initial);
  const authChecks = await app.evaluate(async () => {
    const { origin, token } = globalThis.__sparkChatHttpSession;
    const result = {};
    for (const [name, headers] of Object.entries({ wrongOrigin: { origin: "http://untrusted.invalid" }, wrongToken: { "x-spark-desktop-session": "0".repeat(64) } })) {
      result[name] = (await fetch(origin + "/api/conversations", { headers: { "x-spark-desktop-session": token, ...headers } })).status;
    }
    result.serverTokenInEnvironment = Boolean(process.env.SPARK_HTTP_TOKEN || process.env.SPARK_DESKTOP_SESSION_TOKEN);
    return result;
  });
  // Electron's fetch can normalize forbidden Host headers. Use raw Node HTTP
  // so this negative check actually sends the untrusted authority on the wire.
  const token = await app.evaluate(() => globalThis.__sparkChatHttpSession.token);
  authChecks.wrongHost = await new Promise((resolveStatus, reject) => {
    const request = httpRequest(origin + "/api/conversations", { headers: { host: "untrusted.invalid", "x-spark-desktop-session": token } }, response => { response.resume(); resolveStatus(response.statusCode); });
    request.once("error", reject); request.end();
  });
  assert.deepEqual(authChecks, { wrongOrigin: 403, wrongHost: 403, wrongToken: 401, serverTokenInEnvironment: false });
  proof.checks.authenticatedOriginHostChecks = authChecks;
  const bot = (await fromApp("/api/bots")).data.bots[0];
  const created = await fromApp("/api/conversations", "POST", { title: "Authorized session boundary check", bot_id: bot.id });
  assert.equal(created.status, 200);
  assert.equal((await fromApp(`/api/conversations/${created.data.conversation.id}`, "DELETE")).status, 200);
  proof.checks.authorizedCreateReadDelete = true;
  // Actual multipart path remains usable with implicit native header injection.
  const uploaded = await page.evaluate(async () => {
    const form = new FormData(); form.append("files", new File(["authorized multipart upload"], "boundary.txt", { type: "text/plain" }));
    const response = await fetch("/api/upload", { method: "POST", body: form });
    return { status: response.status, data: await response.json() };
  });
  assert.equal(uploaded.status, 200); assert.equal(uploaded.data.attachments[0].name, "boundary.txt");
  proof.checks.authorizedMultipartUpload = true;
  // An unregistered/isolated Chromium window cannot reuse the app identity.
  const hiddenStatus = await app.evaluate(async ({ BrowserWindow }, origin) => {
    const view = new BrowserWindow({ show: false, webPreferences: { partition: "untrusted-boundary-check", sandbox: true, nodeIntegration: false, contextIsolation: true } });
    try { const response = await view.webContents.session.fetch(origin + "/api/conversations"); return response.status; } finally { view.destroy(); }
  }, origin);
  assert.equal(hiddenStatus, 401); proof.checks.isolatedSessionDenied = true;
  let received = 0, leakedSessionHeader = false;
  receiver = createServer((request, response) => { received++; leakedSessionHeader ||= Boolean(request.headers["x-spark-desktop-session"]); response.end("local boundary receiver"); });
  await new Promise(resolve => receiver.listen(0, "127.0.0.1", resolve));
  const blockedUrl = `http://127.0.0.1:${receiver.address().port}/must-not-receive`;
  await app.evaluate(async ({ BrowserWindow }, address) => {
    const response = await BrowserWindow.getAllWindows()[0].webContents.session.fetch(address, { headers: { "x-spark-desktop-session": globalThis.__sparkChatHttpSession.token } });
    await response.text();
  }, blockedUrl);
  assert.equal(received, 1); assert.equal(leakedSessionHeader, false);
  proof.checks.nativeSessionHeaderRemovedOffOrigin = true; received = 0;
  writeFileSync(join(workspace, "safe.html"), '<!doctype html><html><body><canvas id="visual" width="20" height="20"></canvas><script>document.querySelector("canvas").getContext("2d").fillRect(0,0,10,10);</script></body></html>');
  writeFileSync(join(workspace, "bad.html"), '<!doctype html><script>throw new Error("deliberate verifier fixture error")</script>');
  writeFileSync(join(workspace, "network.html"), `<!doctype html><script>fetch(${JSON.stringify(blockedUrl)}).catch(()=>{});fetch(${JSON.stringify(origin + "/api/conversations")}).catch(()=>{});</script>`);
  writeFileSync(join(workspace, "timeout.html"), '<!doctype html><script>while(true){}</script>');
  writeFileSync(join(output, "outside.html"), '<!doctype html><p>Outside permitted root</p>');
  // The owner's shader page shape: an import map that loads "three" from a CDN.
  const threePage = url => `<!doctype html><html><body><canvas id="scene" width="64" height="64"></canvas><script type="importmap">{"imports":{"three":${JSON.stringify(url)}}}</script><script type="module">import { draw, REVISION } from "three"; draw(document.getElementById("scene")); document.body.dataset.three = REVISION;</script></body></html>`;
  writeFileSync(join(workspace, "cdn.html"), threePage("http://cdn.spark-test.example/three.module.js"));
  writeFileSync(join(workspace, "cdn-missing.html"), threePage("http://cdn.spark-test.example/missing/three.module.js"));
  writeFileSync(join(workspace, "cdn-down.html"), '<!doctype html><script src="http://down.spark-test.example/lib.js?key=never-shown"></script><p>CDN down</p>');
  writeFileSync(join(workspace, "missing-asset.html"), '<!doctype html><img src="images/absent.png"><p>Missing asset</p>');
  const verify = (file, extra = {}) => app.evaluate(async (_electron, input) => globalThis.__sparkChatVerifyHtml(input), { file, root: workspace, ...extra });
  const safe = await verify("safe.html", { selectors: ["#visual", "canvas"] });
  assert.equal(safe.passed, true, JSON.stringify(safe)); assert.deepEqual(safe.externalRequests, []);
  const bad = await verify("bad.html"); assert.equal(bad.passed, false); assert.ok(bad.errors.some(item => item.includes("deliberate verifier") && item.includes("bad.html:1")), JSON.stringify(bad.errors));
  const network = await verify("network.html"); assert.equal(network.passed, false); assert.ok(network.blockedRequests >= 2); assert.equal(received, 0);
  // Blocked requests are reasons, not only a count: the old verifier failed such pages with an empty detail.
  assert.ok(network.errors.includes(`blocked: ${new URL(blockedUrl).origin}/must-not-receive (private network)`), JSON.stringify(network.errors));
  assert.ok(network.errors.includes(`blocked: ${origin}/api/conversations (app or model server)`), JSON.stringify(network.errors));
  const cdnPage = await verify("cdn.html", { selectors: ["body[data-three=fixture]"] });
  assert.equal(cdnPage.passed, true, JSON.stringify(cdnPage));
  assert.deepEqual(cdnPage.externalRequests, ["http://cdn.spark-test.example/three.module.js"]);
  assert.ok(cdnHits.includes("/three.module.js"), "the mapped CDN host reached the fixture server");
  const cdnMissing = await verify("cdn-missing.html", { selectors: ["body[data-three=fixture]"] });
  assert.equal(cdnMissing.passed, false);
  assert.ok(cdnMissing.errors.includes("failed to load http://cdn.spark-test.example/missing/three.module.js (HTTP 404)"), JSON.stringify(cdnMissing.errors));
  assert.ok(cdnMissing.errors.includes("selector not found: body[data-three=fixture]"), JSON.stringify(cdnMissing.errors));
  const cdnDown = await verify("cdn-down.html");
  assert.equal(cdnDown.passed, false);
  assert.ok(cdnDown.errors.some(item => item.startsWith("failed to load http://down.spark-test.example/lib.js (net::ERR_")), JSON.stringify(cdnDown.errors));
  assert.ok(!JSON.stringify(cdnDown).includes("never-shown"), "query strings never appear in verifier output");
  const missingAsset = await verify("missing-asset.html");
  assert.equal(missingAsset.passed, false); assert.deepEqual(missingAsset.errors, ["failed to load images/absent.png (file not found)"]);
  proof.checks.cdnVerifier = { cdnPage, cdnMissing, cdnDown, missingAsset, cdnHits: [...cdnHits] };
  const timeout = await verify("timeout.html", { timeoutMs: 500 }); assert.equal(timeout.passed, false); assert.ok(timeout.errors.some(item => /timed out/i.test(item)));
  // 2026-11-12: an abort during a call no longer rejects with the abort's reason. Since a43e354 (2026-11-04) the verifier
  // tears down first and then resolves with a result that cannot pass and names what it closed, which lib/review keeps as
  // evidence (docs/HTTP-PERIMETER.md, Cancellation). A teardown that cannot be confirmed rejects, and fails this check.
  const cancelled = await app.evaluate(async ({ BrowserWindow }, root) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("intentional verifier cancellation")), 100);
    try { return { ...await globalThis.__sparkChatVerifyHtml({ file: "timeout.html", root }, controller.signal), windowsAtReturn: BrowserWindow.getAllWindows().length }; }
    finally { clearTimeout(timer); }
  }, workspace);
  assert.equal(cancelled.cancelled, true, JSON.stringify(cancelled)); assert.equal(cancelled.passed, false); assert.equal(cancelled.pagePassed, false);
  assert.deepEqual(cancelled.terminationProof, { kind: "isolated-browser", viewDestroyed: true, connectionsClosed: true, storageCleared: true });
  assert.equal(cancelled.windowsAtReturn, 1, "the verifier window is gone when the cancelled call returns");
  // The abort ended the call, with its own reason, well before the 5 seconds a page without steps is given.
  assert.ok(cancelled.errors.includes("intentional verifier cancellation") && cancelled.errors.includes("HTML verification stopped before completion."), JSON.stringify(cancelled.errors));
  assert.ok(!cancelled.errors.some(item => /timed out/i.test(item)), JSON.stringify(cancelled.errors));
  // A signal that is already aborted still rejects with its reason, before any window is created.
  const refused = await app.evaluate(async ({ BrowserWindow }, root) => {
    try { await globalThis.__sparkChatVerifyHtml({ file: "safe.html", root }, AbortSignal.abort(new Error("aborted before the call"))); return { rejected: false }; }
    catch (error) { return { rejected: error.message, windows: BrowserWindow.getAllWindows().length }; }
  }, workspace);
  assert.deepEqual(refused, { rejected: "aborted before the call", windows: 1 });
  await assert.rejects(verify("../outside.html"), /outside its workspace/);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, "Every verifier window must be destroyed");
  proof.checks.nativeHtmlVerifier = { safe, bad, network, timeout, cancelled, outsideRootRejected: true, observedNetworkRequests: received, windowsCleaned: true };
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "authorized-app.png"), Buffer.from(png, "base64"));
  assert.deepEqual(pageErrors, []);
  proof.passed = true;
  console.log(`PASS actual Electron app session, unauthorized HTTP rejection and isolated native HTML verifier. Evidence: ${output}`);
} catch (error) { proof.error = String(error); throw error; }
finally {
  if (receiver) await new Promise(resolve => receiver.close(resolve));
  await new Promise(resolve => cdn.close(resolve));
  if (app) await app.close();
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
}
