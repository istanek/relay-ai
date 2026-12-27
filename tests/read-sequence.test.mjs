import assert from "node:assert/strict";
import test from "node:test";
import { readProgress } from "../lib/harness/readSequence.ts";

const request = "Start with log/a, then follow each TARGET link using read_file until STOP. "
  + "Record every TAG value. Return only the two TAG values in order separated by spaces.";
const read = (path, content, complete = true) => ({ path, content, complete });
const first = read("log/a", "TAG first\r\nTARGET log/b");
const last = read("log/b", "TAG second\nSTOP");

test("only complete, consecutive observations advance a declared sequence", () => {
  const progress = readProgress(request, [last, read("log/a", "STOP", false), first, first, read("log/b", "STOP", false)]);
  assert.equal(progress.reached, false);
  assert.equal(progress.count, 1);
  assert.equal(progress.pending, "log/b");
  assert.deepEqual(progress.values, ["first"]);
  const done = readProgress(request, [first, last]);
  assert.equal(done.reached, true);
  assert.equal(done.exact, true);
  assert.deepEqual(done.values, ["first", "second"]);
  assert.equal(done.problem, undefined);
});

test("conflicting, out of scope and cyclic links cannot authorize a next step", () => {
  for (const text of ["TARGET log/a", "TARGET log/c\nTARGET log/d", "TARGET ../outside", "TARGET /a", "STOP\nTARGET log/c", "TAG STOP"]) {
    const progress = readProgress(request, [first, read("log/b", text)]);
    assert.equal(progress.reached, false);
    assert.match(progress.problem, /reference/);
  }
  assert.match(readProgress(request, [first, last, read("log/a", "STOP")]).problem, /changed/);
  assert.match(readProgress(request, [first, read("log/b", "STOP")]).problem, /number of values/);
  assert.match(readProgress(request, [first, read("log/b", "TAG too many words\nSTOP")]).problem, /unambiguously/);
});

test("a free-form report stays free-form and examples do not impose an output format", () => {
  const free = request.split("Return only")[0] + "Summarize these tags.";
  assert.equal(readProgress(free, [first, last]).exact, false);
  assert.equal(readProgress("Example\n" + "~~~\n" + request + "\n~~~", [first]), undefined);
});
