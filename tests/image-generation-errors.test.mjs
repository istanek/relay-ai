import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateImageBytes, generateImage } from "../lib/tools/imageGeneration.ts";
import { ImageGenerationError, imageGenerationFailure, classifyImageGenerationError } from "../lib/tools/imageGenerationError.ts";
import { MAX_IMAGE_BYTES } from "../lib/tools/artifacts.ts";
import { closeDb } from "../lib/storage/db.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const env = { ...process.env }, fetchOriginal = globalThis.fetch, cleanups = [];
const secret = "private-prompt-and-provider-sentinel", png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
afterEach(() => {
  globalThis.fetch = fetchOriginal; closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key]; Object.assign(process.env, env);
});
function setup(handler) {
  const temp = tempWorkspace(); cleanups.push(temp.cleanup);
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_LOG_DIR: join(temp.path, "logs"), SPARK_LOG_LEVEL: "info", IMAGE_GENERATOR_ENDPOINT: "test",
    IMAGE_GENERATOR_MODEL: "openai/openai/gpt-image-2", IMAGE_GENERATOR_PATH: "/images/generations", IMAGE_GENERATOR_SIZE: "1024x1024", LLM_TEST_KEY: secret });
  const requests = [];
  globalThis.fetch = async (url, init) => { requests.push({ url, init }); return handler(url, init); };
  return { root: temp.path, requests, logs: () => readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8").trim().split("\n")
    .map(line => JSON.parse(line)).filter(entry => entry.event === "image-generation.failed") };
}
const json = data => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
const success = () => json({ data: [{ b64_json: png.toString("base64") }] });
async function failed(work, code, stage) {
  let caught;
  await assert.rejects(work, error => { caught = error; return error instanceof ImageGenerationError; });
  const failure = imageGenerationFailure(caught);
  assert.equal(failure.code, code); assert.equal(failure.stage, stage);
  assert.ok(!JSON.stringify(failure).includes(secret)); assert.ok(!caught.stack.includes(secret));
  assert.equal(caught.cause, undefined, "Raw provider exceptions must not survive as nested causes.");
  return failure;
}

test("HTTP failures retain their distinct category and status without response bodies or retries", async () => {
  let status = 401;
  const fixture = setup(() => new Response(secret, { status }));
  for (const [value, code] of [[400, "request_rejected"], [401, "authentication"], [403, "authentication"], [404, "model_route"],
    [429, "rate_limited"], [500, "service_unavailable"], [502, "service_unavailable"], [503, "service_unavailable"], [504, "service_unavailable"], [202, "unsupported_async"]]) {
    status = value; const before = fixture.requests.length;
    const result = await failed(() => generateImageBytes(secret), code, "dispatch");
    assert.equal(result.httpStatus, value); assert.match(result.message, new RegExp(`HTTP ${value}`));
    assert.equal(fixture.requests.length, before + 1);
  }
  const events = fixture.logs(); assert.equal(events.length, 10);
  for (const entry of events) {
    assert.equal(entry.event, "image-generation.failed"); assert.ok(Number.isFinite(entry.durationMs));
    assert.deepEqual(Object.keys(entry).sort(), ["code", "durationMs", "event", "httpStatus", "level", "pid", "stage", "ts"].sort());
  }
  assert.ok(!JSON.stringify(events).includes(secret));
});

test("known network causes are distinguished from unknown errors in dispatch and body transfer", async () => {
  let stage = "dispatch", known = true;
  const failure = () => new TypeError(`${secret}: https://private.invalid/request`, { cause: Object.assign(new Error(secret), { code: known ? "UND_ERR_SOCKET" : secret }) });
  const fixture = setup(() => {
    if (stage === "dispatch") throw failure();
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(Buffer.from('{"data":'));
      queueMicrotask(() => controller.error(failure()));
    } }));
  });
  for (const next of ["dispatch", "reading_response"]) {
    stage = next;
    const result = await failed(() => generateImageBytes(secret), "network_error", stage);
    assert.equal(result.networkCode, "UND_ERR_SOCKET"); assert.match(result.message, /not retried/);
  }
  known = false; stage = "dispatch";
  assert.equal((await failed(() => generateImageBytes(secret), "generation_failed", stage)).networkCode, undefined);
  assert.equal(fixture.requests.length, 3); assert.ok(!JSON.stringify(fixture.logs()).includes(secret));
});

