import { ggufModel } from "./ggufFixture.mjs";
import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb } from "../lib/storage/db.ts";
import { ensureLocalModelConnection } from "../lib/models/localModelConnection.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { POST as loadModel } from "../app/api/local-models/route.ts";
import { GET as modelCatalog } from "../app/api/models/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { llamaOnly } from "./llamaRuntime.mjs";

const initial = { ...process.env };
let temp;
afterEach(() => {
  mock.restoreAll(); syncBuiltinESMExports(); closeDb();
  delete globalThis.sparkChatLlama;
  temp?.cleanup(); temp = undefined;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  temp = tempWorkspace();
  for (const key of Object.keys(process.env)) if (/^(LLM_|LLAMA_|SPARK_)/.test(key)) delete process.env[key];
  useProvider("https://cloud.example/v1");
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18080", LLAMA_SERVER_EXE: process.execPath });
  return process.env.SPARK_CHAT_CONFIG_FILE;
}
const localUrl = "http://127.0.0.1:18080/v1";

test("a fresh install preserves the default Ollama connection and registers llama.cpp persistently", () => {
  const config = setup(); delete process.env.LLM_ENDPOINTS;
  const previous = readConfig().endpoints[0];
  const local = ensureLocalModelConnection(localUrl);
  assert.deepEqual(readConfig().endpoints[0], { ...previous, model: "" });
  assert.equal(previous.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(local.type, "openai");
  assert.equal(resolveEndpoint(local.id).baseUrl, localUrl);
  const saved = readFileSync(config, "utf8");
  assert.match(saved, /LLM_ENDPOINTS=default,local_llama/);
  assert.match(saved, /LLM_LOCAL_LLAMA_URL=http:\/\/127\.0\.0\.1:18080\/v1/);
  for (const key of Object.keys(process.env)) if (key.startsWith("LLM_")) delete process.env[key];
  for (const line of saved.trim().split("\n")) { const index = line.indexOf("="); process.env[line.slice(0,index)] = line.slice(index + 1); }
  assert.equal(resolveEndpoint(local.id).baseUrl, localUrl);
});

test("single-endpoint migration preserves a custom provider and its secret without returning it as local credentials", () => {
  setup(); delete process.env.LLM_ENDPOINTS;
  Object.assign(process.env, { LLM_BASE_URL: "https://custom.example/v1", LLM_TYPE: "openai", LLM_API_KEY: "original-secret", LLM_MODEL: "chosen-model" });
  const previous = readConfig().endpoints[0];
  const local = ensureLocalModelConnection(localUrl);
  assert.deepEqual(readConfig().endpoints[0], { ...previous, model: "" });
  assert.equal(local.apiKey, "not-needed");
  assert.equal(readConfig().defaultModel, "chosen-model");
});

test("cloud settings and colliding local IDs are preserved; repeated loads reuse the same connection", () => {
  const config = setup();
  Object.assign(process.env, { LLM_ENDPOINTS: "test,LOCAL_LLAMA,local-llama-2", LLM_TEST_KEY: "private-cloud-key",
    LLM_LOCAL_LLAMA_URL: "https://other.example/v1", LLM_LOCAL_LLAMA_2_URL: "https://second.example/v1", LLM_LOCAL_LLAMA_3_CONTEXT_TOKENS: "4096" });
  writeFileSync(config, "# keep this\nUNRELATED_SETTING=retained\nLLM_TEST_KEY=private-cloud-key\n");
  const previous = readConfig().endpoints;
  const local = ensureLocalModelConnection(localUrl);
  assert.equal(local.id, "local_llama_3");
  assert.deepEqual(readConfig().endpoints.slice(0,3), previous);
  assert.equal(process.env.LLM_LOCAL_LLAMA_3_CONTEXT_TOKENS, "");
  const saved = readFileSync(config,"utf8");
  assert.match(saved, /UNRELATED_SETTING=retained/);
  assert.deepEqual(ensureLocalModelConnection(localUrl), local);
  assert.equal(readFileSync(config,"utf8"), saved);
});

test("an existing localhost OpenAI connection is reused without writing settings", () => {
  const config = setup(); process.env.LLM_TEST_URL = "http://localhost:18080/v1/";
  process.env.LLM_TEST_LABEL = "My local model";
  assert.equal(ensureLocalModelConnection(localUrl).id, "test");
  assert.equal(existsSync(config), false);
});

test("an Ollama connection at the same address is not mistaken for the llama.cpp OpenAI protocol", () => {
  setup(); process.env.LLM_TEST_URL = localUrl; process.env.LLM_TEST_TYPE = "ollama";
  assert.equal(ensureLocalModelConnection(localUrl).id, "local_llama");
  assert.equal(resolveEndpoint("test").type, "ollama");
  assert.equal(resolveEndpoint("local_llama").type, "openai");
});

test("a full connection list or unwritable config reports how to connect without changing active settings", () => {
  const config = setup();
  const ids = Array.from({length:16}, (_,i) => `c${i}`);
  process.env.LLM_ENDPOINTS = ids.join(",");
  for (const id of ids) process.env[`LLM_${id.toUpperCase()}_URL`] = `https://${id}.example/v1`;
  assert.throws(() => ensureLocalModelConnection(localUrl), /16 entries/);
  assert.equal(existsSync(config), false);
  process.env.LLM_ENDPOINTS = "test";
  mkdirSync(config);
  assert.throws(() => ensureLocalModelConnection(localUrl), /model is loaded.*could not be saved/);
  assert.equal(process.env.LLM_ENDPOINTS, "test");
  assert.equal(process.env.LLM_LOCAL_LLAMA_URL, undefined);
});

// llamaOnly: on Linux POST /api/local-models loads through vLLM, which takes no GGUF.
test("loading a GGUF registers it in the picker catalog and resolves the selected endpoint; failed loads do not", llamaOnly, async () => {
  const config = setup(), modelFolder = join(process.env.SPARK_AGENT_HOME,"models");
  mkdirSync(modelFolder,{recursive:true});
  const file = join(modelFolder,"local-fixture.gguf"); writeFileSync(file,ggufModel());
  let started = false, fail = true;
  const served = "local-fixture";
  mock.method(globalThis,"fetch",async url => {
    if (String(url) === `${localUrl}/models` && started) return Response.json({data:[{id:served}]});
    throw new Error("Offline mock provider");
  });
  mock.method(childProcess,"spawn",() => {
    const child = new EventEmitter(); child.stderr = new EventEmitter();
    child.pid = fail ? undefined : process.pid;
    started = !fail;
    return child;
  });
  syncBuiltinESMExports();
  const request = () => new Request("http://localhost/api/local-models",{method:"POST",headers:{"content-type":"application/json",origin:"http://localhost"},body:JSON.stringify({file})});
  const failed = await (await loadModel(request())).json();
  assert.ok(failed.server.error); assert.equal(existsSync(config),false);
  fail = false;
  const response = await loadModel(request()); assert.equal(response.status,200);
  const loaded = await response.json(); assert.equal(loaded.server.model,served); assert.equal(loaded.server.error,null);
  assert.equal(loaded.connection.baseUrl,localUrl); assert.equal(loaded.connection.keyConfigured,false);
  assert.equal(JSON.stringify(loaded).includes("apiKey"),false);
  const catalog = await (await modelCatalog()).json();
  const local = catalog.endpoints.find(endpoint => endpoint.baseUrl === loaded.server.baseUrl);
  assert.deepEqual(local.models,[served]); assert.equal(local.error,null);
  assert.equal(resolveEndpoint(local.id).baseUrl,loaded.server.baseUrl);
  assert.equal(readConfig().endpoints.find(endpoint => endpoint.id === "test").baseUrl,"https://cloud.example/v1");
  assert.equal(JSON.stringify(catalog).includes("apiKey"),false);
});
