// Failed writes and missing verification (completionFailures in lib/review/artifactVerification.ts,
// ownerFailures in lib/harness/completion.ts). Seen on 2026-12-25 with Qwen3-4B: fifteen refused writes of three new
// files, "Here are the three files", and a completed run.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compareSources } from "../lib/review/sourceComparison.ts";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, getAgentState, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { queueMessage } from "../lib/agent/steering.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { requestedOutputs } from "../lib/harness/requestedOutputs.ts";
import { behavioralEvidence, deliveryRequirements } from "../lib/harness/deliveryRequirements.ts";
import { requestedReadMarker, restrictedDiscovery } from "../lib/harness/requestLimits.ts";
import { subjectMatches } from "../lib/memory/memoryRanking.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
/** One run over a scripted model: each step is a list of calls or an answer; the last step repeats. */
async function run(steps, prepare = () => {}, request = "Write one.txt with the text 1 and two.txt with the text 2.", maxRounds = 8, rejectChoice = false, review) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  let step = 0; const bodies = [], comparisons = [];
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) {
      let content = "Files";
      if (body.messages[0]?.content.startsWith("Independently derive")) {
        comparisons.push(body);
        content = review?.(temp.path) ?? '{"files":[]}';
      }
      return response.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    }
    bodies.push(body);
    if (rejectChoice && body.tool_choice) {
      response.writeHead(400, { "content-type": "application/json" });
      return response.end(JSON.stringify({ error: "unsupported tool_choice" }));
    }
    const scripted = steps[Math.min(step++, steps.length - 1)];
    const steer = text => queueMessage(conversation.id, entry.run.id, text);
    const now = typeof scripted === "function" ? scripted(temp.path, steer) : scripted;
    return reply(response, typeof now === "string" ? { content: now } : { calls: now });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), LLM_MAX_ROUNDS: String(maxRounds) });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env"); saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  prepare(temp.path);
  const conversation = createConversation("Files", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", request, { runId: entry.run.id });
  const outcome = await executeRun(entry, () => {}, { maxRounds });
  return { root: temp.path, outcome, bodies, comparisons, verification: getAgentState(conversation.id).verification,
    notes: listMessages(conversation.id).map(row => row.runtime_note ?? "").filter(note => /^TASK NOT FINISHED/.test(note)) };
}
const write = (path, content, expected_hash) => ({ name: "write_file", args: { path, content, expected_hash } });

test("independent data conditions preserve explicit output instructions and quoted source lists", () => {
  const task = "Input: Documents (`events.dat`, `aux/reference.dat`) containing records.\n"
    + "If two events coincide, prefer the earlier entry.\nOutput: Create `result.map` with the selected events.";
  assert.deepEqual(requestedOutputs([task]), ["result.map"]);
  assert.deepEqual(deliveryRequirements([task], ["result.map"]).inputs, ["events.dat", "aux/reference.dat"]);
  assert.deepEqual(requestedOutputs(["Save your expression in `matcher.txt`. If data is absent, skip it."]), []);
  assert.deepEqual(requestedOutputs(["Output: Create a.txt or b.txt."]), []);
  assert.deepEqual(deliveryRequirements(["Read ../private.txt.\n```\nRead hidden.dat.\n```"], ["out.dat"]).inputs, []);
});

test("a declared input needs complete, current read receipts, even without an agent contract", async () => {
  const request = "Read source.md. Save the result in brief.txt.";
  const page = start_line => [{ name: "read_file", args: { path: "source.md", start_line, max_lines: 1 } }];
  for (const mode of ["missing", "partial", "complete", "changed"]) {
    const steps = mode === "missing" ? [] : [page(1)];
    if (mode === "complete" || mode === "changed") steps.push(page(2));
    steps.push([write("brief.txt", "a, b", "")], root => {
      if (mode === "changed") writeFileSync(join(root, "source.md"), "a\nc");
      return "The result is correct.";
    });
    const result = await run(steps, root => writeFileSync(join(root, "source.md"), "a\nb"), request, 10);
    assert.equal(result.outcome.run.status, mode === "complete" ? "completed" : "needs_review", mode);
    if (mode !== "complete") {
      assert.equal(result.outcome.answer, "");
      assert.match(result.outcome.run.error, /source\.md/);
    }
  }
});

test("behavioral evidence binds a real check to the requested file and the exact user test", () => {
  const requests = ["Verify with `node probe.mjs output.data`."];
  const check = { kind: "command", target: "node probe.mjs output.data" };
  assert.equal(behavioralEvidence(requests, "output.data", [check]), true);
  assert.equal(behavioralEvidence(requests, "put.data", [check]), false);
  assert.equal(behavioralEvidence(requests, "output.data", [{ ...check, target: "echo output.data" }]), false);
  assert.equal(behavioralEvidence(requests, "output.data", [{ kind: "file_contains", target: "output.data" }]), false);
});

test("a new constrained output without a runtime test stops once and withdraws a success claim", async () => {
  const request = "Create choice.txt. The choice must satisfy the following constraints. Use the cheaper valid option.";
  const result = await run([[write("choice.txt", "blue", "")], "All checks passed."], undefined, request, 20);
  assert.equal(result.outcome.run.status, "needs_review");
  assert.match(result.outcome.run.error, /independent behavior check/);
  assert.equal(result.outcome.answer, "");
  assert.equal(result.bodies.length, 2);
});

test("literal read boundaries come from explicit instructions, never examples or ordinary EOF", () => {
  assert.equal(requestedReadMarker("Scan the journal using read_file until you find the marker 'CLOSED_7'."), "CLOSED_7");
  for (const request of ["Explain how to use read_file until READY.", "Read this using read_file until EOF.",
    "Read the instructions until tomorrow.", "Follow read_file until READY or until cancelled.", "```\nRead with read_file until CLOSED.\n```"]) {
    assert.equal(requestedReadMarker(request), undefined);
  }
});

for (const recover of [false, true]) test(`a read marker must occur in successful content: ${recover ? "resume" : "bounded stop"}`, async () => {
  const request = "Read the journal with read_file until CLOSED. Report the last entry.";
  const read = path => [{ name: "read_file", args: { path } }];
  const steps = [read("CLOSED.txt"), read("missing.txt"), "CLOSED"];
  if (recover) steps.push(read("final.txt"), "The last record is CLOSED.");
  const result = await run(steps, root => {
    writeFileSync(join(root, "CLOSED.txt"), "NOT_CLOSED\nMore at final.txt");
    writeFileSync(join(root, "final.txt"), "Batch 7\nCLOSED\n");
  }, request, 20);
  assert.equal(result.outcome.run.status, recover ? "completed" : "needs_review");
  assert.match(result.notes[0], /requested stop marker "CLOSED"/);
  assert.ok(result.bodies.length <= 6);
});

// The owner replaced the chain solver with a progress checkpoint. The runtime
// must never answer from fields in documents or propose paths supplied by them.
test("read progress gives the agent a chance to resume without revealing a reference as an instruction", async () => {
  const request = "Read first.log, then follow each ROUTE path with read_file until CLOSED. Collect every TOKEN code.";
  const read = path => [{ name: "read_file", args: { path } }];
  const result = await run([read("first.log"), "Not finished.", read("next.log"), "BLUE GREEN"], root => {
    writeFileSync(join(root, "first.log"), "TOKEN BLUE\nROUTE next.log");
    writeFileSync(join(root, "next.log"), "TOKEN GREEN\nCLOSED");
  }, request, 12);
  assert.match(result.notes[0], /requested stop marker/);
  assert.doesNotMatch(result.notes[0], /next\.log|BLUE/);
  assert.equal(result.outcome.run.status, "completed");
});