test("the existing five-minute deadline is identified independently of a user's stop", async t => {
  const deadline = new AbortController(), caller = new AbortController(); let sent;
  const started = new Promise(resolve => { sent = resolve; });
  const fixture = setup((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }); sent();
  }));
  const timeout = t.mock.method(AbortSignal, "timeout", ms => { assert.equal(ms, 300000); return deadline.signal; });
  const waiting = failed(() => generateImageBytes(secret, caller.signal), "timeout", "dispatch");
  await started; deadline.abort(new DOMException(secret, "TimeoutError"));
  assert.match((await waiting).message, /300 seconds/); assert.equal(fixture.requests.length, 1); assert.equal(timeout.mock.callCount(), 1);
  caller.abort(new Error(secret));
  await failed(() => generateImageBytes(secret, caller.signal), "cancelled", "configuration");
  assert.equal(fixture.requests.length, 1, "A pre-cancelled request must never dispatch.");
  const classified = classifyImageGenerationError(new Error(secret), "reading_response", caller.signal, deadline.signal);
  assert.equal(classified.code, "cancelled", "An explicit stop wins if both signals have become aborted.");
});

test("cancelling a streamed response remains cancelled without retrying or leaking the cancellation reason", async () => {
  const caller = new AbortController(); let began;
  const started = new Promise(resolve => { began = resolve; });
  const fixture = setup((_url, init) => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(Buffer.from('{"data":'));
    init.signal.addEventListener("abort", () => controller.error(init.signal.reason), { once: true }); began();
  } })));
  const waiting = failed(() => generateImageBytes(secret, caller.signal), "cancelled", "reading_response");
  await started; await new Promise(resolve => setImmediate(resolve)); caller.abort(new Error(secret)); await waiting;
  assert.equal(fixture.requests.length, 1); assert.equal(fixture.logs()[0].level, "info");
});

test("invalid JSON, invalid envelopes and absent images have safe distinct diagnostics", async () => {
  let body;
  const fixture = setup(() => new Response(body));
  for (const [value, code] of [[`<html>${secret}</html>`, "invalid_response"], ["null", "invalid_response"], ["[]", "invalid_response"],
    ["{}", "invalid_response"], ['{"data":{}}', "invalid_response"], ['{"data":[]}', "no_image"], ['{"data":[{}]}', "no_image"],
    ['{"data":[{"b64_json":"not base64!"}]}', "invalid_response"], ['{"data":[{"url":42}]}', "invalid_response"]]) {
    body = value; await failed(() => generateImageBytes(secret), code, "reading_response");
  }
  assert.equal(fixture.requests.length, 9);
});

test("oversize and unusable images fail at their actual stage", async () => {
  let kind = "large";
  const fixture = setup(() => kind === "large" ? new Response(new Uint8Array(MAX_IMAGE_BYTES * 1.5 + 1))
    : json({ data: [{ b64_json: kind === "empty" ? "" : Buffer.from(secret).toString("base64") }] }));
  await failed(() => generateImageBytes(secret), "response_too_large", "reading_response");
  kind = "empty"; await failed(() => generateImageBytes(secret), "invalid_image", "decoding");
  kind = "bad"; await failed(() => generateImageBytes(secret), "invalid_image", "decoding");
  assert.equal(fixture.requests.length, 3);
});

test("a blocked provider download is identified after generation without a second image request", async () => {
  const fixture = setup(() => json({ data: [{ url: `https://127.0.0.1/${secret}` }] }));
  await failed(() => generateImageBytes(secret), "download_failed", "downloading");
  assert.equal(fixture.requests.length, 1); assert.ok(!JSON.stringify(fixture.logs()).includes(secret));
});

