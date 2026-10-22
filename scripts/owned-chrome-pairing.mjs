import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(probe, label, timeout = 15000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { const result = await probe(); if (result) return result; await delay(100); }
  throw new Error(`Timed out: ${label}`);
}

/** Fresh headless Chrome + an unchanged copy of the shipping extension. No
 * native window capture, synthetic screenshot, route replacement or user profile. */
export async function ownedChromePairing(root, stage) {
  const profile = join(root, "profile"), extension = join(root, "extension");
  await mkdir(profile, { recursive: true });
  await cp(join(stage, "extensions/relay-tab"), extension, { recursive: true });
  let browser, socket, cdp;
  async function attached(targetId, action) {
    const { sessionId } = await cdp("Target.attachToTarget", { targetId, flatten: true });
    try { return await action((method, params) => cdp(method, params, sessionId)); }
    finally { await cdp("Target.detachFromTarget", { sessionId }).catch(() => {}); }
  }
  async function evaluate(targetId, expression) {
    return attached(targetId, async send => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error("Owned Chrome page evaluation failed");
      return result.result?.value;
    });
  }
  const dispose = async () => {
    if (!browser) return;
    await cdp?.("Browser.close").catch(() => {}); socket?.close();
    const owned = browser; browser = undefined;
    if (owned.exitCode === null) await Promise.race([new Promise(resolve => owned.once("exit", resolve)), delay(5000)]);
    if (owned.exitCode === null) owned.kill();
  };
  try {
    browser = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
      "--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
      "--disable-component-update", "--disable-default-apps", "about:blank"], { cwd: root, windowsHide: true, stdio: "ignore" });
    const info = await waitFor(async () => { try { return await readFile(join(profile, "DevToolsActivePort"), "utf8"); } catch { return false; } }, "owned Chrome startup", 20000);
    const [port, path] = info.trim().split(/\r?\n/);
    socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
    const pending = new Map(); let nextId = 0;
    socket.addEventListener("message", event => {
      const message = JSON.parse(event.data), request = pending.get(message.id); if (!request) return;
      pending.delete(message.id); clearTimeout(request.timer);
      if (message.error) request.reject(new Error(`Chrome protocol ${request.method} failed`)); else request.resolve(message.result);
    });
    socket.addEventListener("close", () => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error("Owned Chrome closed")); } pending.clear(); });
    cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++nextId, timer = setTimeout(() => { pending.delete(id); reject(new Error(`Chrome protocol timeout: ${method}`)); }, 15000);
      pending.set(id, { resolve, reject, timer, method }); socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    const version = (await cdp("Browser.getVersion")).product;
    const { id: extensionId } = await cdp("Extensions.loadUnpacked", { path: extension });
    // Setup on chrome://extensions cannot be captured by the sharing extension.
    // Browser-only pairing should still work without accessing any page pixels.
    const url = "chrome://extensions/", { targetId } = await cdp("Target.createTarget", { url });
    await waitFor(() => evaluate(targetId, `document.readyState === 'complete' && location.href === ${JSON.stringify(url)}`), "owned setup tab");
    await cdp("Target.activateTarget", { targetId });
    const tab = (await cdp("Target.getTargets", { filter: [{ type: "tab" }] })).targetInfos.find(item => item.url === url);
    assert.ok(tab);
    await cdp("Extensions.triggerAction", { id: extensionId, targetId: tab.targetId });
    const popup = await waitFor(async () => (await cdp("Target.getTargets")).targetInfos.find(item => item.url === `chrome-extension://${extensionId}/popup.html`), "actual extension popup");
    await waitFor(() => evaluate(popup.targetId, "Boolean(document.querySelector('#status')?.textContent) && document.querySelector('#pair')?.disabled === false"), "actual popup ready");
    return { version, profile, extensionUnmodified: true, dispose,
      async pair(code) {
        assert.match(code, /^\d+\.[a-f0-9]{32}$/);
        // Only our fresh extension popup receives the invitation. Never log it.
        await evaluate(popup.targetId, `document.querySelector('#code').value=${JSON.stringify(code)}; document.querySelector('#pair').click(); true`);
      } };
  } catch (error) { await dispose(); throw error; }
}