test("premature answers consume retries only while verified traversal progress is unchanged", async () => {
  const request = "Open a.txt, then follow each REF path using read_file until FINISHED. Collect every STAMP code. "
    + "At the end return only the two STAMP codes in order separated by spaces.";
  const read = path => [{ name: "read_file", args: { path } }];
  const steps = [read("a.txt"), "A B", read("b.txt"), "A B", read("c.txt"), "A B", read("d.txt"), "A B"];
  const result = await run(steps, root => {
    writeFileSync(join(root, "a.txt"), "STAMP A\nREF b.txt");
    writeFileSync(join(root, "b.txt"), "REF c.txt");
    writeFileSync(join(root, "c.txt"), "STAMP B\nREF d.txt");
    writeFileSync(join(root, "d.txt"), "FINISHED");
  }, request, 16);
  assert.equal(result.notes.length, 3);
  assert.equal(result.outcome.run.status, "completed");
  assert.equal(result.bodies.length, steps.length);
  assert.deepEqual(result.bodies.filter(body => body.tool_choice).map(body => body.tool_choice.function.name),
    ["read_file", "read_file", "read_file"]);
});

test("a missing record cannot trigger a forced tool or a successful answer", async () => {
  const request = "Read first.log, then follow each ROUTE path with read_file until CLOSED.";
  const read = path => [{ name: "read_file", args: { path } }];
  const result = await run([read("first.log"), read("missing.log"), "The next record is missing."],
    root => writeFileSync(join(root, "first.log"), "ROUTE missing.log"), request, 16);
  assert.equal(result.outcome.run.status, "needs_review");
  assert.ok(result.bodies.length <= 5);
  assert.ok(result.bodies.every(body => !body.tool_choice));
});

test("discovery limits persist through a correction and a deferred output remains due", async () => {
  const request = "Do not list or search the directory. At the end, write index.txt with a summary, no headings or bullets.";
  assert.deepEqual(requestedOutputs(["Create first.txt or second.txt, no headings or bullets."]), []);
  assert.deepEqual(requestedOutputs([request]), ["index.txt"]);
  assert.deepEqual([...restrictedDiscovery([request, "You may search the folder."])], ["list_files"]);
  assert.equal(restrictedDiscovery(["Do not search the folder until I give you a name."]).size, 0);
  assert.equal(restrictedDiscovery(["```\nDo not list the folder.\n```"]).size, 0);
  const result = await run([[{ name: "list_files", args: {} }], "Done.", [write("index.txt", "summary", "")], "Ready."], undefined, request);
  assert.equal(result.outcome.run.status, "completed");
  assert.match(result.notes[0], /index.txt/);
  assert.match(JSON.stringify(result.bodies[1].messages), /excluded this discovery tool/);
  for (const body of result.bodies) assert.ok(!body.tools.some(tool => ["list_files", "search_files"].includes(tool.function.name)));
});

test("a same-named output under the input folder cannot satisfy a workspace-root delivery", async () => {
  const request = "Read data/input.txt. Create score.txt. Verify it against the input.";
  const result = await run([[write("data/score.txt", "7", "")], "Verified."], undefined, request);
  assert.match(JSON.stringify(result.bodies[0].messages), /workspace-relative output paths.*score\.txt/);
  assert.match(result.notes[0], /same name in a different folder/);
  assert.equal(result.outcome.run.status, "needs_review");
});

// The harness cannot grade transformations by matching familiar English instructions.
// It now checks the origin, coverage and timing of the agent's criteria for every format.
const readInput = path => [{ name: "read_file", args: { path } }];
const checkPlan = (inputs, outputs) => [{ name: "set_task_contract", args: {
  objective: "Check each output against the requested inputs",
  requirements: [
    ...inputs.map(target => ({kind: "source", requirement: "Read " + target, checks: [{kind: "source_read", target, expected: "1"}]})),
    ...Object.entries(outputs).map(([target, expected]) => ({kind: "artifact", requirement: "Create " + target,
      checks: [{kind: "file_contains", target, expected}]})),
  ],
} }];

// Model the independent response separately from the owner's script. A passing self-check now needs this second result.
const reference = files => () => JSON.stringify({ files: Object.entries(files).map(([path, content]) => ({ path, content })) });

test("repairs compare to the same frozen reference and cannot substitute new sources", async () => {
  const scope = {}, signal = new AbortController().signal;
  const digest = text => createHash("sha256").update(text).digest("hex");
  let calls = 0;
  const review = async () => {
    calls++;
    return reference({ "first.txt": "blue", "second.txt": "green" })();
  };
  const draft = new Map([["first.txt", digest("blue")], ["second.txt", digest("yellow")]]);
  assert.equal(await compareSources(scope, "original", draft, review, signal), "disagreed");
  draft.set("second.txt", digest("green\n"));
  assert.equal(await compareSources(scope, "replacement", draft, review, signal), "unavailable");
  assert.equal(await compareSources(scope, "original", draft, review, signal), "agreed");
  assert.equal(await compareSources({}, "original", draft, review, AbortSignal.abort()), "unavailable");
  assert.equal(calls, 1);
});

for (const mode of ["agree", "wrong predeclared answer", "malformed", "missing", "duplicate", "changed source", "changed output"]) {
  test("a blind source comparison controls completion: " + mode, async () => {
    const request = "Read raw.txt. Create lower.txt with the text converted to lowercase. Verify the result against the input.";
    const draft = mode === "wrong predeclared answer" ? "private mistake" : "cobalt";
    const plan = checkPlan(["raw.txt"], { "lower.txt": draft });
    plan[0].args.requirements[1].requirement = "Create lower.txt with private criterion";
    const steps = [readInput("raw.txt"), plan, [write("lower.txt", draft, "")], [{name: "verify_task", args: {}}], "Private final answer."];
    const review = root => {
      if (mode === "malformed") return "Looks fine";
      if (mode === "missing") return '{"files":[]}';
      if (mode === "duplicate") return '{"files":[{"path":"lower.txt","content":"cobalt"},{"path":"lower.txt","content":"cobalt"}]}';
      if (mode === "changed source") writeFileSync(join(root, "raw.txt"), "Violet");
      if (mode === "changed output") writeFileSync(join(root, "lower.txt"), "edited");
      return reference({ "lower.txt": "cobalt" })();
    };
    const result = await run(steps, root => writeFileSync(join(root, "raw.txt"), "Cobalt"), request, 14, false, review);
    assert.equal(result.outcome.run.status, mode === "agree" ? "completed" : "needs_review", result.outcome.run.error);
    assert.equal(result.comparisons.length, 1, "the owner cannot resample the reference");
    const [body] = result.comparisons;
    assert.equal(body.tools, undefined);
    assert.deepEqual(body.messages.map(message => message.role), ["system", "user"]);
    assert.deepEqual(JSON.parse(body.messages[1].content), {
      requests: [request], outputs: ["lower.txt"], sources: [{path: "raw.txt", text: "Cobalt"}],
    });
    assert.doesNotMatch(JSON.stringify(body), /private/i);
    assert.equal(Boolean(result.verification.sourceComparison), mode === "agree");
    if (mode === "wrong predeclared answer") {
      assert.equal(result.verification.passed, true);
      assert.match(result.outcome.run.error, /disagrees/);
      assert.equal(result.outcome.answer, "");
      assert.equal(readFileSync(join(result.root, "lower.txt"), "utf8"), draft);
    }
  });
}

test("the blind reviewer can allow JSON indentation differences without seeing or changing the delivery", async () => {
  const request = "Read name.txt. Create profile.json containing the name under the key name. Check it against the input.";
  const content = '{\n  "name": "North Star"\n}\n';
  const review = () => JSON.stringify({ files: [{ path: "profile.json", content: '{"name":"North Star"}', layout: "json" }] });
  const result = await run([readInput("name.txt"), checkPlan(["name.txt"], { "profile.json": content }),
    [write("profile.json", content, "")], [{ name: "verify_task", args: {} }], "Done."],
    root => writeFileSync(join(root, "name.txt"), "North Star"), request, 8, false, review);
  assert.equal(result.outcome.run.status, "completed", result.outcome.run.error);
  assert.equal(result.comparisons.length, 1);
  assert.deepEqual(JSON.parse(result.comparisons[0].messages[1].content), {
    requests: [request], outputs: ["profile.json"], sources: [{ path: "name.txt", text: "North Star" }],
  });
  assert.ok(result.verification.sourceComparison);
  assert.equal(readFileSync(join(result.root, "profile.json"), "utf8"), content);
});

