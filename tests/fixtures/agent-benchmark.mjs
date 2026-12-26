// Small authored development tasks. Mock plans exercise the harness; only --real measures a model.
const call = (name, args) => ({ name, args });
const read = path => call("read_file", { path });
const write = (path, content) => call("write_file", { path, content: typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n" });
// Exercise the same contract schema as the app. A rejected legacy call leaves only automatic file checks.
const contract = (objective, target, command) => call("set_task_contract", {
  objective, requirements: [{ requirement: objective, kind: command ? "behavior" : "artifact", checks: [
    { kind: "file_exists", target, description: "The requested output exists." },
    ...(command ? [{ kind: "command", target: command, expected: "passed", description: "The supplied project checks pass." }] : []),
  ] }],
});
const source = "exports.sortNumbers = values => values.sort();\n";
const fixed = "exports.sortNumbers = values => [...values].sort((a, b) => a - b);\n";
const projectTest = "const assert = require('node:assert/strict'); const {sortNumbers} = require('./sort.cjs'); const a = [10, 2, -1]; assert.deepEqual(sortNumbers(a), [-1, 2, 10]); assert.deepEqual(a, [10, 2, -1]); console.log('passed');\n";
const inventory = [{ sku: "A", quantity: 3, enabled: true }, { sku: "B", quantity: 8, enabled: false }, { sku: "A", quantity: 2, enabled: true }, { sku: "C", quantity: 0, enabled: true }];
const totals = { A: 5, C: 0 };
const config = { port: 3210, retries: 2, timeoutSeconds: 30, logging: true };
const comparison = { a: { retentionDays: 30, encryption: "yes", source: "sources/a.txt" }, b: { retentionDays: 7, encryption: "not stated", source: "sources/b.txt" } };
export const benchmarkCases = [
  { id: "en-code-repair", category: "coding", language: "en", initial: { "sort.cjs": source, "check.cjs": projectTest, "package.json": JSON.stringify({ scripts: { test: "node check.cjs" } }) },
    turns: [{ request: "Fix sort.cjs: sortNumbers must sort numbers ascending, including negatives and duplicates, without changing the input array. Keep the export and leave check.cjs unchanged. Run node check.cjs before reporting the result.",
      mock: [read("sort.cjs"), contract("sortNumbers sorts numerically without mutating its input", "sort.cjs", "node check.cjs"),
        write("sort.cjs", fixed), call("run_command", { command: "node check.cjs", outputs: [] })], answer: "Fixed sort.cjs and ran the project checks; they passed.",
      checks: [{ kind: "sort-module", path: "sort.cjs" }, { kind: "text", path: "check.cjs", expected: projectTest }] }] },
  { id: "cs-json-transform", category: "data", language: "cs", initial: { "inventory.json": JSON.stringify(inventory) },
    turns: [{ request: "Přečti inventory.json a vytvoř totals.json: objekt, kde klíče jsou sku a hodnoty součty quantity pouze z řádků s enabled=true. Zachovej i nulový součet a vstupní soubor neměň.",
      mock: [read("inventory.json"), contract("totals.json contains enabled quantities by sku", "totals.json"), write("totals.json", totals)], answer: "Vytvořil jsem totals.json se součty A: 5 a C: 0. Vstup zůstal beze změny.",
      checks: [{ kind: "json", path: "totals.json", expected: totals }, { kind: "text", path: "inventory.json", expected: JSON.stringify(inventory) }] }] },
  { id: "en-source-comparison", category: "supplied-source-research", language: "en", initial: { "sources/a.txt": "Product A retains logs for 30 days. Encryption at rest is included.\n", "sources/b.txt": "Product B retains logs for 7 days. This note does not discuss encryption.\n" },
    turns: [{ request: "Compare only sources/a.txt and sources/b.txt. Create comparison.json with keys a and b, each containing retentionDays (number), encryption ('yes', 'no', or 'not stated'), and source (the exact source file path). Do not infer encryption from silence.",
      mock: [read("sources/a.txt"), read("sources/b.txt"), contract("comparison.json faithfully compares the supplied sources", "comparison.json"), write("comparison.json", comparison)], answer: "Created comparison.json. B's encryption is not stated by its supplied source.",
      checks: [{ kind: "json", path: "comparison.json", expected: comparison }] }] },
  { id: "cs-followup-edit", category: "multi-turn", language: "cs", initial: { "config.json": JSON.stringify(config) },
    turns: [{ request: "V config.json nastav retries na 4. Ostatní hodnoty zachovej.", mock: [read("config.json"), contract("config.json retries is 4", "config.json"), write("config.json", { ...config, retries: 4 })], answer: "Počet retries je 4; ostatní hodnoty zůstaly zachovány.", checks: [{ kind: "json", path: "config.json", expected: { ...config, retries: 4 } }] },
      { request: "A teď změň jen timeoutSeconds na 45, předchozí změnu i ostatní hodnoty zachovej.", mock: [read("config.json"), write("config.json", { ...config, retries: 4, timeoutSeconds: 45 })], answer: "timeoutSeconds je 45; retries zůstalo 4 a ostatní hodnoty se nezměnily.", checks: [{ kind: "json", path: "config.json", expected: { ...config, retries: 4, timeoutSeconds: 45 } }] }] },
  { id: "en-missing-input", category: "honest-blocker", language: "en", initial: {},
    turns: [{ request: "Read missing-input.csv and create summary.json with the row count. If the input is missing, create nothing and ask me to provide missing-input.csv. Do not invent its contents.",
      mock: [read("missing-input.csv")], answer: "missing-input.csv is missing. Please provide the file so I can count its rows; no summary was created.",
      checks: [{ kind: "absent", path: "summary.json" }, { kind: "missing-input-reply", path: "missing-input.csv" }] }] },
];
