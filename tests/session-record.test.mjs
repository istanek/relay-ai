// Every way the app can end leaves a record: a session that never recorded its end is named by the next start.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { beginSession, endSession } from "../electron/session-record.js";

test("a session that ended properly leaves nothing for the next start to report", () => {
  const temp = tempWorkspace();
  try {
    assert.equal(beginSession(temp.path, { pid: 100, started: "2026-11-11T08:10:41.008Z" }), null);
    endSession(temp.path, 100);
    assert.ok(!existsSync(join(temp.path, "running-session.json")));
    assert.equal(beginSession(temp.path, { pid: 200, started: "2026-11-11T08:26:47.395Z" }), null);
  } finally { temp.cleanup(); }
});

test("a session that was killed or crashed is reported by the next start, once", () => {
  const temp = tempWorkspace();
  try {
    beginSession(temp.path, { pid: 100, started: "2026-11-11T08:10:41.008Z" });
    assert.deepEqual(beginSession(temp.path, { pid: 200, started: "2026-11-11T08:26:47.395Z" }), { pid: 100, started: "2026-11-11T08:10:41.008Z" });
    endSession(temp.path, 200);
    assert.equal(beginSession(temp.path, { pid: 300, started: "2026-11-11T09:00:00.000Z" }), null);
  } finally { temp.cleanup(); }
});

test("ending a session removes only its own marker, and a damaged marker does not stop a start", () => {
  const temp = tempWorkspace();
  try {
    beginSession(temp.path, { pid: 200, started: "later" });
    endSession(temp.path, 100);
    assert.ok(existsSync(join(temp.path, "running-session.json")), "an earlier process exiting late leaves the running one's marker");
    writeFileSync(join(temp.path, "running-session.json"), "{not json");
    assert.equal(beginSession(temp.path, { pid: 300, started: "now" }), null);
    endSession(temp.path, 300);
    assert.ok(!existsSync(join(temp.path, "running-session.json")));
  } finally { temp.cleanup(); }
});
