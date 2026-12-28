// How a file the user named as an input counts as worked with (incompleteInputs in lib/review/artifactVerification.ts,
// lib/harness/inputUse.ts). Seen on 2026-12-27 with 3.7.0: a script summed a table, the file it wrote was right, and the
// run ended as "Needs review" with an empty answer, because the agent had not read the table itself with read_file.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addAttachment, addMessage, closeDb, createConversation, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { completionFailures } from "../lib/review/artifactVerification.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { deliveryRequirements } from "../lib/harness/deliveryRequirements.ts";
import { callUsesInput, namesFile } from "../lib/harness/inputUse.ts";
import { evidenceGuidance } from "../lib/prompt/runContext.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});

const write = (path, content, purpose) => ({ name: "write_file", args: { path, content, expected_hash: "", ...(purpose ? { purpose } : {}) } });
const command = (text, outputs) => ({ name: "run_command", args: { command: text, ...(outputs ? { outputs } : {}) } });
const SUM = "import{readFileSync,writeFileSync}from'node:fs';const t={};for(const l of readFileSync('sales.csv','utf8').trim().split('\\n').slice(1))"
  + "{const[r,a]=l.split(',');t[r]=(t[r]||0)+Number(a)}writeFileSync('totals.csv','region,amount\\n'+Object.keys(t).sort().map(k=>k+','+t[k]).join('\\n')+'\\n');";
const table = rows => "region,amount\n" + Array.from({ length: rows }, (_, i) => `R${i % 4},${i}`).join("\n") + "\n";
const REQUEST = "Create totals.csv from sales.csv. Sum amount by region.";
const DONE = "Done. I created totals.csv with the sums by region.";

/** One run over a scripted model: each step is a list of calls or an answer; the last step repeats. */
async function run(request, steps, prepare = () => {}, attached = []) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  let step = 0;
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Files" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    const scripted = steps[Math.min(step++, steps.length - 1)];
    const now = typeof scripted === "function" ? scripted(temp.path) : scripted;
    return reply(response, typeof now === "string" ? { content: now } : { calls: now });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), LLM_MAX_ROUNDS: "10" });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env"); saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  prepare(temp.path);
  const conversation = createConversation("Inputs", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  const asked = addMessage(conversation.id, "user", request, { runId: entry.run.id });
  for (const file of attached) addAttachment(asked.id, { mime: "text/csv", kind: "document", data: "", ...file });
  const outcome = await executeRun(entry, () => {}, { maxRounds: 10 });
  return { ...outcome, notes: listMessages(conversation.id).map(row => row.runtime_note ?? "").filter(note => /^TASK NOT FINISHED/.test(note)) };
}

for (const [name, steps, rows = 50] of [
  ["a script that opens it by name", [[command("node sum.mjs", ["totals.csv"])], DONE]],
  ["a script and a table larger than read_file takes", [[command("node sum.mjs", ["totals.csv"])], DONE], 300_000],
  ["a script the run wrote and removed again", [[write("work.mjs", SUM, "temporary")], [command("node work.mjs", ["totals.csv"])],
    root => { rmSync(join(root, "work.mjs"), { force: true }); return DONE; }]],
  ["a command that names it", [[command("node by-name.mjs sales.csv", ["totals.csv"])], DONE]],
]) test(`a table is worked with through ${name}`, async () => {
  const result = await run(REQUEST, steps, root => {
    writeFileSync(join(root, "sales.csv"), table(rows));
    writeFileSync(join(root, "sum.mjs"), SUM);
    writeFileSync(join(root, "by-name.mjs"), SUM.replace("'sales.csv'", "process.argv[2]"));
  });
  assert.equal(result.run.status, "completed", result.run.error);
  assert.equal(result.answer, DONE);
  assert.deepEqual(result.notes, []);
});

