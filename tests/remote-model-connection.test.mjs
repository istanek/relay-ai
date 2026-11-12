import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { appendRemoteConnection, emptyRemoteConnectionForm, hasRemoteConnectionForm, nextRemoteConnectionId, remoteConnectionFromForm, remoteModelUrl, remoteServerUrl } from "../lib/client/remoteModelConnection.ts";
import { resolveConnectionDraft, connectionConfigValues } from "../lib/models/connections.ts";

const initial = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

test("remote model URLs support MagicDNS, tailnet IPv4 and IPv6 without interpreting a host as a path", () => {
  assert.equal(remoteModelUrl("spark.example.ts.net.", "ollama"), "http://spark.example.ts.net:11434/v1");
  assert.equal(remoteModelUrl("100.64.0.20", "llama"), "http://100.64.0.20:8080/v1");
  assert.equal(remoteModelUrl("fd7a:115c:a1e0::20", "vllm"), "http://[fd7a:115c:a1e0::20]:8000/v1");
  assert.equal(remoteModelUrl("[fd7a:115c:a1e0::20]", "lmstudio"), "http://[fd7a:115c:a1e0::20]:1234/v1");
  for (const host of ["", "https://other.example", "spark/path", "user@spark", "spark?x=y", "spark#fragment", "spark\\path", "spark\nother"])
    assert.throws(() => remoteModelUrl(host, "ollama"));
});

test("manual server URLs retain reverse-proxy paths and require credentials in the separate key field", () => {
  assert.equal(remoteServerUrl(" https://spark.example.ts.net/ollama/v1/ "), "https://spark.example.ts.net/ollama/v1");
  assert.equal(remoteServerUrl("http://[fd7a:115c:a1e0::20]:8080/v1"), "http://[fd7a:115c:a1e0::20]:8080/v1");
  for (const url of ["spark:11434/v1", "file:///secret", "https://user:key@server/v1", "https://server/v1?key=secret", "https://server/v1#key", "http://server\n/v1", "http://server\\v1"])
    assert.throws(() => remoteServerUrl(url));
});

test("new remote IDs avoid environment-key collisions including removed but still saved connections", () => {
  const unsaved = [{ id: "local" }], saved = [{ id: "TAILSCALE" }, { id: "tailscale-2" }];
  assert.equal(nextRemoteConnectionId([...unsaved, ...saved]), "tailscale_3");
  Object.assign(process.env, { LLM_ENDPOINTS: "TAILSCALE,tailscale-2", LLM_TAILSCALE_URL: "http://100.64.0.2:8080/v1", LLM_TAILSCALE_KEY: "old-remote-key",
    LLM_TAILSCALE_2_URL: "http://100.64.0.3:8080/v1", LLM_TAILSCALE_2_KEY: "another-remote-key" });
  const resolved = resolveConnectionDraft({ id: nextRemoteConnectionId([...unsaved, ...saved]), label: "New remote", type: "openai", baseUrl: "http://100.64.0.4:8080/v1" });
  assert.equal(resolved.apiKey, "", "a new remote must never inherit a saved connection's key");
});

test("tailnet endpoint persists through ordinary connection config and retains origin-change key protections", () => {
  Object.assign(process.env, { LLM_ENDPOINTS: "tailscale", LLM_TAILSCALE_URL: "http://100.64.0.2:8080/v1", LLM_TAILSCALE_TYPE: "openai", LLM_TAILSCALE_KEY: "isolated-remote-key" });
  const endpoint = { id: "tailscale", label: "Remote Spark", type: "openai", baseUrl: "http://100.64.0.2:8080/v1", contextTokens: null, reasoning: "auto", model: "" };
  const values = connectionConfigValues({ endpoints: [endpoint], defaultModel: "", searchProvider: "duckduckgo", imageEndpoint: "", xSearchEndpoint: "", imageModel: "test", imagePath: "/images/generations", imageSize: "1024x1024" });
  assert.equal(values.LLM_TAILSCALE_URL, endpoint.baseUrl);
  assert.equal(values.LLM_TAILSCALE_KEY, "isolated-remote-key");
  assert.equal(values.LLM_ENDPOINTS, "tailscale");
  assert.throws(() => resolveConnectionDraft({ ...endpoint, baseUrl: "http://100.64.0.99:8080/v1" }), /server address changed/i);
  assert.equal(resolveConnectionDraft({ ...endpoint, baseUrl: "http://100.64.0.99:8080/v1", removeKey: true }).apiKey, "");
});

