import test from "node:test";
import assert from "node:assert/strict";
import { assessTaskModel } from "../lib/taskModelAdvice.ts";

const endpoint = (id, baseUrl, models, extra = {}) => ({ id, label: id, type: "openai", baseUrl, models, error: null, ...extra });
const local = endpoint("local", "http://127.0.0.1:8080/v1", ["small:3b"]);
const cloud = endpoint("cloud", "https://ollama.com/v1", ["cloud-chat", "other-chat"]);
const choice = { endpoint: "local", model: "small:3b" };
const message = "Coordinate several agents to design, implement and review this application.";
const input = (overrides = {}) => ({ message, choice, endpoints: [local, cloud], ...overrides });

test("multi-step local task offers available cloud choices without changing selection or ranking quality", () => {
  const original = input(), before = JSON.stringify(original);
  const advice = assessTaskModel(original);
  assert.deepEqual(advice.alternatives, [{ endpoint: "cloud", model: "cloud-chat" }, { endpoint: "cloud", model: "other-chat" }]);
  assert.equal(advice.smallModel, true);
  assert.match(advice.reason, /keep it or choose/);
  assert.doesNotMatch(advice.reason, /better|stronger|recommended/i);
  assert.equal(JSON.stringify(original), before);
});

test("simple drafts, missing choices and existing cloud choices receive no local-model advice", () => {
  for (const message of ["", "Hi", "Explain this function", "- Red\n- Green\n- Blue"]) assert.equal(assessTaskModel(input({ message })), null, message);
  assert.equal(assessTaskModel(input({ choice: null })), null);
  assert.equal(assessTaskModel(input({ endpoints: null })), null);
  assert.equal(assessTaskModel(input({ choice: { endpoint: "missing", model: "3b" } })), null);
  assert.equal(assessTaskModel(input({ choice: { endpoint: "cloud", model: "cloud-chat" } })), null);
});

test("long drafts, substantive numbered steps and Czech delegation can trigger the advisory", () => {
  for (const message of ["Explain this detailed requirement. ".repeat(40), "1. Read the provided requirements\n2. Build an accessible interface\n3. Verify persistence after reload", "Rozděl práci a deleguj úkoly mezi agenty.", "Vyzkoušej komunikaci subagentů."]) {
    assert.ok(assessTaskModel(input({ message })), message);
  }
});

test("LAN, Tailscale, local DNS and IPv6 are local; unrelated public servers are not", () => {
  for (const host of ["localhost", "10.2.3.4", "172.20.1.2", "192.168.1.8", "100.109.150.27", "gpu-box", "gpu.local", "[::1]", "[fd12:3456::1]"]) {
    assert.ok(assessTaskModel(input({ endpoints: [endpoint("local", `http://${host}:8080/v1`, [choice.model]), cloud] })), host);
  }
  for (const baseUrl of ["https://own-server.example/v1", "http://172.32.1.2:8080/v1", "broken-url", "file:///models"]) {
    assert.equal(assessTaskModel(input({ endpoints: [endpoint("local", baseUrl, [choice.model]), cloud] })), null, baseUrl);
  }
});

test("only exact known HTTPS hosted providers supply alternatives", () => {
  for (const host of ["ollama.com", "api.openai.com", "api.anthropic.com", "api.x.ai", "openrouter.ai"]) {
    assert.ok(assessTaskModel(input({ endpoints: [local, endpoint("remote", `https://${host}/v1`, ["chat-model"])] })), host);
  }
  for (const baseUrl of ["https://ollama.com.evil.example/v1", "https://api.openai.com@evil.example/v1", "https://cloud.example/v1", "http://ollama.com/v1", "https://ollama.com:8443/v1", "https://user:pass@ollama.com/v1", "https://api.openai.com./v1"]) {
    assert.equal(assessTaskModel(input({ endpoints: [local, endpoint("remote", baseUrl, ["chat-model"])] })), null, baseUrl);
  }
});

test("unavailable, empty and clearly non-chat catalogs do not create an offer", () => {
  assert.equal(assessTaskModel(input({ endpoints: [local, { ...cloud, error: "Offline" }] })), null);
  assert.equal(assessTaskModel(input({ endpoints: [local, { ...cloud, models: [] }] })), null);
  const nonChat = ["", "  ", "text-embedding-3-small", "nomic-embed-text", "qwen3-embedding:8b", "rerank-v3.5", "whisper-1", "tts-1", "dall-e-3", "gpt-image-1", "imagen-4", "stable-diffusion-xl", "flux.1-dev"];
  assert.equal(assessTaskModel(input({ endpoints: [local, { ...cloud, models: nonChat }] })), null);
  assert.deepEqual(assessTaskModel(input({ endpoints: [local, { ...cloud, models: [...nonChat, "vision-language-chat"] }] })).alternatives, [{ endpoint: "cloud", model: "vision-language-chat" }]);
});

test("available pins appear first, unavailable pins disappear and duplicates do not mutate the catalog", () => {
  const endpoints = [local, { ...cloud, models: ["cloud-chat", "other-chat", "cloud-chat"] }, endpoint("second", "https://api.openai.com/v1", ["third-chat"])];
  const pinnedModels = [{ endpoint: "missing", model: "gone" }, { endpoint: "second", model: "third-chat" }, { endpoint: "cloud", model: "other-chat" }, { endpoint: "second", model: "third-chat" }];
  const original = JSON.stringify({ endpoints, pinnedModels });
  assert.deepEqual(assessTaskModel(input({ endpoints, pinnedModels })).alternatives, [pinnedModels[1], pinnedModels[2], { endpoint: "cloud", model: "cloud-chat" }]);
  assert.equal(JSON.stringify({ endpoints, pinnedModels }), original);
});

test("small named model hint respects total MoE size and never guesses from unknown names", () => {
  for (const model of ["tiny:0.5b", "vendor/chat-1.5B-Q4", "chat-8B-instruct"]) {
    assert.equal(assessTaskModel(input({ choice: { ...choice, model } })).smallModel, true, model);
  }
  for (const model of ["Qwen3.6-35B-A3B-UD-Q4_K_M", "mixtral-8x7B-instruct", "chat-27B-Q4", "custom-local-model", "model-A3B", "model-0B"]) {
    const advice = assessTaskModel(input({ choice: { ...choice, model } }));
    assert.equal(advice.smallModel, false, model);
    assert.doesNotMatch(advice.reason, /small/i);
  }
});
