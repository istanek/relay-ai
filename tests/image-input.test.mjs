import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { closeDb } from "../lib/storage/db.ts";
import { modelContext } from "../lib/models/modelContext.ts";
import { resolveEndpoint, streamTurn } from "../lib/models/provider.ts";
import { ImageInputUnsupportedError } from "../lib/models/imageInput.ts";
import { fakeProvider, reply, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
const picture = [{ role: "user", content: [{ type: "text", text: "Build a website from this image." },
  { type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } }] }];
const callbacks = { onDelta() {}, onThinking() {}, useTools: false };
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function provider(handler, options) {
  const server = await fakeProvider(handler, options); cleanups.push(() => server.close()); useProvider(server.url);
  return { server, cfg: { endpoint: resolveEndpoint("test"), model: "test-model", maxTokens: 512, temperature: .3, enableThinking: false } };
}

test("llama.cpp reports live image capability without guessing from its model name", async () => {
  let props;
  const { cfg } = await provider((_body, response, _count, request) => response.end(JSON.stringify(request.url === "/props"
    ? props : { data: [{ id: "test-model" }] })), { metadata: true });
  for (const [value, expected] of [
    [{ model_alias: "test-model", modalities: { vision: false } }, false],
    [{ model_alias: "test-model", modalities: { vision: true } }, true],
    [{ modalities: { vision: false } }, false],
    [{ model_alias: "another-model", modalities: { vision: false } }, undefined],
    [{ modalities: { vision: "false" } }, undefined],
    [{}, undefined],
  ]) {
    props = value;
    assert.equal((await modelContext(cfg.endpoint, cfg.model, 32768)).supportsImages, expected);
  }
});

test("Ollama capabilities remain available when context metadata is absent", async () => {
  let capabilities;
  const { cfg } = await provider((_body, response, _count, request) => response.end(JSON.stringify(request.url === "/api/show"
    ? { capabilities } : { models: [] })), { metadata: true });
  cfg.endpoint.type = "ollama";
  for (const [value, expected] of [[undefined, undefined], [["completion"], false], [["completion", "vision"], true], [[42], undefined]]) {
    capabilities = value;
    assert.equal((await modelContext(cfg.endpoint, cfg.model, 32768)).supportsImages, expected);
  }
});

test("known text-only configuration blocks image requests before network but still permits text", async () => {
  const { server, cfg } = await provider((_body, response) => reply(response, { content: "Text works." }));
  cfg.supportsImages = false;
  for (const options of [cfg, { ...cfg, ollamaContext: 32768 }, { ...cfg, endpoint: { ...cfg.endpoint, type: "anthropic" } }]) {
    await assert.rejects(streamTurn(picture, options, callbacks), error => error instanceof ImageInputUnsupportedError && /Prepare image support/.test(error.message));
  }
  assert.equal(server.requests.length, 0, "No image or tool call reached any provider protocol.");
  assert.equal(picture[0].content[1].type, "image_url", "The source attachment is retained.");
  assert.equal((await streamTurn([{ role: "user", content: "Hello" }], cfg, callbacks)).content, "Text works.");
  assert.equal(server.requests.length, 1);
});

test("unknown or supported image capability preserves image input and does not silently switch models", async () => {
  const { server, cfg } = await provider((_body, response) => reply(response, { content: "Image received." }));
  for (const supportsImages of [undefined, true]) {
    const result = await streamTurn(picture, { ...cfg, supportsImages }, callbacks);
    assert.equal(result.content, "Image received.");
    assert.deepEqual(server.requests.at(-1).messages, picture);
    assert.equal(server.requests.at(-1).model, cfg.model);
  }
});

test("reported missing mmproj returns an actionable error once and preserves unrelated image errors", async () => {
  let message = "image input is not supported - hint: if this is unexpected, you may need to provide the mmproj";
  const { server, cfg } = await provider((_body, response) => {
    response.writeHead(500); response.end(JSON.stringify({ error: { code: 500, message, type: "server_error" } }));
  });
  await assert.rejects(streamTurn(picture, cfg, callbacks), error => error instanceof ImageInputUnsupportedError && /test-model/.test(error.message));
  assert.equal(server.requests.length, 1, "A configuration error is never retried.");
  assert.deepEqual(server.requests[0].messages, picture);
  message = "unsupported image format: corrupt PNG";
  await assert.rejects(streamTurn(picture, cfg, callbacks), error => !(error instanceof ImageInputUnsupportedError) && /corrupt PNG/.test(error.message));
  assert.equal(server.requests.length, 2);
});
