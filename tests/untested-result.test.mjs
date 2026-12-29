// A result that no check here can show to work: a SQL query, a pattern, a choice under constraints, without a test named
// by the user. 3.7.0 ended every such task as Needs review and took the answer back where it said "saved". Owner's
// decision of 2026-12-27: the answer is shown with a note that nobody tested it; only a false "it was tested" is stopped.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { claimsProof, evaluateCompletion } from "../lib/harness/completion.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const request = "Write a SQL query that returns customers without orders. Save it to query.sql.";
const sql = "SELECT c.* FROM customers c LEFT JOIN orders o ON o.customer_id = c.id WHERE o.id IS NULL;";
const write = (path, content) => [{ name: "write_file", args: { path, content, expected_hash: "" } }];
const command = text => [{ name: "run_command", args: { command: text, outputs: [] } }];

/** One run over a scripted model: each step is a list of calls or an answer; the last step repeats. */
async function run(steps, asked = request, prepare = () => {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  let step = 0; const bodies = [], events = [];
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Query" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    bodies.push(body);
    const now = steps[Math.min(step++, steps.length - 1)];
    return reply(response, typeof now === "string" ? { content: now } : { calls: now });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), LLM_MAX_ROUNDS: "8" });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env"); saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  prepare(temp.path);
  const chat = createConversation("Query", "spark"), entry = beginRun(chat.id, temp.path, "test", "test-model");
  addMessage(chat.id, "user", asked, { runId: entry.run.id });
  const outcome = await executeRun(entry, event => events.push(event), { maxRounds: 8 });
  const answer = listMessages(chat.id).findLast(row => row.role === "assistant" && row.content);
  return { status: outcome.run.status, error: outcome.run.error, answer: outcome.answer, bodies, row: answer,
    steps: events.filter(event => event.type === "stage" && event.id.startsWith("completion_")),
    notes: events.filter(event => event.type === "correction") };
}

test("a query nobody can test here is delivered, and the note under the answer says that it was not tested", async () => {
  const said = "Done. I saved the query to query.sql. It returns customers without any orders.";
  const result = await run([write("query.sql", sql), said]);
  assert.equal(result.status, "completed", result.error);
  assert.equal(result.answer, said); assert.equal(result.bodies.length, 2, "the model is not asked again");
  const note = "Not tested: no check ran that shows that query.sql does what was asked.";
  assert.deepEqual(result.steps.map(step => [step.label, step.state, step.detail]), [["Result not tested", "unverified", note]]);
  assert.deepEqual(result.notes.map(item => item.reason), [note]);
  assert.deepEqual([result.row.state, result.row.detail], ["done", note], "it stays under the answer after a restart");
});

test("an answer that says the untested query was checked is still stopped and withdrawn", async () => {
  for (const said of ["I saved query.sql and verified it.", "Done. The query is correct.", "All tests passed."]) {
    const result = await run([write("query.sql", sql), said]);
    assert.equal(result.status, "needs_review", said);
    assert.match(result.error, /No independent behavior check for: query\.sql\. The answer says that it was checked\./);
    assert.equal(result.answer, "", said); assert.equal(result.bodies.length, 2);
  }
});

test("a query the agent ran itself may be called tested, and the note says whose test it was", async () => {
  const check = command("node try.mjs query.sql");
  const prepare = root => writeFileSync(join(root, "try.mjs"), "import { readFileSync } from 'node:fs'; console.log(readFileSync(process.argv[2], 'utf8').length);");
  const said = "I saved query.sql and tested it on two sample tables.";
  const result = await run([write("query.sql", sql), check, said], request, prepare);
  assert.equal(result.status, "completed", result.error); assert.equal(result.answer, said);
  assert.equal(result.row.detail, "Not tested independently: only the agent's own commands ran on query.sql, and no other check shows that it does what was asked.");
  // Tried before it was written, or only shown on the screen: that is no try of what is delivered.
  for (const steps of [[command("node try.mjs try.mjs"), write("query.sql", sql)], [write("query.sql", sql), command("cat query.sql")]]) {
    const claimed = await run([...steps, said], request, prepare);
    assert.equal(claimed.status, "needs_review", JSON.stringify(steps));
  }
});