test("a replacement can fix a plan before writing but cannot certify a draft it has already seen", async () => {
  const request = "Read label.txt. Create copy.txt containing the uppercase name. Compare it with the original input.";
  const plan = checkPlan(["label.txt"], { "copy.txt": "Violet" });
  const revision = [{ name: "revise_checks", args: { checks: [{
    ref: "c2", reason: "The original check used mixed case instead of uppercase.",
    kind: "file_contains", target: "copy.txt", expected: "VIOLET",
  }] } }];
  for (const late of [false, true]) {
    const draft = [write("copy.txt", "VIOLET", "")];
    const steps = [readInput("label.txt"), plan, ...(late ? [draft, revision] : [revision, draft]),
      [{ name: "verify_task", args: {} }], "Done."];
    const result = await run(steps, root => writeFileSync(join(root, "label.txt"), "Violet"),
      request, 12, false, reference({ "copy.txt": "VIOLET" }));
    assert.equal(result.verification.passed, true);
    assert.equal(result.outcome.run.status, late ? "needs_review" : "completed", result.outcome.run.error);
    assert.equal(result.comparisons.length, late ? 0 : 1);
    if (late) assert.match(result.outcome.run.error, /Missing independent checks/);
  }
});

test("planned comparisons tolerate one final newline on either side without changing the saved bytes", async () => {
  const request = "Read draft.txt. Create copy.md. Verify the output against the input.";
  const text = "North\nWest";
  for (const [expected, actual] of [[text + "\n", text], [text + "\r\n", text], [text, text + "\r\n"], [text + "\n", text + "\r\n"]]) {
    const result = await run([readInput("draft.txt"), checkPlan(["draft.txt"], { "copy.md": expected }),
      [write("copy.md", actual, "")], [{ name: "verify_task", args: {} }], "Done."],
      root => writeFileSync(join(root, "draft.txt"), text), request, 8, false, reference({ "copy.md": "North\nWest" }));
    assert.equal(result.outcome.run.status, "completed", result.outcome.run.error);
    assert.equal(readFileSync(join(result.root, "copy.md"), "utf8"), actual);
  }
});

test("a final newline cannot hide a late plan, an extra blank line or additional text", async () => {
  const request = "Read notes.txt. Create copy.txt. Compare the output with the source.";
  for (const [actual, late] of [["One", true], ["One\n\n", false], ["One\nTwo", false]]) {
    const draft = [write("copy.txt", actual, "")];
    const plan = checkPlan(["notes.txt"], { "copy.txt": "One\n" });
    const steps = [readInput("notes.txt"), ...(late ? [draft] : []), plan, draft, [{ name: "verify_task", args: {} }], "Done."];
    const result = await run(steps, root => writeFileSync(join(root, "notes.txt"), "One"), request, 12);
    assert.equal(result.verification?.passed, true, "the positive text check alone can pass");
    assert.equal(result.outcome.run.status, "needs_review");
    assert.match(result.outcome.run.error, /Missing independent checks/);
  }
});

// The owner now requires a fresh comparison after a proposal. A later plan may
// allow the requested file to be written, but text agreement alone cannot finish it.
test("a deferred proposal cannot validate itself through a later plan or a retry", async () => {
  const request = "Read raw.txt. Create copy.txt in uppercase. Compare the output against the input.";
  let existed, beforeRetry;
  const result = await run([readInput("raw.txt"), readInput("raw.txt"), [write("./copy.txt", "discarded", "")], root => {
    existed = existsSync(join(root, "copy.txt"));
    return checkPlan(["raw.txt"], { "copy.txt": "GREEN" });
  }, root => {
    beforeRetry = existsSync(join(root, "copy.txt"));
    return [write("copy.txt", "GREEN", "")];
  }, [{ name: "verify_task", args: {} }], "Done."], root => writeFileSync(join(root, "raw.txt"), "green"), request, 14);
  assert.equal(existed, false);
  assert.equal(beforeRetry, false, "saving a plan never replays a deferred mutation");
  assert.equal(result.verification?.passed, true, "the text matches the agent's late check");
  assert.equal(result.outcome.run.status, "needs_review");
  assert.match(result.outcome.run.error, /Missing independent checks/);
  assert.equal(readFileSync(join(result.root, "copy.txt"), "utf8"), "GREEN");
  const rows = listMessages(result.outcome.run.conversation_id).filter(row => row.role === "tool");
  const reminders = rows.filter(row => row.name === "read_file").map(row => JSON.parse(row.content).recordRequirements);
  assert.match(reminders[0], /set_task_contract/);
  assert.doesNotMatch(reminders[0], /green/i);
  assert.equal(reminders[1], undefined);
  const writes = rows.filter(row => row.name === "write_file");
  assert.deepEqual(writes.map(row => row.state), ["error", "done"]);
  assert.doesNotMatch(writes[0].content, /discarded/);
  assert.equal(JSON.parse(writes[0].content).artifacts, undefined);
  assert.deepEqual(result.bodies[0].tools, result.bodies.at(-1).tools, "the plan reminder cannot change the tool catalog");
});

test("a comparison added after a write cannot be satisfied by copying the file into a plan", async () => {
  const request = "Read original.md. Create copy.md.";
  const steps = [readInput("original.md"), (_root, steer) => {
    steer("Compare the result against the original input.");
    return [write("copy.md", "green", "")];
  }, checkPlan(["original.md"], { "copy.md": "green" }), [{ name: "verify_task", args: {} }], "Done."];
  const result = await run(steps, root => writeFileSync(join(root, "original.md"), "green"), request, 12);
  assert.equal(readFileSync(join(result.root, "copy.md"), "utf8"), "green");
  assert.equal(result.verification?.passed, true, "the content matches the late check");
  assert.equal(result.outcome.run.status, "needs_review");
  assert.match(result.outcome.run.error, /Missing independent checks.*copy\.md/);
});

test("a late revision can permit a write but still needs a source comparison", async () => {
  const plan = checkPlan(["story.md"], { "title.md": "blue" });
  plan[0].args.requirements[1].checks = [{ kind: "file_exists", target: "title.md" }];
  const revision = [{ name: "revise_checks", args: { checks: [
    { requirement: "r2", kind: "file_contains", target: "title.md", expected: "blue" },
  ] } }];
  const draft = [write("title.md", "blue", "")];
  const result = await run([readInput("story.md"), plan, draft, revision, draft, "Done."],
    root => writeFileSync(join(root, "story.md"), "blue\n"), "Read story.md. Create title.md. Check it against the source.", 14);
  assert.equal(result.verification?.passed, true, "the text matches the agent's late check");
  assert.equal(result.outcome.run.status, "needs_review");
  assert.match(result.outcome.run.error, /Missing independent checks/);
  const rows = listMessages(result.outcome.run.conversation_id).filter(row => row.role === "tool");
  assert.deepEqual(rows.filter(row => row.name === "write_file").map(row => row.state), ["error", "done"]);
  assert.match(JSON.parse(rows.find(row => row.name === "write_file").content).recordRequirements, /revise_checks/);
  assert.equal(JSON.parse(rows.find(row => row.name === "revise_checks").content).saved, true);
});

