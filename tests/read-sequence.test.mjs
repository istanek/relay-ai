import assert from "node:assert/strict";
import test from "node:test";
import { readProgress } from "../lib/harness/readSequence.ts";

// The owner removed the traversal solver. A checkpoint measures observed progress
// while the model owns navigation and the answer, regardless of record format.
const request = "Read the archive with read_file until CLOSED.";
const read = (path, content, complete = true) => ({ path, content, complete });

test("only complete observations advance a bounded checkpoint", () => {
  const reads = [read("one", "CLOSED", false), read("two", "NOT_CLOSED"), read("two", "NOT_CLOSED")];
  assert.deepEqual(readProgress(request, reads), { marker: "CLOSED", reached: false, count: 1, last: "two" });
  assert.equal(readProgress(request, [...reads, read("two", "CLOSED")]).reached, true);
  assert.equal(readProgress(request, [read("two", "CLOSED"), ...reads]).reached, false);
});

test("checkpoint data contains no reconstructed answer or next path from a document", () => {
  const prompt = "Read first.log, then follow each ROUTE path with read_file until CLOSED. Collect every TOKEN code. "
    + "Return only the two TOKEN codes in order separated by spaces.";
  const first = read("first.log", "TOKEN secret\nROUTE ../outside.txt");
  const second = read("second.log", "TOKEN other\nCLOSED");
  assert.deepEqual(readProgress(prompt, [first, second]), { marker: "CLOSED", reached: true, count: 2, last: "second.log" });
  assert.equal(readProgress("Example\n~~~\n" + prompt + "\n~~~", [first]), undefined);
});
