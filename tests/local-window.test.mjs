import test from "node:test";
import assert from "node:assert/strict";
import { describeLocalWindow, memoryWindow, requestedWindow } from "../lib/models/localWindow.ts";

const GiB = 1024 ** 3;
const facts = (extra = {}) => ({ setting: null, legacy: null, agent: 262144, model: "coder", trained: 262144, launched: null, reported: null, slots: null, memory: null, ...extra });

test("the server is asked for the connection's window, else LLAMA_MAX_CTX, else the Agent setting", () => {
  assert.deepEqual(requestedWindow(facts({ setting: 131072, legacy: 32768 })), { tokens: 131072, source: "setting" });
  assert.deepEqual(requestedWindow(facts({ legacy: 32768 })), { tokens: 32768, source: "legacy" });
  assert.deepEqual(requestedWindow(facts()), { tokens: 262144, source: "agent" });
});

test("what limits the agent's window on the local connection", () => {
  const cases = [
    // The owner's machine: LLAMA_MAX_CTX=32768 under a 256k Agent setting, a 256k model running at 32k.
    [facts({ legacy: 32768, launched: 32768, reported: 32768 }), 32768, ["legacy"], false],
    [facts({ setting: 131072 }), 131072, ["setting"], false],
    // Saved, but the running server still holds its old window until the model is loaded again.
    [facts({ setting: 131072, launched: 32768, reported: 32768 }), 32768, ["server"], true],
    [facts({ setting: 65536, launched: 262144, reported: 262144 }), 65536, ["setting"], true],
    [facts({ agent: 32768 }), 32768, ["agent"], false],
    // The server may start larger than the Agent's window (room for workers); the agent keeps its setting.
    [facts({ agent: 32768, setting: 131072 }), 32768, ["agent"], false],
    [facts({ trained: 8192 }), 8192, ["trained"], false],
    [facts({ setting: 131072, agent: 131072 }), 131072, ["setting", "agent"], false],
    [facts({ trained: null, model: null }), 262144, ["agent"], false],
    // Four slots without unified KV split --ctx-size: each request gets a quarter. The server runs what a load would start
    // now, so no reload helps; the server's own window limits the agent.
    [facts({ legacy: 32768, launched: 32768, reported: 8192, slots: 4 }), 8192, ["server"], false],
    [facts({ setting: 65536, launched: 32768, reported: 8192, slots: 4 }), 8192, ["server"], true],
  ];
  for (const [input, window, limits, reload] of cases) {
    const view = describeLocalWindow(input);
    assert.deepEqual([view.window, view.limits, view.reloadNeeded], [window, limits, reload], JSON.stringify(input));
  }
  assert.equal(describeLocalWindow(facts({ agent: 32768, setting: 131072 })).launch.tokens, 131072);
  assert.deepEqual(describeLocalWindow(facts({ trained: 8192, setting: 131072 })).launch, { tokens: 8192, limit: "trained" });
  assert.equal(describeLocalWindow(facts({ legacy: 32768, launched: 32768, reported: 8192, slots: 4 })).splitSlots, true);
  assert.equal(describeLocalWindow(facts({ legacy: 32768, launched: 32768, reported: 32768, slots: 4 })).splitSlots, false, "unified KV: the slots share it");
});

test("the memory estimate names the largest window within the planning budget", () => {
  const memory = { baseBytes: 41 * GiB, perToken: 24576, budget: 43.5 * GiB };
  assert.equal(memoryWindow(memory, 262144), 108544, "2.5 GiB of cache at 24 KiB per token, in whole 1,024-token steps");
  assert.equal(memoryWindow(memory, 65536), 65536, "never above the trained context");
  assert.equal(memoryWindow({ ...memory, budget: 40 * GiB }, 262144), 0, "the model alone is above the budget");
  assert.equal(memoryWindow(null, 262144), null);
  const view = describeLocalWindow(facts({ setting: 131072, memory }));
  assert.equal(view.memoryAbove, true); assert.equal(view.memoryBytes, 41 * GiB + 24576 * 131072); assert.equal(view.memoryFull, false);
  assert.equal(describeLocalWindow(facts({ setting: 65536, memory })).memoryAbove, false);
  assert.deepEqual([describeLocalWindow(facts({ memory: { ...memory, budget: 40 * GiB } })).memoryFit, describeLocalWindow(facts({ memory: { ...memory, budget: 40 * GiB } })).memoryFull], [0, true]);
  assert.equal(describeLocalWindow(facts({ memory: { ...memory, budget: 41 * GiB + 1000 } })).memoryFull, false, "below 1,024 tokens of room, but not above the budget");
});