test("a later call in the same batch cannot turn a deferred proposal into an earlier plan", async () => {
  const request = "Read raw.txt. Create report.md. Verify the result.";
  const calls = [write("report.md", "old", ""), ...checkPlan(["raw.txt"], { "report.md": "ready" }), write("report.md", "ready", "")];
  const result = await run([readInput("raw.txt"), calls, "Done."], root => writeFileSync(join(root, "raw.txt"), "ready"), request, 12);
  assert.equal(result.verification?.passed, true, "the text matches the agent's late check");
  assert.equal(result.outcome.run.status, "needs_review");
  assert.match(result.outcome.run.error, /Missing independent checks/);
  const writes = listMessages(result.outcome.run.conversation_id).filter(row => row.name === "write_file");
  assert.deepEqual(writes.map(row => row.state), ["error", "done"]);
  assert.equal(readFileSync(join(result.root, "report.md"), "utf8"), "ready");
});

test("Continue keeps the first proposal and never treats the copied draft as new evidence", async () => {
  const request = "Read source.md. Create note.md. Compare it with the original input.";
  const draft = [write("note.md", "wrong", "")];
  const steps = [readInput("source.md"), draft, checkPlan(["source.md"], { "note.md": "wrong" }), draft, "Done."];
  const result = await run(steps, root => writeFileSync(join(root, "source.md"), "correct"), request, 12);
  assert.equal(result.outcome.run.status, "needs_review");
  const chat = result.outcome.run.conversation_id;
  const entry = beginRun(chat, result.root, "test", "test-model", undefined, { resume: true });
  const next = await executeRun(entry, () => {}, { maxRounds: 8 });
  assert.equal(next.run.status, "needs_review");
  assert.match(next.run.error, /Missing independent checks.*note\.md/);
  assert.equal(readFileSync(join(result.root, "note.md"), "utf8"), "wrong");
});

test("each output keeps its own first proposal when another file already has a plan", async () => {
  const request = "Read raw.txt. Create copy.md and report.md. Verify both against the input.";
  const steps = [readInput("raw.txt"), checkPlan(["raw.txt"], { "copy.md": "A" }), [write("report.md", "B", "")],
    checkPlan(["raw.txt"], { "copy.md": "A", "report.md": "B" }), [write("copy.md", "A", ""), write("report.md", "B", "")], "Done."];
  const result = await run(steps, root => writeFileSync(join(root, "raw.txt"), "A B"), request, 14);
  assert.equal(result.verification?.passed, true);
  assert.equal(result.outcome.run.status, "needs_review");
  assert.match(result.outcome.run.error, /Missing independent checks against the inputs for: report\.md\./);
});

for (const mode of ["fresh comparison", "wrong result", "readback", "changed source", "different source"]) {
  test("a check added after a deferred proposal requires a real comparison: " + mode, async () => {
    const request = "Read data.txt. Create upper.txt with the uppercase text. Check it against the original input.";
    const text = mode === "wrong result" ? "WRONG" : "GREEN";
    const draft = [write("upper.txt", text, "")];
    const plan = checkPlan(["data.txt"], { "upper.txt": text });
    const target = mode === "readback" ? "cat upper.txt" : mode === "different source"
      ? "node compare.cjs other.txt upper.txt" : "node compare.cjs data.txt upper.txt";
    const compare = [{ name: "revise_checks", args: { checks: [{ requirement: "r2", kind: "command", target }] } }];
    const steps = [readInput("data.txt"), draft];
    if (mode === "changed source") steps.push(root => {
      writeFileSync(join(root, "data.txt"), "green");
      return readInput("data.txt");
    });
    steps.push(plan, draft, [{ name: "verify_task", args: {} }], "Done.", compare, [{ name: "verify_task", args: {} }], "Done.");
    const result = await run(steps, root => {
      writeFileSync(join(root, "data.txt"), mode === "changed source" ? "red" : "green");
      writeFileSync(join(root, "other.txt"), "green");
      writeFileSync(join(root, "compare.cjs"), 'const { readFileSync } = require("node:fs");\n'
        + 'process.exitCode = Number(readFileSync(process.argv[2], "utf8").toUpperCase() !== readFileSync(process.argv[3], "utf8"));');
    }, request, 18, false, reference({ "upper.txt": "GREEN" }));
    assert.ok(result.notes.some(note => note.includes("Missing independent checks")), "the copied text alone was insufficient");
    assert.equal(result.verification?.passed, mode !== "wrong result", result.outcome.run.error);
    assert.equal(result.outcome.run.status, mode === "fresh comparison" ? "completed" : "needs_review", result.outcome.run.error);
    assert.equal(readFileSync(join(result.root, "upper.txt"), "utf8"), text);
    if (mode === "fresh comparison") {
      const row = listMessages(result.outcome.run.conversation_id).at(-1);
      assert.doesNotMatch(row.detail ?? "", /Not tested independently/);
      assert.ok(result.verification.sourceComparison);
    }
  });
}

test("the plan covers requested paths across edits and declared command outputs, leaving helpers available", async () => {
  const request = "Read config.ini. Create result.ini. Verify the output against the source.";
  const command = "node generate.cjs";
  const script = 'require("node:fs").writeFileSync("result.ini","changed");';
  const actions = [
    { name: "edit_file", args: { path: "result.ini", old_text: "old", new_text: "edited", expected_hash: "last_read" } },
    { name: "run_command", args: { command, outputs: ["result.ini"] } },
    write("result.ini", "temporary", "last_read"),
  ];
  actions[2].args.purpose = "temporary";
  const result = await run([readInput("config.ini"), readInput("result.ini"), [write("generate.cjs", script, "")], actions, "Done."], root => {
    writeFileSync(join(root, "config.ini"), "new");
    writeFileSync(join(root, "result.ini"), "old");
  }, request, 12);
  assert.equal(result.outcome.run.status, "needs_review");
  assert.equal(readFileSync(join(result.root, "result.ini"), "utf8"), "old");
  assert.equal(readFileSync(join(result.root, "generate.cjs"), "utf8"), script);
  const blocked = listMessages(result.outcome.run.conversation_id).filter(row => row.state === "error" && row.role === "tool");
  assert.deepEqual(blocked.map(row => row.name), actions.map(action => action.name));
  for (const row of blocked) assert.match(JSON.parse(row.content).recordRequirements, /set_task_contract/);
});

for (const variant of ["user test", "agent check", "substituted command", "wrong draft"]) {
  test("a comparison command runs against the delivered file: " + variant, async () => {
    const command = "node compare.cjs raw.txt upper.txt";
    const request = "Read raw.txt. Create upper.txt with the text converted to uppercase. Compare the result with the input."
      + (variant === "agent check" ? "" : ` Verify with \`${command}\`.`);
    const plan = checkPlan(["raw.txt"], {});
    plan[0].args.requirements.push({ kind: "artifact", requirement: "Create upper.txt and verify the conversion", checks: [
      { kind: "file_exists", target: "upper.txt" },
      { kind: "command", target: variant === "substituted command" ? "node different.cjs raw.txt upper.txt" : command, exitCode: 0 },
    ] });
    const draft = variant === "wrong draft" ? "OLD" : "HELLO";
    const steps = [readInput("raw.txt"), plan, [write("upper.txt", draft, "")], [{ name: "verify_task", args: {} }], "Done."];
    const result = await run(steps, root => {
      writeFileSync(join(root, "raw.txt"), "Hello");
      writeFileSync(join(root, "compare.cjs"), 'const { readFileSync } = require("node:fs");\n'
        + 'process.exitCode = Number(readFileSync(process.argv[2], "utf8").toUpperCase() !== readFileSync(process.argv[3], "utf8"));');
      writeFileSync(join(root, "different.cjs"), "process.exitCode = 0;");
    }, request, 12, false, reference({ "upper.txt": "HELLO" }));
    const accepted = variant === "user test" || variant === "agent check";
    assert.equal(result.outcome.run.status, accepted ? "completed" : "needs_review", result.outcome.run.error);
    // The owner now requires a plan before a comparison write. Even a passing substitute
    // must be refused before the delivery exists. A bad draft with a real test still runs it.
    assert.equal(result.verification?.passed, accepted);
    if (variant === "substituted command") {
      assert.equal(existsSync(join(result.root, "upper.txt")), false);
      assert.match(listMessages(result.outcome.run.conversation_id).find(row => row.name === "write_file").content, /exact test/);
    } else assert.equal(readFileSync(join(result.root, "upper.txt"), "utf8"), draft);
    const note = listMessages(result.outcome.run.conversation_id).at(-1).detail ?? "";
    if (accepted) assert.doesNotMatch(note, /Not tested independently/);
    assert.equal(result.comparisons.length, variant === "agent check" ? 1 : 0);
  });
}