test("Save settings serializes a pending form into ordinary persisted connections without mutating the baseline", () => {
  const saved = { endpoints: [{ id: "local", label: "Local", type: "openai", baseUrl: "http://localhost:8080/v1" }], defaultModel: "local::existing", searchProvider: "duckduckgo", imageEndpoint: "local", xSearchEndpoint: "", imageModel: "test", imagePath: "/images/generations", imageSize: "1024x1024" };
  const baseline = structuredClone(saved);
  const form = { ...emptyRemoteConnectionForm(), server: "vllm", name: " Remote Spark ", url: " http://100.64.0.4:8000/v1/ ", key: "test-only-remote-key" };
  assert.equal(hasRemoteConnectionForm(form), true);
  const added = appendRemoteConnection(saved, remoteConnectionFromForm(form), [{ id: "tailscale" }, { id: "tailscale-2" }]);
  const values = connectionConfigValues(added.connections);
  assert.deepEqual(saved, baseline, "preparing an HTTP save must not mutate the draft on failure/retry");
  assert.equal(added.endpoint.id, "tailscale_3", "even removed saved connections reserve their old key IDs");
  assert.equal(values.LLM_ENDPOINTS, "local,tailscale_3");
  assert.equal(values.LLM_TAILSCALE_3_LABEL, "Remote Spark");
  assert.equal(values.LLM_TAILSCALE_3_URL, "http://100.64.0.4:8000/v1");
  assert.equal(values.LLM_TAILSCALE_3_KEY, "test-only-remote-key");
  assert.equal(values.LLM_TAILSCALE_3_TYPE, "openai");
  assert.equal(added.connections.defaultModel, saved.defaultModel);
  assert.equal(added.connections.imageEndpoint, saved.imageEndpoint);
  assert.deepEqual(appendRemoteConnection(saved, remoteConnectionFromForm(form), [{ id: "tailscale" }, { id: "tailscale-2" }]).connections, added.connections, "retrying a failed save does not add another connection");
});

test("an empty remote helper is optional; partial entries must validate instead of silently disappearing", () => {
  const form = emptyRemoteConnectionForm();
  assert.equal(hasRemoteConnectionForm(form), false);
  assert.equal(hasRemoteConnectionForm({ ...form, server: "vllm" }), false);
  for (const patch of [{ name: "My server" }, { key: "test-key" }, { url: "file:///wrong" }]) {
    const partial = { ...form, ...patch };
    assert.equal(hasRemoteConnectionForm(partial), true);
    assert.throws(() => remoteConnectionFromForm(partial));
  }
  assert.deepEqual(remoteConnectionFromForm({ ...form, url: "http://100.64.0.3:11434/v1" }), {
    label: "Ollama - Tailscale", type: "ollama", model: "", baseUrl: "http://100.64.0.3:11434/v1",
  });
});

test("Add and Save reject duplicate servers and connection overflow without altering the draft", () => {
  const endpoint = remoteConnectionFromForm({ ...emptyRemoteConnectionForm(), url: "http://100.64.0.4:11434/v1" });
  const connections = { endpoints: [] };
  const added = appendRemoteConnection(connections, endpoint, []);
  assert.throws(() => appendRemoteConnection(added.connections, endpoint, []), /already exists/);
  assert.equal(added.connections.endpoints.length, 1);
  assert.equal(connections.endpoints.length, 0);
  const full = { endpoints: Array.from({ length: 16 }, (_, i) => ({ ...endpoint, id: `server_${i}`, baseUrl: `http://100.64.0.${i + 10}:11434/v1` })) };
  assert.throws(() => appendRemoteConnection(full, endpoint, []), /Remove an unused connection/);
  assert.equal(full.endpoints.length, 16);
});
