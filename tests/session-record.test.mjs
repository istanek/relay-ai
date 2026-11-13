// Every way the app can end leaves a record: a session that never recorded its end is named by the next start.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { beginSession, endSession, uncaughtRecord } from "../electron/session-record.js";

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

test("a client that went away before Next read the request's body is logged as that, not as an error of the app", () => {
  // The error Node's HTTP server raises when the socket of a request nobody listens to closes (abortIncoming); with
  // Next 16.4 that is a POST whose client left after the proxy and before the route read the body.
  const aborted = Object.assign(new Error("aborted"), { code: "ECONNRESET" });
  aborted.stack = "Error: aborted\n    at abortIncoming (node:_http_server:921:17)\n    at socketOnClose (node:_http_server:914:3)";
  const record = uncaughtRecord(aborted);
  assert.deepEqual([record.level, record.event], ["warn", "http.client_aborted"]);
  assert.match(record.fields.note, /before the request body was read/);
  assert.equal(JSON.stringify(record).includes("abortIncoming"), false, "no stack for a known condition");
  // The same words from anywhere else, and any other error, are what they always were.
  const elsewhere = Object.assign(new Error("aborted"), { code: "ECONNRESET" });
  elsewhere.stack = "Error: aborted\n    at TLSSocket.onclose (node:_tls_wrap:1)";
  for (const error of [elsewhere, new TypeError("Cannot read properties of null"), "a thrown string"]) {
    const other = uncaughtRecord(error);
    assert.deepEqual([other.level, other.event], ["error", "app.uncaught_error"]);
    assert.equal(other.fields.error, String(error?.stack ?? error).slice(0, 800));
  }
});