for (const variant of ["complete", "wrong source", "missing source", "partial output", "late expectation"]) {
  test("a comparison must cover the original inputs and every output: " + variant, async () => {
    const request = "Read first.txt and second.txt. Create totals.txt and notes.txt. Verify both against the inputs.";
    const sources = variant === "wrong source" ? ["first.txt", "other.txt"] : variant === "missing source" ? ["first.txt"] : ["first.txt", "second.txt"];
    const plan = checkPlan(sources, { "totals.txt": "12", "notes.txt": variant === "partial output" ? "Net" : "Net total" });
    const steps = [readInput("first.txt"), readInput("second.txt"), readInput("other.txt")];
    if (variant !== "late expectation") steps.push(plan);
    steps.push([write("totals.txt", "12\n", "")], [write("notes.txt", "Net total", "")]);
    if (variant === "late expectation") steps.push(plan);
    steps.push([{name: "verify_task", args: {}}], "Done.");
    const result = await run(steps, root => {
      for (const [file, text] of [["first.txt", "5"], ["second.txt", "7"], ["other.txt", "7"]]) writeFileSync(join(root, file), text);
    }, request, 16, false, reference({ "totals.txt": "12", "notes.txt": "Net total" }));
    // An incomplete plan now stops the first write. A partial expectation can only
    // be identified as partial once the actual output bytes are available.
    const planned = variant === "complete" || variant === "partial output";
    assert.equal(result.verification?.passed, planned);
    assert.equal(result.outcome.run.status, variant === "complete" ? "completed" : "needs_review", result.outcome.run.error);
    if (variant === "partial output") assert.match(result.outcome.run.error, /Missing independent checks/);
    const rows = listMessages(result.outcome.run.conversation_id);
    const writes = rows.filter(row => row.name === "write_file");
    assert.equal(writes.length, 2);
    for (const row of writes) assert.equal(row.state, planned ? "done" : "error");
    for (const file of ["totals.txt", "notes.txt"]) assert.equal(existsSync(join(result.root, file)), planned);
    assert.equal(rows.filter(row => row.name === "verify_task").length, 1);
  });
}

for (const changed of [false, true]) test("a rejected table retry still requires the original live file, changed=" + changed, async () => {
  const request = "Read items.csv. Keep the last row for each id. Exclude rows with flag pending. "
    + "Group billed rows by zone and sum fee. Create fees.csv and counts.txt. "
    + "Use header zone,fee sorted by zone ascending. Report billed=N and pending=N counting distinct IDs. Verify both against the input.";
  const plan = checkPlan(["items.csv"], { "fees.csv": "zone,fee", "counts.txt": "billed=" });
  const steps = [readInput("items.csv"), plan, [write("fees.csv", "zone,fee\nEast,5", "")],
    root => {
      if (changed) writeFileSync(join(root, "fees.csv"), "owner edit");
      return [write("fees.csv", "zone,fee\nEast,9", "0".repeat(64))];
    }, [write("counts.txt", "billed=2\npending=1", "")], "Done."];
  const result = await run(steps, root => {
    writeFileSync(join(root, "items.csv"), "id,zone,fee,flag\n1,East,4,paid\n2,West,8,paid\n2,East,5,paid\n3,West,7,pending\n");
  }, request, 16);
  const rows = listMessages(result.outcome.run.conversation_id);
  assert.ok(rows.some(row => row.name === "write_file" && row.state === "error"));
  assert.equal(readFileSync(join(result.root, "fees.csv"), "utf8"), changed ? "owner edit" : "zone,fee\nEast,5");
  assert.equal(result.outcome.run.status, "needs_review", "partial checks and no permission to overwrite the draft");
});

const tableRequest = "Read sales.csv. Keep the last record for each event_id, then include only paid records. "
  + "Sum cost by zone. Create charges.csv with header zone,cost sorted by zone ascending. Verify it against the input.";
const sales = "event_id,zone,cost,flag\nA,X,7,paid\nB,Y,9,paid\nA,X,2,void\nC,Y,-1,paid\n";
const prepareSales = root => writeFileSync(join(root, "sales.csv"), sales);
const readTable = [{ name: "read_file", args: { path: "sales.csv" } }];
const wrongTable = [write("charges.csv", "zone,cost\r\nX,7\r\nY,8\r\n", "")];

for (const request of [tableRequest, tableRequest.replace("sorted by zone ascending", "in ascending zone order")]) {
  test("no hidden solver for " + request, async () => {
    for (const grouped of [false, true]) {
      const steps = grouped ? [[...readTable, ...wrongTable]] : [readTable, readTable, wrongTable];
      const result = await run([...steps, "Done."], prepareSales, request, 12);
      const rows = listMessages(result.outcome.run.conversation_id);
      assert.equal(rows.filter(row => row.name === "set_task_contract").length, 0);
      assert.equal(rows.filter(row => row.name === "write_file").length, 1);
      // An unplanned write, even in the same batch as a read, has no filesystem effect.
      assert.equal(existsSync(join(result.root, "charges.csv")), false);
      const refusal = rows.find(row => row.name === "write_file");
      assert.equal(refusal.state, "error");
      assert.match(JSON.parse(refusal.content).recordRequirements, /set_task_contract/);
      assert.equal(readFileSync(join(result.root, "sales.csv"), "utf8"), sales);
      assert.equal(result.outcome.run.status, "needs_review");
      assert.equal(result.outcome.answer, "");
      assert.match(result.notes[0], /without a recorded delivery: charges\.csv/);
      assert.doesNotMatch(JSON.stringify(rows), /groupedSums|recover_table_|sourceMismatch/);
    }
  });
}

test("a missing companion stays due without silently changing the first output", async () => {
  const request = tableRequest.replace("Create charges.csv", "Create charges.csv and audit.txt");
  const plan = checkPlan(["sales.csv"], { "charges.csv": "zone,cost", "audit.txt": "count" });
  const result = await run([readTable, plan, wrongTable, "Done."], prepareSales, request);
  assert.equal(readFileSync(join(result.root, "charges.csv"), "utf8"), wrongTable[0].args.content);
  assert.equal(existsSync(join(result.root, "audit.txt")), false);
  assert.equal(result.outcome.run.status, "needs_review");
  assert.match(result.notes[0], /audit\.txt/);
});

test("a failed check guides a real model tool call to repair a draft, with the original expectation intact", async () => {
  const correct = "zone,cost\nY,8";
  const result = await run([readTable, checkPlan(["sales.csv"], {"charges.csv": correct}), wrongTable, "Done.",
    [write("charges.csv", correct, "last_read")], "Saved the corrected result."], prepareSales, tableRequest, 14, false, reference({ "charges.csv": "zone,cost\nY,8" }));
  assert.equal(result.outcome.run.status, "completed", result.outcome.run.error);
  assert.equal(result.verification.passed, true);
  assert.equal(readFileSync(join(result.root, "charges.csv"), "utf8"), correct);
  assert.match(result.notes[0], /Failed checks/);
  const rows = listMessages(result.outcome.run.conversation_id);
  assert.equal(rows.filter(row => row.name === "write_file").length, 2);
  assert.equal(rows.filter(row => row.name === "set_task_contract").length, 1);
  assert.equal(rows.filter(row => row.name === "verify_task").length, 2);
  assert.ok(!rows.some(row => row.tool_call_id?.startsWith("recover_table_")));
});

