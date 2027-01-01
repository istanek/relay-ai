import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { removeTreeSync } from "../lib/platform/removeTree.ts";

const address = "http://192.168.10.22:18181/v1";
const model = "local-test";
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");

async function fixture(t) {
  // The session rejects scratch directories in the repository or a synced folder.
  const root = mkdtempSync(join(tmpdir(), "relay-photo-test-"));
  const old = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
    Object.assign(process.env, old);
    removeTreeSync(root, { force: true, maxRetries: 5 });
  });
  const dir = join(root, "session"), source = join(root, "synthetic.png");
  const profile = join(root, "spark-chat"), config = join(profile, "config.env"), database = join(profile, "spark-chat.db");
  mkdirSync(dir);
  mkdirSync(profile);
  for (const key of Object.keys(process.env)) {
    if (/^(?:LLM_|RELAY_SCENE_REVIEW_|SPARK_CHAT_|SPARK_TASK_)/i.test(key)) delete process.env[key];
  }
  Object.assign(process.env, {
    APPDATA: root, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_CONFIG_FILE: config, SPARK_CHAT_DB: database,
    SPARK_LOG_DIR: profile, LLM_FIXTURE_KEY: "synthetic-env-key", LLM_API_KEY: "synthetic-global-key",
  });
  const db = new DatabaseSync(database);
  try {
    db.exec("CREATE TABLE settings(key TEXT, value TEXT)");
    db.prepare("INSERT INTO settings (key,value) VALUES (?,?)").run("harness.settings",
      JSON.stringify({ contextTokens: 150000, maxOutputTokens: 32768 }));
  } finally { db.close(); }
  function saveConnection(url, extra = "") {
    writeFileSync(config, [
      "LLM_ENDPOINTS=other,fixture", "LLM_OTHER_URL=https://public.invalid/v1", "LLM_FIXTURE_TYPE=openai",
      "LLM_FIXTURE_URL=" + url, "LLM_FIXTURE_KEY=synthetic-file-key", "LLM_FIXTURE_CONTEXT_TOKENS=70000",
      "LLM_FIXTURE_EXTRA_URLS=" + extra,
    ].join("\n"));
  }
  saveConnection(address);
  await sharp({ create: { width: 512, height: 384, channels: 3, background: "#989898" } }).png().toFile(source);

  const requests = [], sent = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    requests.push({ origin: url.origin, authorization: new Headers(init.headers).get("authorization") });
    if (url.pathname === "/v1/models") return Response.json({ data: [{ id: model }] });
    if (url.pathname === "/props") return Response.json({ modalities: { vision: true } });
    assert.equal(url.pathname, "/v1/chat/completions");
    sent.push(JSON.parse(init.body));
    const pane = { kind: "window", box: [.1,.2,.3,.4], material: "wood", color: "#123456", confidence: .8 };
    const choices = [{ delta: { content: JSON.stringify({ objects: [pane], dimensions: [] }) }, finish_reason: "stop" }];
    return new Response("data: " + JSON.stringify({ choices }) + "\n\ndata: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } });
  });
  const { photoSession } = await import("../scripts/photo-session.mjs");
  const options = { source, dir, connection: "fixture", model, mode: "exterior" };
  return { root, config, database, saveConnection, requests, sent, options, start: overrides => photoSession({ ...options, ...overrides }) };
}

test("photo session pins one saved LAN model, honors SQLite budgets and keeps original profile and credentials isolated", async t => {
  const { start, config, database, requests, sent, options } = await fixture(t);
  const original = [hash(config), hash(database), hash(options.source)];
  const r = await start();
  try {
    assert.equal(r.api.contextLimit(r.endpoint), 70000);
    assert.deepEqual(r.api.readConfig().endpoints.map(endpoint => endpoint.id), ["fixture"]);
    assert.equal(r.api.readConfig().maxTokens, 32768);
    assert.equal(process.env.SPARK_CHAT_DB, ":memory:");
    assert.equal(process.env.SPARK_LOG_DIR, join(r.dir, ".relay"));
    assert.equal(process.env.LLM_FIXTURE_KEY, undefined);
    assert.equal(process.env.LLM_API_KEY, undefined);
    assert.equal(r.sourcePath, "reference.png");
    assert.equal(r.features.sha256, original[2]);
    assert.equal(r.features.type, "exterior");
    assert.equal(r.features.objects[0].kind, "window");
    const view = await r.view({ path: r.sourcePath });
    assert.equal(view.result.sha256, original[2]);
    assert.equal(view.images.length, 1);
    await assert.rejects(start(), /dedicated/);
    assert.deepEqual(sent.map(body => [body.model, body.max_tokens]), [[model, 32768]]);
    assert.ok(requests.every(req => req.origin === new URL(address).origin && req.authorization === "Bearer not-needed"));
  } finally { r.close(true); }
  assert.equal(globalThis.sparkChatDb, undefined);
  assert.equal(process.env.LLM_FIXTURE_KEY, "synthetic-env-key");
  assert.equal(process.env.LLM_API_KEY, "synthetic-global-key");
  assert.equal(process.env.SPARK_CHAT_DB, database);
  assert.deepEqual([hash(config), hash(database), hash(options.source)], original);
});

