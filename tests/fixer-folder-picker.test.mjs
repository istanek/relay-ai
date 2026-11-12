import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { POST } from "../app/api/bots/folders/route.ts";
import { getSetting, setSetting, closeDb } from "../lib/storage/db.ts";
import { tempWorkspace } from "./helpers.mjs";

const originalEnv = { ...process.env }, cleanups = [];
afterEach(() => {
  delete globalThis.__sparkChatPickFolder;
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
const request = (body = {}, headers = {}) => new Request("http://localhost:3210/api/bots/folders", {
  method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3210", ...headers }, body: JSON.stringify(body),
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const workspace = join(temp.path, "workspace"), folder = join(temp.path, "read-only logs");
  mkdirSync(workspace); mkdirSync(folder);
  process.env.AGENT_WORKSPACE = workspace;
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  setSetting("bot_profiles", JSON.stringify([{ id: "fixer", computerAccess: { commands: "disabled", readFolders: [] } }]));
  return { ...temp, workspace, folder };
}

test("folder picker selection returns a canonical draft without changing bot grants or workspace", async () => {
  const { folder, workspace } = setup(), profiles = getSetting("bot_profiles");
  const calls = [];
  globalThis.__sparkChatPickFolder = async (...args) => { calls.push(args); return join(folder, "."); };
  const response = await POST(request({ current: workspace }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { canBrowse: true, folder: realpathSync(folder) });
  assert.equal(calls.length, 1); assert.equal(calls[0][0], workspace);
  assert.equal(getSetting("bot_profiles"), profiles, "Picking does not save permission grants.");
  assert.equal(process.env.AGENT_WORKSPACE, workspace, "Picking does not select another workspace.");
});

test("cancelled native dialog and absent desktop picker are distinct successful outcomes", async () => {
  setup();
  globalThis.__sparkChatPickFolder = async () => null;
  const cancelled = await POST(request());
  assert.equal(cancelled.status, 200); assert.deepEqual(await cancelled.json(), { canBrowse: true, folder: null });
  delete globalThis.__sparkChatPickFolder;
  const browser = await POST(request());
  assert.equal(browser.status, 200); assert.deepEqual(await browser.json(), { canBrowse: false, folder: null });
});

test("invalid selected paths and native picker failures cannot become grants", async () => {
  const { path, folder } = setup(), profiles = getSetting("bot_profiles"), file = join(folder, "fixture.txt");
  writeFileSync(file, "Fixture");
  for (const selected of [file, join(path, "missing"), "relative", "\\\\server\\share"]) {
    globalThis.__sparkChatPickFolder = async () => selected;
    const response = await POST(request());
    assert.equal(response.status, 400, selected);
    assert.equal(typeof (await response.json()).error, "string");
    assert.equal(getSetting("bot_profiles"), profiles);
  }
  globalThis.__sparkChatPickFolder = async () => { throw new Error("Native dialog unavailable."); };
  const failed = await POST(request());
  assert.equal(failed.status, 400); assert.match((await failed.json()).error, /Native dialog unavailable/);
});

test("cross-origin and non-JSON requests cannot open the native folder dialog", async () => {
  setup(); let calls = 0;
  globalThis.__sparkChatPickFolder = async () => { calls++; return null; };
  for (const headers of [{ origin: "https://unrelated.example" }, { "content-type": "text/plain" }]) {
    assert.equal((await POST(request({}, headers))).status, 403);
  }
  assert.equal(calls, 0);
});
