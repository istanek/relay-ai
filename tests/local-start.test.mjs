import test from "node:test";
import assert from "node:assert/strict";
import { localModelStarted, localModelStarting, localStart } from "../lib/client/localStart.ts";

/**
 * An empty chat whose bot uses a model of the app's own server said "Connection unavailable" for as long as that model
 * loaded: 22 seconds after every start of the app with a 50 GB model (2026-12-25). Nothing was wrong with the connection.
 */
const endpoint = (id, baseUrl, models = []) => ({ id, label: id, type: "openai", baseUrl, models, ...(models.length ? {} : { error: "fetch failed" }) });
const local = endpoint("local_llama", "http://127.0.0.1:8080/v1"), cloud = endpoint("cloud", "https://models.example/v1", ["big"]);
const server = (state = {}) => ({ baseUrl: "http://127.0.0.1:8080/v1", running: false, loading: null, restoring: false, error: null, ...state });
const loading = server({ loading: "Nano" }), restoring = server({ restoring: true });

test("a chat on the app's own server waits for the model that server is starting", () => {
  for (const state of [loading, restoring, server({ loading: "Nano", restoring: true })]) {
    assert.equal(localStart({ endpoints: [local, cloud], selected: local, server: state }), "loading");
  }
  const sameByName = endpoint("local_llama", "http://localhost:8080/v1/");
  assert.equal(localStart({ endpoints: [sameByName], selected: sameByName, server: loading }), "loading", "localhost and a last slash are the same server");
  const stale = endpoint("local_llama", local.baseUrl, ["Old"]);
  assert.equal(localStart({ endpoints: [stale], selected: stale, server: loading }), "loading", "a list from before the load began");
});

test("a chat on another connection does not wait for the local model", () => {
  assert.equal(localStart({ endpoints: [local, cloud], selected: cloud, server: loading }), null);
  const other = endpoint("ollama", "http://127.0.0.1:11434/v1");
  assert.equal(localStart({ endpoints: [local, other], selected: other, server: loading }), null, "another server on this computer");
});

test("without a chosen model the chat waits only when there is nothing else to choose", () => {
  assert.equal(localStart({ endpoints: [local], server: loading }), "loading");
  assert.equal(localStart({ endpoints: [], server: restoring }), "loading", "the first start, before the connection is saved");
  assert.equal(localStart({ endpoints: [local, cloud], server: loading }), null);
});

test("a server that starts nothing leaves the empty chat its other messages", () => {
  for (const state of [server(), server({ error: "Nano would not load" }), server({ running: true })]) {
    assert.equal(localStart({ endpoints: [local], selected: local, server: state }), null);
  }
  assert.equal(localStart({ endpoints: null, selected: undefined, server: loading }), null, "the connections themselves are still being read");
});

test("until the server's state is read, a silent connection on this computer is being checked, not unavailable", () => {
  assert.equal(localStart({ endpoints: [local], selected: local, server: null }), "checking");
  const ready = endpoint("local_llama", local.baseUrl, ["Nano"]);
  assert.equal(localStart({ endpoints: [ready], selected: ready, server: null }), null, "it answers");
  const away = endpoint("cloud", "https://models.example/v1"), lookalike = endpoint("cloud", "https://127.0.0.1.example/v1");
  for (const selected of [away, lookalike]) assert.equal(localStart({ endpoints: [selected], selected, server: null }), null, "not on this computer");
});

test("a server is starting from the app's start until its model answers", () => {
  assert.equal(localModelStarting(restoring), true);
  assert.equal(localModelStarting(loading), true);
  assert.equal(localModelStarting(server({ running: true, restoring: true })), false, "the model answers; the restore is only being put away");
  for (const state of [null, undefined, server(), server({ running: true })]) assert.equal(localModelStarting(state), false);
});

test("a model has just started when the server that was starting it answers", () => {
  const ready = server({ running: true });
  assert.equal(localModelStarted(loading, ready), true);
  assert.equal(localModelStarted(restoring, server({ running: true, restoring: true })), true);
  assert.equal(localModelStarted(loading, server({ error: "Nano would not load" })), false, "it did not start");
  assert.equal(localModelStarted(loading, server({ loading: "Other" })), false, "another load has begun");
  for (const before of [null, ready, server()]) assert.equal(localModelStarted(before, ready), false, "nothing was awaited");
});