test("failed discovery prompts a direct read of a named input before giving up", async () => {
  const list = [{ name: "list_files", args: { path: "wrong-folder" } }];
  const result = await run([list, "Missing input.", readTable, checkPlan(["sales.csv"], {"charges.csv": "zone,cost\nY,8"}),
    [write("charges.csv", "zone,cost\nY,8", "")], "Done."], prepareSales, tableRequest, 8, false, reference({ "charges.csv": "zone,cost\nY,8" }));
  assert.equal(result.outcome.run.status, "completed");
  assert.match(result.notes[0], /Try read_file.*sales\.csv/);
  assert.deepEqual(result.bodies.filter(body => body.tool_choice).map(body => body.tool_choice.function.name), ["read_file"]);
  const absent = await run([list, "Missing input.", readTable, "Missing input."], undefined, tableRequest);
  assert.equal(absent.outcome.run.status, "needs_review");
  assert.equal(absent.bodies.filter(body => body.tool_choice).length, 1);
  assert.equal(existsSync(join(absent.root, "charges.csv")), false);
});

for (const variant of ["stale input", "changed reread", "opt out", "ambiguous rule", "preexisting file", "existing contract", "prior contract"]) {
  test("table repair respects " + variant, async () => {
    const request = tableRequest + (variant === "opt out" ? " Do not overwrite any output." :
      variant === "ambiguous rule" ? " Exclude rows with zone Y." : "");
    const steps = [readTable];
    if (variant === "changed reread") steps.push(root => {
      writeFileSync(join(root, "sales.csv"), sales.replace("Y,9", "Y,100"));
      return readTable;
    });
    // Preserve the original overwrite and stale-read scenarios with planned drafts.
    steps.push(checkPlan(["sales.csv"], { "charges.csv": variant.endsWith("contract") ? "X,7" : "zone,cost" }));
    if (variant === "prior contract") steps.reverse();
    if (variant === "preexisting file") steps.push([{ name: "read_file", args: { path: "charges.csv" } }]);
    steps.push(root => {
      if (variant === "stale input") writeFileSync(join(root, "sales.csv"), sales.replace("Y,9", "Y,100"));
      return variant === "preexisting file" ? [write("charges.csv", wrongTable[0].args.content, "last_read")] : wrongTable;
    }, "Done.");
    const result = await run(steps, root => {
      prepareSales(root);
      if (variant === "preexisting file") writeFileSync(join(root, "charges.csv"), "prior");
    }, request, 14);
    const rows = listMessages(result.outcome.run.conversation_id);
    const calls = rows.filter(row => row.role === "tool" && row.tool_call_id.startsWith("recover_table_"));
    assert.equal(calls.length, 0, "a read can no longer introduce a contract or trigger a replacement");
    if (variant.endsWith("contract")) assert.equal(result.verification.results.find(r => r.check.target === "charges.csv").check.expected, "X,7");
    assert.equal(readFileSync(join(result.root, "charges.csv"), "utf8"), wrongTable[0].args.content);
    assert.equal(result.outcome.run.status, "needs_review");
  });
}

test("source comparison requires more than the writer's readback", async () => {
  const result = await run([[write("result.txt", "7", "")], "Verified."], undefined, "Create result.txt. Verify it against the inputs.");
  assert.equal(result.outcome.run.status, "needs_review");
  assert.equal(existsSync(join(result.root, "result.txt")), false);
  assert.match(result.outcome.run.error, /without a recorded delivery: result\.txt/);
});

test("only a saved note containing the requested literals clears a durable save", async () => {
  const request = "Remember this for future chats. Atlas uses code ALP-451 and format PDF.";
  const save = value => [{ name: "memory", args: { action: "remember", key: "Atlas", value } }];
  const failed = await run([save("Atlas uses PDF."), "Saved."], undefined, request);
  assert.equal(failed.outcome.run.status, "needs_review");
  const repaired = await run(["Saved.", save("Atlas uses ALP-451 and PDF."), "Saved."], undefined, request);
  assert.equal(repaired.notes.length, 1);
  assert.equal(repaired.outcome.run.status, "completed");
  assert.match(JSON.stringify(repaired.bodies[0].messages), /Use the memory tool before answering/);
  assert.deepEqual(repaired.bodies.map(body => body.tool_choice?.function.name), [undefined, "memory", undefined]);
  assert.ok(failed.bodies.every(body => !body.tool_choice), "never repeat after an attempted action");
});

test("unsupported tool selection retries without changing the catalog or replaying writes", async () => {
  const request = "Save to persistent memory for future chats. Atlas uses PDF.";
  const save = [{ name: "memory", args: { action: "remember", key: "Atlas", value: "Atlas uses PDF." } }];
  const repaired = await run(["Saved.", save, "Saved."], undefined, request, 8, true);
  assert.equal(repaired.outcome.run.status, "completed");
  assert.deepEqual(repaired.bodies.map(body => body.tool_choice?.function.name), [undefined, "memory", undefined, undefined]);
  assert.deepEqual(repaired.bodies[1].tools, repaired.bodies[2].tools);
  const refusal = await run(["I cannot save secrets."], undefined, request);
  assert.ok(refusal.bodies.every(body => !body.tool_choice));
});

test("unresolved explicit recall gets one workspace history search opportunity", async () => {
  const result = await run(["Unknown.", [{ name: "session_search", args: { query: "Atlas" } }], "Unknown."],
    undefined, "Recall the delivery date for Atlas.");
  assert.equal(result.outcome.run.status, "completed");
  assert.equal(result.notes.length, 1);
  assert.match(result.notes[0], /session_search/);
});

test("journal diversity uses eligible user statements across different subjects", () => {
  const rows = ["Atlas changed", "Atlas original", "Vega hidden", "Vega original", "Pine original"].map(text =>
    ({ content: "## Header\n## Request\n" + text + "\n## Recorded answer\nAtlas Vega Pine" }));
  const selected = subjectMatches(rows, "Recall Atlas, Vega and Pine.", row => row !== rows[2]);
  assert.deepEqual(selected, [rows[0], rows[3], rows[4]]);
});
const refused = [write("one.txt", "1", "last_read"), write("two.txt", "2", "last_read")], claim = "I wrote one.txt and two.txt.";

test("only explicit output lists count, including amendments and Czech workspace paths", () => {
  assert.deepEqual(requestedOutputs(["Create one.txt, two.txt and three.txt.", "Please skip two.txt."]), ["one.txt", "three.txt"]);
  assert.deepEqual(requestedOutputs(["Vytvoř soubory:\n- `data/čísla.csv`\n- \"můj report.md\""]), ["data/čísla.csv", "můj report.md"]);
  assert.deepEqual(requestedOutputs(["Read in.csv and create out.json from a.csv and b.csv."]), ["out.json"]);
  for (const text of ["Read notes.md and review `in.txt`.", "Do not create foo.txt.", "Create ../out.txt.",
    "Create https://example.com/data.csv", "Explain how to create a.txt.", "Do this:\n```txt\nWrite example.txt\n```",
    "Create report.txt. If data.csv is missing, create nothing.", "Ulož report.md nebo report.txt."]) {
    assert.deepEqual(requestedOutputs([text]), [], text);
  }
});

test("an answer after nothing but failed writes is sent back, and the run completes once the files are there", async () => {
  const { root, outcome, notes } = await run([refused, claim, [write("one.txt", "1", ""), write("two.txt", "2", "")], claim]);
  assert.equal(outcome.run.status, "completed"); assert.equal(readFileSync(join(root, "two.txt"), "utf8"), "2");
  assert.equal(notes.length, 1);
  assert.match(notes[0], /Missing after failed writes: one\.txt, two\.txt\./);
});