test("the planner sees alternate and drawing inputs once, then reviews only the target and its own views", async t => {
  const { root, start, sent, requests } = await fixture(t);
  const r = await start({mode:"interior"});
  try {
    const png = background => sharp({create:{width:320,height:240,channels:3,background}}).png().toBuffer();
    r.extra = await Promise.all(["#112233","#f1eded"].map(async color=>({bytes:await png(color),extension:"png"})));
    const {makePlanner,digest} = await import("../scripts/photo-model.mjs");
    const ask = await makePlanner(r,root,r.features);
    await ask("plan0","Synthetic plan");
    const views=[];
    for (const color of ["#654321","#abccba","#22aa44"]) {
      const path=join(root,color.slice(1)+".png");
      writeFileSync(path,await png(color));
      views.push(path);
    }
    await ask("review1","Synthetic diagnostics",views);
    const images = i => sent[i].messages.at(-1).content.filter(o=>o.type==="image_url").map(o=>digest(o.image_url.url));
    const first=images(1), second=images(2);
    assert.equal(first.length,3);
    assert.equal(second.length,4);
    assert.equal(first[0],second[0]);
    assert.equal(new Set([...first,...second]).size,6);
    assert.ok(requests.every(req=>req.origin===new URL(address).origin));
    const receipt=readFileSync(join(root,"plan0.request.json"),"utf8");
    assert.doesNotMatch(receipt,/data:image|base64/);
    assert.deepEqual(JSON.parse(receipt).images, first);
    await assert.rejects(ask("review2","Synthetic diagnostics",views,Date.now()-1),/reserved/);
    assert.equal(sent.length,3);
  } finally { r.close(true); }
});

test("photo session rejects unsafe routes and missing consent before copying pixels or contacting a model", async t => {
  const { start, saveConnection, requests, options } = await fixture(t);
  for (const url of ["https://public.invalid/v1", "https://user:pass@127.0.0.1/v1", address + "?q=1", address + "#x",
    "ftp://127.0.0.1/v1", "not-a-url"]) {
    saveConnection(url);
    await assert.rejects(start(), /address/);
  }
  saveConnection(address, "http://127.0.0.1:8080/v1");
  await assert.rejects(start(), /single saved/);
  saveConnection(address);
  for (const options of [{ connection: undefined }, { connection: "unknown" }, { model: "" }, { model: "test-cloud" }]) {
    await assert.rejects(start(options));
  }
  assert.equal(requests.length, 0);
  assert.deepEqual(readdirSync(options.dir), []);
});

test("unavailable models fail closed, then a loopback session can use explicit limits without opening the profile", async t => {
  const { start, root, requests, sent } = await fixture(t);
  const loopback = "http://127.0.0.1:21212";
  const invalid = join(root, "invalid.db");
  writeFileSync(invalid, "must never be used as SQLite");
  Object.assign(process.env, {
    LLM_ENDPOINTS: "fixture", LLM_FIXTURE_URL: loopback + "/v1", LLM_CONTEXT_TOKENS: "96000",
    LLM_MAX_TOKENS: "12000", SPARK_CHAT_DB: invalid, SPARK_CHAT_CONFIG_FILE: root,
  });
  await assert.rejects(start({ model: "missing" }), /unavailable/);
  assert.equal(sent.length, 0);
  assert.equal(process.env.SPARK_CHAT_DB, invalid);
  assert.equal(globalThis.sparkChatDb, undefined);
  const r = await start({ dir: mkdtempSync(join(root, "retry-")) });
  try {
    assert.equal(r.api.contextLimit(r.endpoint), 96000);
    assert.deepEqual(sent.map(body => [body.model, body.max_tokens]), [[model, 12000]]);
    assert.ok(requests.every(req => req.origin === loopback));
  } finally { r.close(true); }
});