test("a file read_file cannot open is read by a command, and the request to do so says how", async () => {
  const answer = "Done. I created report.md.";
  const steps = [[{ name: "read_file", args: { path: "data.xlsx" } }], [write("report.md", "# Report")], answer,
    [command("node -e \"console.log(require('fs').readFileSync('data.xlsx').length)\"", [])], answer];
  const result = await run("Create report.md from data.xlsx.", steps, root => writeFileSync(join(root, "data.xlsx"), Buffer.from("504b0304140000000800000000ff00", "hex")));
  assert.equal(result.run.status, "completed", result.run.error);
  assert.equal(result.answer, answer);
  assert.equal(result.notes.length, 1);
  assert.match(result.notes[0], /data\.xlsx/);
  assert.match(result.notes[0], /binary or large file run a command/);
});

test("a file attached to the request was given to the agent, wherever its copy is kept", async () => {
  const result = await run(REQUEST, [[write("totals.csv", "region,amount\nR0,1\n")], DONE], undefined, [{ name: "sales.csv", text: "region,amount\nR0,1\n" }]);
  assert.equal(result.run.status, "completed", result.run.error);
});

test("a file found in a folder below is the one the user meant when none stands at the named place", async () => {
  const steps = [[{ name: "read_file", args: { path: "exports/sales.csv" } }], [write("totals.csv", "region,amount\nR0,0\n")], DONE];
  const below = root => { mkdirSync(join(root, "exports")); writeFileSync(join(root, "exports", "sales.csv"), table(1)); };
  assert.equal((await run(REQUEST, steps, below)).run.status, "completed");
  const both = await run(REQUEST, steps, root => { below(root); writeFileSync(join(root, "sales.csv"), table(9)); });
  assert.equal(both.run.status, "needs_review", "a file of the same name elsewhere is a different input");
  assert.match(both.run.error, /sales\.csv/);
});

test("a library or a site named after 'using' is no input file", async () => {
  const result = await run("Create index.html using Three.js.", [[write("index.html", "<!doctype html><title>Cube</title><p>Cube</p>")], "The page is ready in index.html."]);
  assert.doesNotMatch(result.run.error ?? "", /Three\.js/);
  const inputs = (request, output, files = []) => deliveryRequirements([request], [output], undefined, path => files.includes(path)).inputs;
  assert.deepEqual(inputs("Write server.js using Node.js and Socket.io.", "server.js"), []);
  assert.deepEqual(inputs("Create notes.md from docs.python.org.", "notes.md"), []);
  assert.deepEqual(inputs("Create chart.html from data.json using Chart.js.", "chart.html"), ["data.json"]);
  assert.deepEqual(inputs("Create bundle.js from main.js.", "bundle.js", ["main.js"]), ["main.js"]);
  assert.deepEqual(inputs("Create out.txt from `events.dat` and raw/log.bin.", "out.txt"), ["events.dat", "raw/log.bin"]);
  assert.match(evidenceGuidance(["Create report.md from sales.csv."], new Set(), new Set(["read_file", "run_command"]), false), /sales\.csv/);
  assert.equal(evidenceGuidance(["Create index.html using Three.js."], new Set(), new Set(["read_file"]), false, () => false), "");
});

for (const [name, calls] of [
  ["nothing opened it", []],
  ["it was only listed", [command("ls sales.csv")]],
  ["only its first lines were shown", [command("head -n 3 sales.csv")]],
  ["the command that names it failed", [command("node -e \"require('fs').readFileSync('sales.csv');process.exit(3)\"")]],
]) test(`made-up totals are not completed when ${name}`, async () => {
  const steps = [...(calls.length ? [calls] : []), [write("totals.csv", "region,amount\nR0,1\n")], DONE];
  const result = await run(REQUEST, steps, root => writeFileSync(join(root, "sales.csv"), table(50)));
  assert.equal(result.run.status, "needs_review");
  assert.match(result.run.error, /sales\.csv/);
  assert.equal(result.answer, "");
});