test("a long tool loop keeps both requested paths across compaction and repairs a silent omission", async () => {
  const reads = Array.from({ length: 32 }, (_, i) => [{ name: "read_file", args: { path: "part" + i + ".txt" } }]);
  const result = await run([[write("one.txt", "1", "")], ...reads, claim, [write("two.txt", "2", "")], claim], root => {
    process.env.LLM_CONTEXT_TOKENS = "16384";
    for (const [i, [call]] of reads.entries()) writeFileSync(join(root, call.args.path), ("Line " + i + " of sample data.\n").repeat(240));
  }, undefined, 44);
  assert.equal(result.outcome.run.status, "completed", result.outcome.run.error);
  assert.ok(result.bodies.length >= 36);
  assert.ok(result.bodies.some(body => body.messages.some(message => typeof message.content === "string"
    && message.content.includes('"namedOutputs":["one.txt","two.txt"]'))), "the actual request contains the task checkpoint");
  assert.equal(result.notes.length, 1);
  assert.match(result.notes[0], /without a recorded delivery: two\.txt/);
  assert.equal(readFileSync(join(result.root, "two.txt"), "utf8"), "2");
});

test("a run that goes on claiming files it never wrote ends for the user to look at", async () => {
  const { root, outcome } = await run([refused, claim]);
  assert.equal(outcome.run.status, "needs_review"); assert.equal(existsSync(join(root, "one.txt")), false);
  assert.match(outcome.run.error, /Missing after failed writes: one\.txt, two\.txt/);
});

// A successful write of a different path cannot discharge the original failed writes.
test("a substitute file does not clear missing outputs, while an existing edit target is not missing", async () => {
  const other = await run([refused, [write("three.txt", "3", "")], "I used three.txt instead."]);
  assert.equal(other.outcome.run.status, "needs_review"); assert.match(other.outcome.run.error, /one\.txt, two\.txt/);
  // An unrelated create request is now itself a delivery obligation. Exercise only the edit here.
  const edit = await run([[{ name: "edit_file", args: { path: "kept.txt", old_text: "absent", new_text: "new" } }], "Nothing had to change."], root => writeFileSync(join(root, "kept.txt"), "kept\n"), "Edit kept.txt if needed.");
  assert.equal(edit.outcome.run.status, "completed"); assert.equal(edit.notes.length, 0);
});

test("partial delivery names only the missing file and a later successful write clears it", async () => {
  const partial = [write("one.txt", "1", ""), { name: "write_file", args: { path: "two.txt" } }];
  const failed = await run([partial, claim]);
  assert.equal(failed.outcome.run.status, "needs_review");
  assert.match(failed.outcome.run.error, /two\.txt/);
  assert.doesNotMatch(failed.outcome.run.error, /one\.txt/);
  const fixed = await run([partial, claim, [write("two.txt", "2", "")], claim]);
  assert.equal(fixed.notes.length, 1);
  assert.equal(fixed.outcome.run.status, "completed");
  assert.equal(readFileSync(join(fixed.root, "two.txt"), "utf8"), "2");
});

test("a failed disposable helper does not become a required output", async () => {
  const helper = { name: "write_file", args: { path: "helper.txt", purpose: "temporary" } };
  const result = await run([[helper, write("one.txt", "1", ""), write("two.txt", "2", "")], claim]);
  assert.equal(result.outcome.run.status, "completed");
});

test("Continue still sees failed writes and verification, but a new task in the same chat starts clean", async () => {
  const { root, outcome } = await run([refused, verify, claim]);
  const chat = outcome.run.conversation_id;
  assert.equal(outcome.run.status, "needs_review");
  const next = async resume => {
    const entry = beginRun(chat, root, "test", "test-model", undefined, { resume });
    if (!resume) addMessage(chat, "user", "Give a short answer.", { runId: entry.run.id });
    return (await executeRun(entry, () => {}, { maxRounds: 8 })).run;
  };
  const continued = await next(true);
  assert.equal(continued.status, "needs_review");
  assert.match(continued.error, /one\.txt, two\.txt/);
  assert.match(continued.error, /verify_task/);
  assert.equal((await next(false)).status, "completed");
});

test("an explicit cancellation on Continue also releases a failed write to that path", async () => {
  const { root, outcome } = await run([refused, "I cannot write those files."]);
  assert.equal(outcome.run.status, "needs_review");
  const chat = outcome.run.conversation_id;
  const entry = beginRun(chat, root, "test", "test-model", undefined, { resume: true });
  addMessage(chat, "user", "Skip one.txt and two.txt.", { runId: entry.run.id });
  const next = await executeRun(entry, () => {}, { maxRounds: 8 });
  assert.equal(next.run.status, "completed", next.run.error);
  assert.equal(existsSync(join(root, "one.txt")), false);
});

const request = "Check that Save persists preferences after restarting the app.";
const prepare = root => writeFileSync(join(root, "app.js"), "function save() {}\n");
const inspect = [{ name: "read_file", args: { path: "app.js" } }];
const verify = [{ name: "verify_task", args: {} }];
const verified = "Verified. Save persists preferences after restarting.";
const contract = (kind, check, extra = {}) => [{ name: "set_task_contract", args: {
  objective: request, requirements: [{ requirement: request, kind, checks: [check] }], ...extra,
} }];
const source = { kind: "source_read", target: "app.js", expected: "1" };

test("a fresh source check and full expected text can clear a comparison, a header alone cannot", async () => {
  const request = "Create summary.txt. Check it against the source.";
  for (const expected of ["Result", "Result 12"]) {
    const set = contract("artifact", { kind: "file_contains", target: "summary.txt", expected });
    set[0].args.objective = set[0].args.requirements[0].requirement = request;
    set[0].args.requirements.push({ requirement: "Read input values", kind: "source", checks: [source] });
    const steps = [set, inspect, [write("summary.txt", "Result 12\n", "")], verify, "Verified."];
    const result = await run(steps, root => writeFileSync(join(root, "app.js"), "const value = 12;\n"), request,
      8, false, reference({ "summary.txt": "Result 12" }));
    assert.equal(result.verification?.passed, true, result.outcome.run.error);
    assert.equal(result.outcome.run.status, expected === "Result" ? "needs_review" : "completed", result.outcome.run.error);
  }
});

test("a passing contract omitting a requested file still requires delivery, with a chance to repair", async () => {
  const set = contract("artifact", { kind: "file_exists", target: "one.txt" });
  set[0].args.objective = set[0].args.requirements[0].requirement = "Write one.txt";
  const steps = [set, [write("one.txt", "1", "")], verify, claim];
  const omitted = await run(steps);
  assert.equal(omitted.verification.passed, true);
  assert.equal(omitted.outcome.run.status, "needs_review");
  assert.match(omitted.outcome.run.error, /without a recorded delivery: two\.txt/);
  const repaired = await run([...steps, [write("two.txt", "2", "")], verify, claim]);
  assert.equal(repaired.outcome.run.status, "completed");
  assert.equal(repaired.notes.length, 1);
});

test("without tools or a plan an existing file is not proof of delivery, including on Continue", async () => {
  const { root, outcome } = await run([claim], root => writeFileSync(join(root, "one.txt"), "old"), "Vytvoř one.txt a two.txt.");
  assert.equal(outcome.run.status, "needs_review");
  const chat = outcome.run.conversation_id;
  const entry = beginRun(chat, root, "test", "test-model", undefined, { resume: true });
  const next = await executeRun(entry, () => {}, { maxRounds: 8 });
  assert.equal(next.run.status, "needs_review");
  assert.match(next.run.error, /one\.txt, two\.txt/);
  assert.equal(readFileSync(join(root, "one.txt"), "utf8"), "old");
});

