import test from "node:test";
import assert from "node:assert/strict";
import { tableSummary } from "../lib/tools/tableSummary.ts";
import { reversedTableMethod, tableExpectations } from "../lib/harness/tableComparison.ts";

const file = { path: "input.csv", content: "item_id,region,qty\n001,E,7\n002,W,-3\n001,W,2\n003,W,9\n",
  startLine: 1, truncated: false };

test("table evidence distinguishes every record from the last record per key without changing the source", () => {
  const summary = tableSummary(file);
  assert.equal(summary.allRows.rows, 4);
  assert.equal(summary.lastRowPerKey.rows, 3);
  assert.equal(summary.lastRowPerKey.key, "item_id");
  assert.deepEqual(summary.lastRowPerKey.breakdown, [{ by: { region: "W" }, count: 3, sums: { qty: 8 } }]);
  assert.deepEqual(tableSummary({ ...file, path: "sample.tsv", content: file.content.replaceAll(",", "\t") }), summary);
});

test("incomplete or ambiguous input never yields partial statistics", () => {
  for (const change of [{ truncated: true }, { startLine: 2 }, { path: "rows.txt" }, { content: 'a,b\n"1,2",3\n4,5' },
    { content: "x,X\n1,2\n3,4" }, { content: "x,y\n1,2\n3" }, { content: "a,b\n" + "1,2\n".repeat(513) }]) {
    assert.equal(tableSummary({ ...file, ...change }), undefined);
  }
  const exact = tableSummary({ ...file, content: "id,region,code\nA,X,003\nB,X,002" });
  assert.equal(exact.allRows.breakdown[0].sums, undefined);
  assert.equal(exact.lastRowPerKey, undefined);
});

test("partition sums apply last occurrence before filtering, preserve ordering and never merge statuses", () => {
  const data = tableSummary({ ...file, path: "log.tsv", content: [
    "event_id\tzone\tflag\tkm\tfee", "A\tWest\tgood\t2\t8", "B\tEast\tgood\t5\t20", "A\tWest\tbad\t7\t4",
    "C\tNorth\tgood\t9\t2", "D\tEast\tgood\t-1\t1", "E\tWest\tbad\t2\t3",
  ].join("\r\n") });
  assert.equal(data.groupedAfter, "lastRowPerKey");
  assert.deepEqual(data.partitions.find(view => view.filterColumn === "flag").slices, [
    { value: "bad", rows: 2, groupedSums: "zone\tkm\tfee\nWest\t9\t7" },
    { value: "good", rows: 3, groupedSums: "zone\tkm\tfee\nEast\t4\t21\nNorth\t9\t2" },
  ]);
});

test("a single explicit filter highlights its computed values and preserves excluded counts", () => {
  const request = "Keep the last row per event_id. Include only paid records. Sum cost by section.";
  const table = { ...file, content: "event_id,section,cost,state\n1,X,2,paid\n2,Y,5,paid\n1,X,9,cancelled\n3,Y,-1,paid" };
  const summary = tableSummary(table, request);
  assert.deepEqual(summary.focus.kept, { value: "paid", rows: 2, groupedSums: "section,cost\nY,4" });
  assert.deepEqual(summary.focus.excluded, [{ value: "cancelled", rows: 1 }]);
  assert.equal(tableSummary(table, request.replace("event_id", "item_id")).focus, undefined);
  assert.equal(tableSummary(table, request + " Exclude rows with section X.").focus, undefined);
});

test("an ordered explanation uses the deduplicated projection and the actual column names", () => {
  const request = "Keep the last row per event_id. Include only paid records. Sum cost by section. "
    + "Use header section,cost sorted by section ascending.";
  const table = { ...file, content: "event_id,section,cost,state\n1,X,2,paid\n2,Y,5,paid\n1,X,9,cancelled\n3,Y,-1,paid" };
  const plan = tableExpectations(request, tableSummary(table), ["output.csv"]);
  assert.equal(plan.expected.get("output.csv"), "section,cost\nY,4");
  assert.equal(plan.method, "First I kept the last row for each event_id. Then I kept only rows with state = paid. "
    + "Finally I summed cost by section and sorted the result by section in ascending order.");
  assert.equal(reversedTableMethod(plan.method), false);
  assert.equal(tableExpectations(request + " Exclude rows with section X.", tableSummary(table), ["output.csv"]), undefined);
});

test("method order is checked independently of correctly quoted data", () => {
  for (const claim of [
    "1. Filtering only paid records\n2. For each event_id, keeping only the last (most recent) record",
    "2) Keeping only the paid records (state = paid)\n3) Keeping only the last record for each event_id",
    "I filtered the data, then kept the last row per key.",
    "I kept the last row after filtering by status.",
    "The records were filtered before deduplication.",
    "First I excluded void entries. I then deduplicated by ID.",
  ]) assert.equal(reversedTableMethod(claim), true, claim);
  for (const claim of [
    "I kept the last row before filtering the records.",
    "I filtered after deduplication and summed the remaining rows.",
    "Before filtering, I selected the last record for each ID.",
    "I did not filter before deduplication.",
    "1. Keep the last row per key\n2. Filter the surviving rows\n3. Calculate totals.",
    "I kept the last row. After that I filtered by state.",
    "The verified result is ready.",
    "The filter applies to the last row of each group.",
  ]) assert.equal(reversedTableMethod(claim), false, claim);
});

test("independent dimensions remain separate in the breakdown", () => {
  const data = tableSummary({ ...file, content: "id,port,action,kg\n1,X,in,2\n2,X,out,10\n3,X,in,3\n4,Y,in,1" });
  assert.deepEqual(data.allRows.counts.action, { in: 3, out: 1 });
  assert.deepEqual(data.allRows.breakdown[0], { by: { port: "X", action: "in" }, count: 2, sums: { kg: 5 } });
});