test("what a teammate of the same task read or ran counts, another task's does not", async () => {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  process.env.SPARK_CHAT_DB = join(temp.path, "chat.sqlite");
  writeFileSync(join(temp.path, "sales.csv"), "a,b\n1,2\n"); writeFileSync(join(temp.path, "totals.csv"), "a,b\n1,2\n");
  const owner = createConversation("Owner", "spark"), entry = beginRun(owner.id, temp.path, "test", "test-model");
  addMessage(owner.id, "user", REQUEST, { runId: entry.run.id });
  const work = (title, options) => {
    const chat = createConversation(title, "spark"), run = beginRun(chat.id, temp.path, "test", "test-model", undefined, options);
    addMessage(chat.id, "assistant", "", { runId: run.run.id, toolCalls: JSON.stringify([{ id: "c1", type: "function",
      function: { name: "run_command", arguments: JSON.stringify({ command: "python sum.py sales.csv" }) } }]) });
    addMessage(chat.id, "tool", JSON.stringify({ command: "python sum.py sales.csv", exitCode: 0 }), { runId: run.run.id, name: "run_command", toolCallId: "c1" });
    cleanups.push(() => run.dispose());
  };
  const unread = async () => (await completionFailures(owner.id, entry.run.id, temp.path, false)).unreadInputs;
  cleanups.push(() => entry.dispose());
  work("Another task");
  assert.deepEqual(await unread(), ["sales.csv"]);
  work("A teammate", { parentRunId: entry.run.id });
  assert.deepEqual(await unread(), []);
});

test("a file is recognised by its name, its folder and the ways a command can point at it", () => {
  const root = process.platform === "win32" ? "C:\\work" : "/work";
  const named = (text, target, exact = true) => namesFile(text, target, root, exact);
  for (const text of ["python x.py sales.csv", "Import-Csv .\\sales.csv", "open('../sales.csv')", 'open("$DIR/sales.csv")', "cat *.csv", "glob('data/*.csv')",
    "name.endswith('.csv')", `type ${root}${process.platform === "win32" ? "\\" : "/"}sales.csv`, "--input=sales.csv"]) assert.ok(named(text, "sales.csv"), text);
  for (const text of ["presales.csv", "sales.csv.bak", "old/sales.csv", "totals.csv", "sales"]) assert.equal(named(text, "sales.csv"), false, text);
  assert.ok(named("old/sales.csv", "sales.csv", false), "nothing stands at the named place");
  assert.ok(named("data/sales.csv", "data/sales.csv") && named("sales.csv", "data/sales.csv"));
  assert.equal(named("old/sales.csv", "data/sales.csv"), false);
});

test("a call uses an input through its arguments, the script it runs or a script of the package", () => {
  const files = { "package.json": '{"scripts":{"totals":"node tools/sum.mjs"}}', "tools/sum.mjs": "import './open.mjs'", "job.py": "pd.read_csv('sales.csv')", "other.py": "print(1)" };
  const uses = (name, args, result = "", present = true) => callUsesInput({ name, arguments: JSON.stringify(args), result }, "sales.csv", { root: "/work", present, text: path => files[path] ?? "" });
  assert.ok(uses("run_command", { command: "python job.py" }));
  assert.equal(uses("run_command", { command: "python other.py" }), false);
  assert.equal(uses("run_command", { command: "npm run totals" }), false);
  for (const some of ["cat sales.csv | head -5", "Get-Content sales.csv -TotalCount 5", "Import-Csv .\\sales.csv | Select-Object -First 3", "Test-Path sales.csv; echo sales.csv"]) {
    assert.equal(uses("run_command", { command: some }), false, some);
  }
  for (const all of ["Import-Csv sales.csv | Sort-Object amount | Select-Object -First 10 | Export-Csv totals.csv", "sort sales.csv | head -10 > totals.csv", "ls; python -c \"open('sales.csv')\""]) {
    assert.ok(uses("run_command", { command: all }), all);
  }
  files["tools/sum.mjs"] = "readFileSync('sales.csv')";
  assert.ok(uses("run_command", { command: "npm run totals" }));
  assert.ok(uses("mcp_call", { server: "excel", tool: "read", arguments: '{"path":"sales.csv"}' }));
  assert.equal(uses("mcp_call", { server: "drive", tool: "read", arguments: '{"id":"9"}' }, "sales.csv\na,b"), false);
  assert.ok(uses("mcp_call", { server: "drive", tool: "read", arguments: '{"id":"9"}' }, "sales.csv\na,b", false), "it is not in the workspace, so what was read elsewhere counts");
  for (const name of ["write_file", "list_files", "search_files", "update_plan"]) assert.equal(uses(name, { path: "sales.csv" }), false, name);
  assert.equal(uses("computer_files", { action: "list", path: "sales.csv" }), false);
});