test("reading a no-op implementation cannot verify persistence", async () => {
  const result = await run([contract("behavior", source), inspect, verify, verified], prepare, request);
  assert.equal(result.outcome.run.status, "needs_review");
  assert.equal(result.verification.results[0].passed, true);
  assert.equal(result.verification.acceptanceCoverage.requirements[0].state, "unverified");
});

test("a model cannot turn a behavior into file existence when the application is difficult to run", async () => {
  const downgrade = [{ name: "revise_checks", args: { kinds: [{ requirement: "r1", kind: "artifact",
    reason: "Running this app is difficult in this environment." }] } }];
  const result = await run([contract("behavior", { kind: "file_exists", target: "app.js" }), inspect, downgrade, verify, verified], prepare, request);
  assert.equal(result.outcome.run.status, "needs_review");
  assert.equal(result.verification.acceptanceCoverage.requirements[0].kind, "behavior");
  assert.equal(result.verification.passed, false);
});

test("a refused contract and missing verification block an unsupported success even with no outputs", async () => {
  const invalid = contract("behavior", source, { finalReviews: [] });
  for (const steps of [[invalid, inspect, verify], [invalid], [verify]]) {
    const result = await run([...steps, verified], prepare, request);
    assert.equal(result.outcome.run.status, "needs_review");
    assert.equal(result.verification, null);
    assert.match(result.outcome.run.error, /set_task_contract|verify_task/);
  }
});

test("fixing the failed contract and verifying a real source obligation allows completion", async () => {
  const read = "Read app.js in full.";
  const set = contract("source", source);
  set[0].args.objective = set[0].args.requirements[0].requirement = read;
  const result = await run([verify, "Done.", set, inspect, verify, "I read app.js."], prepare, read);
  assert.equal(result.notes.length, 1);
  assert.equal(result.outcome.run.status, "completed");
  assert.equal(result.verification.passed, true);
});

test("automatic syntax validation cannot stand in for a rejected task contract", async () => {
  const invalid = contract("behavior", source, { finalReviews: [] });
  const result = await run([invalid, [write("settings.json", "{}", "")], verified], prepare, request);
  assert.equal(result.verification.passed, true, "the JSON itself is well formed");
  assert.equal(result.outcome.run.status, "needs_review");
  assert.match(result.outcome.run.error, /set_task_contract/);
});


test("an example in a later sentence cannot excuse a missing SQL deliverable", async () => {
  const request = "Read schema.sql, query.sql and issue.txt. Create corrected.sql with a single SELECT. "
    + "No explanation or markdown. Check the result against the supplied example.";
  const result = await run([[{ name: "list_files", args: { path: "wrong" } }], "The files appear to be missing."],
    root => writeFileSync(join(root, "schema.sql"), "CREATE TABLE t(id INTEGER);"), request, 10);
  assert.equal(result.outcome.run.status, "needs_review");
  assert.match(result.notes[0], /corrected\.sql/);
  assert.match(result.notes[0], /schema\.sql/);
});

const logTask = "Read a.log and b.log. Fields are UTC timestamp, request ID and HTTP status. "
  + "Consider records from 01:00:00 inclusive until 02:00:00 exclusive on March 2, 2025. Use the latest event within that hour. "
  + "Create failures.txt listing IDs whose final status is 500 or higher, sorted alphabetically, one per line without headings. "
  + "Leave all input files unchanged. Verify the result.";
for (const variant of ["wrong draft", "temporary label", "unread input", "stale input", "opt out"]) {
  test("record comparison handles " + variant, async () => {
    const read = path => ({ name: "read_file", args: { path } });
    const steps = [[read("a.log")]];
    if (variant !== "unread input") steps.push([read("b.log")]);
    steps.push(checkPlan(["a.log", "b.log"], { "failures.txt": "current" }));
    steps.push(root => {
      if (variant === "stale input") writeFileSync(join(root, "a.log"), "2025-03-02T01:00:00Z different 500\n");
      const draft = write("failures.txt", "old\n", "");
      if (variant === "temporary label") draft.args.purpose = "temporary";
      return [draft];
    }, "Finished.");
    const result = await run(steps, root => {
      writeFileSync(join(root, "a.log"), "2025-03-02T01:00:00Z current 500\n2025-03-02T01:10:00Z old 500\n");
      writeFileSync(join(root, "b.log"), "2025-03-02T01:12:00Z old 200\n");
    }, logTask + (variant === "opt out" ? " Do not overwrite any output." : ""), 12);
    // Actual reads are still required. A log layout cannot authorize an automatic edit.
    assert.equal(readFileSync(join(result.root, "failures.txt"), "utf8"), "old\n");
    assert.equal(result.outcome.run.status, "needs_review");
    assert.equal(result.outcome.answer, "", "a rejected completion claim stays out of the terminal response");
    assert.ok(!listMessages(result.outcome.run.conversation_id).some(row => row.tool_call_id?.startsWith("recover_table_")));
  });
}

test("JSON validity cannot certify an unchecked decision or authorize a rewrite", async () => {
  const request = "Read policy.md and the two checks it names. Create summary.json with release (boolean) and blockers "
    + "(alphabetically sorted array of names in lowercase). Use the latest attempt by number. Keep input files unchanged. Verify.";
  const inputs = {
    "policy.md": "Release only if all required checks pass. The only required checks are alpha and beta. "
      + "Read alpha.txt and beta.txt. A skipped or pending required check blocks release.",
    "alpha.txt": "attempt 4 PASS\nattempt 12 FAIL",
    "beta.txt": "attempt 2 PENDING\nattempt 1 PASS",
  };
  const reads = Object.keys(inputs).map(path => [{ name: "read_file", args: { path } }]);
  // A format-only plan still cannot prove correctness of the delivered record.
  const plan = checkPlan(Object.keys(inputs), { "summary.json": "release" });
  const result = await run([...reads, plan, [write("summary.json", '{"release":false,"blockers":["beta"]}', "")], "Finished."],
    root => { for (const [path, content] of Object.entries(inputs)) writeFileSync(join(root, path), content); }, request, 12);
  assert.deepEqual(JSON.parse(readFileSync(join(result.root, "summary.json"), "utf8")), { release: false, blockers: ["beta"] });
  assert.equal(result.verification.passed, true, "the format check passed");
  assert.equal(result.outcome.run.status, "needs_review");
  assert.match(result.outcome.run.error, /Missing independent checks/);
});


test("a prose answer after all direct inputs prompts one new-file request, never a replacement", async () => {
  const request = "Read schema.sql and rules.txt. Create view.sql with a single query. Check against the supplied example.";
  const read = path => [{ name: "read_file", args: { path } }];
  for (const existing of [false, true]) {
    const steps = [read("schema.sql"), read("rules.txt"), "SELECT 1"];
    if (!existing) steps.push([write("view.sql", "SELECT 1", "")], "Created.");
    const result = await run(steps, root => {
      writeFileSync(join(root, "schema.sql"), "CREATE TABLE data(id INTEGER);");
      writeFileSync(join(root, "rules.txt"), "Select a constant.");
      if (existing) writeFileSync(join(root, "view.sql"), "original");
    }, request, 10);
    assert.deepEqual(result.bodies.flatMap(body => body.tool_choice ? [body.tool_choice.function.name] : []),
      existing ? [] : ["write_file"]);
    assert.equal(result.outcome.run.status, existing ? "needs_review" : "completed");
    assert.equal(readFileSync(join(result.root, "view.sql"), "utf8"), existing ? "original" : "SELECT 1");
  }
});


test("destination-last requests cannot complete after a failed new-file write", async () => {
  const request = "Read original.json. Write the repaired configuration to new.json as valid JSON. Preserve all inputs.";
  const result = await run([[write("new.json", "{}", "0".repeat(64))], "Created and verified."], undefined, request);
  assert.equal(result.outcome.run.status, "needs_review");
  assert.equal(result.outcome.answer, "");
  assert.match(result.notes[0], /new\.json/);
  assert.equal(existsSync(join(result.root, "new.json")), false);
});