test("a page still gets its browser check, and a test the user named still has to run", async () => {
  const page = await run([write("filter.html", "<title>Filter</title><p>Filter</p>"), "Done."],
    "Create filter.html with an executable filter that must hide paid invoices.");
  assert.equal(page.status, "needs_review"); assert.equal(page.notes.at(-1)?.reason.startsWith("Not tested"), false);
  const named = await run([write("query.sql", sql), "I saved the query."], `${request} Test with \`node try.mjs query.sql\`.`,
    root => writeFileSync(join(root, "try.mjs"), "process.exit(0);"));
  assert.equal(named.status, "needs_review");
  assert.match(named.error, /No independent behavior check for: query\.sql\./);
});

test("an untested result ends the task only when nothing else is open", () => {
  const snapshot = { role: "owner", artifactDuty: true, verificationRequired: false, verification: null, inputsUnchangedSinceVerification: false,
    codingReview: null, pendingReviews: [], unresolvedOperation: false, cleanupSettled: true, recordedOnly: false,
    outputs: ["query.sql"], untested: ["query.sql"], candidateAnswer: "I saved query.sql." };
  const done = evaluateCompletion(snapshot);
  assert.equal(done.outcome, "completed"); assert.match(done.untested, /^Not tested/);
  assert.equal(done.unverified, undefined, "one note about one thing");
  // Something the agent can still do is asked for, instead of ending the run at once as 3.7.0 did.
  // Outstanding comparison evidence replaced the specialized row checker.
  const open = evaluateCompletion({ ...snapshot, uncheckedOutputs: ["other.txt"] });
  assert.equal(open.outcome, "blocked"); assert.match(open.reason, /other\.txt/);
  assert.equal(evaluateCompletion({ ...snapshot, role: "specialist" }).untested, undefined, "its coordinator tells the user");
});

test("the owner distinguishes agent-authored comparisons from a user-supplied test", () => {
  const snapshot = { role: "owner", artifactDuty: true, verificationRequired: true, verification: {fresh: true, passed: true},
    codingReview: null, pendingReviews: [], unresolvedOperation: false, cleanupSettled: true, recordedOnly: false,
    outputs: ["result.dat"], candidateAnswer: "Saved result.dat." };
  const self = evaluateCompletion({ ...snapshot, selfChecked: ["result.dat"] });
  // A self-authored comparison now needs a blind reconstruction. Closing summaries cannot start one.
  assert.deepEqual(self, {outcome: "compare", paths: ["result.dat"]});
  assert.equal(evaluateCompletion({ ...snapshot, selfChecked: ["result.dat"], recordedOnly: true }).outcome, "stop");
  assert.equal(evaluateCompletion(snapshot).untested, undefined);
  assert.equal(evaluateCompletion({ ...snapshot, uncheckedOutputs: ["result.dat"] }).outcome, "blocked");
});

test("a claim of proof is told from a delivery, a warning and a query about verified users", () => {
  for (const text of ["All checks passed.", "The file has been created and verified.", "The query is correct.", "I've tested the query on SQLite.",
    "**Verified** against the schema.", "query.sql was tested.", "`query.sql` is fully validated.", "- Saved\n- Tested\n", "It works as expected."])
    assert.equal(claimsProof(text), true, text);
  for (const text of ["Done. I saved the query to query.sql.", "Finished: created query.sql.", "The query returns all verified users.",
    "It lists customers who are active and verified accounts only.", "I have not tested it against your database.", "The query is correct on paper, but I haven't run it.",
    "This is an untested draft.", "It should be tested before use.", "Please check that the result is correct.", "Once it is tested, delete the backup.",
    "```sql\n-- tested\nSELECT 1;\n```\nSaved."]) assert.equal(claimsProof(text), false, text);
});