test("configuration errors are sanitized and prevent dispatch", async () => {
  const fixture = setup(success);
  process.env.IMAGE_GENERATOR_ENDPOINT = secret;
  await failed(() => generateImageBytes(secret), "configuration", "configuration");
  process.env.IMAGE_GENERATOR_ENDPOINT = "test"; process.env.IMAGE_GENERATOR_PATH = `/${secret}?bad`;
  await failed(() => generateImageBytes(secret), "configuration", "configuration");
  process.env.IMAGE_GENERATOR_PATH = "/images/generations"; process.env.LLM_TEST_TYPE = "anthropic";
  await failed(() => generateImageBytes(secret), "configuration", "configuration");
  process.env.IMAGE_GENERATOR_ENDPOINT = "";
  await failed(() => generateImageBytes(secret), "disabled", "configuration");
  assert.equal(fixture.requests.length, 0); assert.equal(fixture.logs().length, 4);
});

test("successful requests keep the saved payload, and local decode/save failures do not rerun generation", async () => {
  let corrupt = false;
  const fixture = setup((_url, init) => {
    assert.equal(init.method, "POST"); assert.equal(init.headers.authorization, `Bearer ${secret}`);
    assert.deepEqual(JSON.parse(init.body), { model: "openai/openai/gpt-image-2", prompt: secret, n: 1, size: "1024x1024" });
    return corrupt ? json({ data: [{ b64_json: png.subarray(0, 8).toString("base64") }] }) : success();
  });
  const generated = await generateImageBytes(secret); assert.ok(generated.bytes.equals(png));
  assert.equal(generated.model, "openai/openai/gpt-image-2"); assert.equal(fixture.requests[0].url, "http://127.0.0.1:1/v1/images/generations");
  corrupt = true; await failed(() => generateImage(secret, fixture.root), "invalid_image", "decoding");
  assert.equal(existsSync(join(fixture.root, "images")), false);
  corrupt = false; const blocked = join(fixture.root, "not-a-directory"); writeFileSync(blocked, "fixture");
  await failed(() => generateImage(secret, blocked), "save_failed", "saving");
  assert.equal(fixture.requests.length, 3); assert.equal(fixture.logs().length, 2);
});

test("public failure extraction supports duplicated module copies without trusting arbitrary messages or codes", () => {
  assert.equal(imageGenerationFailure(new Error(secret)), null);
  assert.equal(imageGenerationFailure({ name: "ImageGenerationError", code: secret, stage: "dispatch" }), null);
  const result = imageGenerationFailure({ name: "ImageGenerationError", code: "authentication", stage: "dispatch",
    httpStatus: 401, networkCode: secret, message: secret, cause: { prompt: secret } });
  assert.equal(result.code, "authentication"); assert.match(result.message, /HTTP 401/);
  assert.ok(!JSON.stringify(result).includes(secret)); assert.equal(result.networkCode, undefined);
});

// Audit 2026-11-11, confirmed by running: a path the image could never be saved at was found only after the paid
// generation, reported as a save or service failure, and left the operation's outcome "unknown".
test("an image path that cannot be used is refused before anything is generated", async () => {
  const { imageTargetProblem, imagePathFormat } = await import("../lib/tools/artifacts.ts");
  const { executeTool } = await import("../lib/tools/tools.ts");
  const { createConversation } = await import("../lib/storage/db.ts");
  const s = setup(success);
  writeFileSync(join(s.root, "hero.png"), png);
  const context = { conversationId: createConversation("Images").id, workspace: s.root };
  await assert.rejects(executeTool("generate_image", { prompt: "a reef", path: "hero.png" }, context), /hero\.png already exists\. .*No image was generated\./);
  await assert.rejects(executeTool("generate_image", { prompt: "a reef", path: "diagram.svg" }, context), /must end in \.png, \.jpg, \.jpeg or \.webp\. No image was generated\./);
  await assert.rejects(executeTool("generate_image", { prompt: "a reef", path: "../outside.png" }, context), /No image was generated\./);
  assert.equal(s.requests.length, 0, "the image service was never called");
  assert.equal(imageTargetProblem({ path: "hero.png", replace: true }, s.root), null, "an assigned output may be regenerated");
  assert.equal(imagePathFormat("photo.JPG"), "jpeg"); assert.equal(imagePathFormat("herowebp"), null, "the extension needs its dot");
  const made = (await executeTool("generate_image", { prompt: "a reef", path: "images/new.png" }, context)).result;
  assert.equal(made.replaced, false); assert.equal(s.requests.length, 1);
});
