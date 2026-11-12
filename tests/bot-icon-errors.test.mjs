import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb } from "../lib/storage/db.ts";
import { bots } from "../lib/team/bots.ts";
import { POST } from "../app/api/bots/icon/route.ts";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkBotIconBusy;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const PRIVATE = "private-provider-body-and-prompt-fixture";
const request = description => new Request("http://localhost/api/bots/icon", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ description }),
});
async function setup(status) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((_body, response) => { response.writeHead(status); response.end(PRIVATE); });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_LOG_DIR: join(temp.path, "logs"),
    IMAGE_GENERATOR_ENDPOINT: "test", IMAGE_GENERATOR_MODEL: "fixture-image", IMAGE_GENERATOR_PATH: "/images/generations" });
  return { temp, provider };
}

test("icon failures expose safe provider reasons without changing the bot or automatically retrying", async () => {
  const { temp, provider } = await setup(401);
  const before = bots();
  const response = await POST(request(PRIVATE));
  assert.equal(response.status, 401);
  const result = await response.json();
  assert.equal(result.code, "authentication");
  assert.equal(result.providerStatus, 401);
  assert.match(result.error, /API key/);
  assert.match(result.error, /current icon is unchanged/);
  assert.equal(provider.requests.length, 1);
  assert.deepEqual(bots(), before);
  assert.equal(globalThis.sparkBotIconBusy, false);
  const log = readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8");
  assert.match(log, /bot-icon.failed/);
  assert.match(log, /"code":"authentication"/);
  assert.doesNotMatch(JSON.stringify(result) + log, new RegExp(PRIVATE));
  // A second request is possible only because the user explicitly submits it.
  assert.equal((await POST(request("Explicit retry"))).status, 401);
  assert.equal(provider.requests.length, 2);
});

test("gateway failures and unsupported asynchronous jobs stay distinct in the icon API", async () => {
  for (const [status, code, pattern] of [[504, "service_unavailable", /HTTP 504/], [202, "unsupported_async", /asynchronous job/]]) {
    const { provider } = await setup(status);
    const response = await POST(request("A test owl"));
    assert.equal(response.status, 502);
    const result = await response.json();
    assert.equal(result.code, code);
    assert.equal(result.providerStatus, status);
    assert.match(result.error, pattern);
    assert.equal(provider.requests.length, 1);
    assert.equal(globalThis.sparkBotIconBusy, false);
  }
});

test("invalid icon descriptions are rejected before calling the image service and release the slot", async () => {
  const { provider } = await setup(401);
  for (const value of [null, "", "  ", 42, "x".repeat(2001)]) {
    const response = await POST(request(value));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "invalid_description");
    assert.equal(globalThis.sparkBotIconBusy, false);
  }
  const response = await POST(new Request("http://localhost/api/bots/icon", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{invalid",
  }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "invalid_description");
  assert.equal(provider.requests.length, 0);
});
