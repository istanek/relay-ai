import test from "node:test";
import assert from "node:assert/strict";
import { receiptWithCurrentOperations } from "../lib/storage/runOperationView.ts";

const operation = { id: "old-image", tool: "generate_image", state: "outcome_unknown", started: 10, ended: 20, detail: "Old uncertainty" };
test("settled operation projection keeps the historical verification and all other receipt evidence", () => {
  const receipt = { status: "stopped", objective: "Old task", contract: { runId: "old-run", checks: ["old check"] },
    verification: { checkedAt: 19, passed: false, artifacts: [{ path: "old.html", sha256: "historical-hash" }] },
    changes: [], failures: [{ tool: "generate_image", detail: "Original cancelled result" }], operations: [operation] };
  const saved = JSON.stringify(receipt);
  const current = { ...operation, state: "remote_outcome_unknown", detail: "Stopped locally" };
  const projected = JSON.parse(receiptWithCurrentOperations(saved, [current]));
  assert.deepEqual(projected.operations, [current]);
  const { operations: ignored, ...evidence } = projected;
  const { operations: originalOperations, ...originalEvidence } = receipt;
  assert.deepEqual(evidence, originalEvidence);
  assert.equal(saved, JSON.stringify(receipt), "Read projection must not mutate stored receipt evidence");
});

test("missing ledger evidence cannot silently clear an unresolved receipt operation", () => {
  const saved = JSON.stringify({ operations: [operation] });
  assert.deepEqual(JSON.parse(receiptWithCurrentOperations(saved, [])).operations, [operation]);
  const active = { ...operation, id: "another-active-operation", state: "executing", ended: null };
  assert.deepEqual(JSON.parse(receiptWithCurrentOperations(saved, [active])).operations, [operation, active]);
});

test("malformed historical receipts are preserved by the read projection", () => {
  for (const saved of ["{", "null", "[]", "17"]) assert.equal(receiptWithCurrentOperations(saved, [operation]), saved);
});
