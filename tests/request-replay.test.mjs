import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeProvider, reply, tempWorkspace } from "./helpers.mjs";
import { applyTransforms, extractPath, readAnswer, readVariants, replayMarkdown, signature, summarizeReplays } from "../scripts/request-replay-core.mjs";
import { readRecording, replayRecording } from "../scripts/request-replay.mjs";
import { outsideRepository, startRecorder } from "../scripts/request-recorder.mjs";

// A recorded request sent again with one thing changed, and what came back counted: the method of 2026-12-06 and
// 2026-12-07 as code. One answer says nothing; eight each way say whether the change moved the model.
const root = fileURLToPath(new URL("..", import.meta.url));
const tool = name => ({ type: "function", function: { name, description: "", parameters: { type: "object", properties: {} } } });
const recorded = () => ({ model: "owner-model", stream: true, max_tokens: 2048, chat_template_kwargs: { enable_thinking: true },
  messages: [{ role: "system", content: "You are Spark. Team: Forge (coder), Sage (reviewer)." }, { role: "user", content: "PRIVATE-TASK Review the module." }],
  tools: [tool("delegate_tasks"), tool("update_plan")] });

test("a variant changes a copy of the recording in the ways it names, and a transform that changes nothing is an error", () => {
  const body = recorded();
  const next = applyTransforms(body, [{ set: { reasoning_effort: "low", "chat_template_kwargs.enable_thinking": false, "extra.deep.value": 1 } }, { unset: ["max_tokens"] },
    { appendSystem: " Forge failed twice." }, { replaceText: { from: "Review", to: "Audit" } }, { dropTool: "update_plan" }]);
  assert.equal(next.reasoning_effort, "low"); assert.equal(next.chat_template_kwargs.enable_thinking, false); assert.deepEqual(next.extra, { deep: { value: 1 } });
  assert.equal("max_tokens" in next, false);
  assert.equal(next.messages[0].content, "You are Spark. Team: Forge (coder), Sage (reviewer). Forge failed twice.");
  assert.equal(next.messages[1].content, "PRIVATE-TASK Audit the module."); assert.deepEqual(next.tools.map(item => item.function.name), ["delegate_tasks"]);
  assert.deepEqual(body, recorded(), "the recording itself is never changed");
  assert.deepEqual(applyTransforms({ messages: [{ role: "user", content: [{ type: "text", text: "a b" }] }] }, [{ appendSystem: "S" }, { replaceText: { from: "a", to: "c" } }]).messages,
    [{ role: "system", content: "S" }, { role: "user", content: [{ type: "text", text: "c b" }] }]);
  assert.throws(() => applyTransforms(body, [{ replaceText: { from: "absent", to: "x" } }]), /occurs in no message/);
  assert.throws(() => applyTransforms(body, [{ dropTool: "browser" }]), /does not offer browser/);
  assert.throws(() => applyTransforms(body, [{ rename: "x" }]), /Unknown or malformed transform/);
  assert.throws(() => applyTransforms(body, [{ set: { a: 1 }, unset: ["b"] }]), /exactly one of/);
  assert.deepEqual(readVariants(undefined), { recorded: [] });
  assert.throws(() => readVariants({ a: "not a list" }), /name: \[transforms\]/);
});

test("a streamed answer is read as text, thought, calls and how it ended; a call's arguments arrive in pieces", () => {
  const event = value => `data: ${JSON.stringify(value)}\r\n\r\n`;
  const stream = event({ choices: [{ delta: { reasoning_content: "Forge " } }] }) + event({ choices: [{ delta: { reasoning_content: "failed." } }] })
    + event({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "delegate_tasks", arguments: '{"tasks":[{"bot_id":"re' } }] } }] })
    + event({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'viewer"},{"bot_id":"coder"}]}' } }, { index: 1, function: { name: "update_plan", arguments: "{}" } }] } }] })
    + event({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 900, completion_tokens: 40 } }) + "data: [DONE]";
  const answer = readAnswer(stream, true);
  assert.equal(answer.reasoning, "Forge failed."); assert.equal(answer.content, ""); assert.equal(answer.finish, "tool_calls");
  assert.deepEqual(answer.calls, [{ name: "delegate_tasks", arguments: '{"tasks":[{"bot_id":"reviewer"},{"bot_id":"coder"}]}' }, { name: "update_plan", arguments: "{}" }]);
  assert.equal(answer.promptTokens, 900); assert.equal(answer.completionTokens, 40);
  assert.equal(signature({ answer }), "calls delegate_tasks,update_plan");
  assert.equal(signature({ answer }, { extract: "tasks.*.bot_id" }), "calls delegate_tasks,update_plan [reviewer, coder]");
  assert.equal(signature({ answer }, { extract: "steps", extractFrom: "update_plan" }), "calls delegate_tasks,update_plan []");
  const plain = readAnswer(JSON.stringify({ choices: [{ message: { content: "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 5 } }), false);
  assert.equal(plain.content, "Done."); assert.equal(signature({ answer: plain }), "answer");
  const none = { content: " ", reasoning: "long thought", calls: [], finish: "stop" };
  assert.equal(signature({ answer: none }), "empty"); assert.equal(signature({ answer: { ...none, finish: "length" } }), "cut");
  assert.equal(signature({ answer: { ...none, content: "Half an ans", finish: "length" } }), "answer, cut at the limit");
  assert.equal(signature({ error: "502" }), "error 502");
  assert.equal(signature({ answer: { ...none, calls: [{ name: "delegate_tasks", arguments: "{not json" }] } }, { extract: "tasks" }), "calls delegate_tasks [unreadable arguments]");
  assert.deepEqual(extractPath({ a: [{ b: 1 }, { b: "x" }, { c: 2 }] }, "a.*.b"), ["1", "x"]); assert.deepEqual(extractPath({ a: 1 }, "a.b"), []);
});

test("replays are counted per variant, the commonest answer first, with the medians of time and thought", () => {
  const row = (variant, text, ms, thoughtChars = 0) => ({ variant, signature: text, ms, firstMs: ms / 2, thoughtChars, answerChars: 0 });
  const summary = summarizeReplays([row("recorded", "calls delegate_tasks [coder]", 100, 10), row("recorded", "calls delegate_tasks [coder]", 300, 30),
    row("recorded", "empty", 200, 20), row("with record", "calls delegate_tasks [reviewer]", 400)]);
  assert.deepEqual(summary[0], { variant: "recorded", sent: 3, outcomes: [{ signature: "calls delegate_tasks [coder]", count: 2 }, { signature: "empty", count: 1 }],
    medianMs: 200, medianFirstMs: 100, medianThoughtChars: 20, medianAnswerChars: 0 });
  const markdown = replayMarkdown(summary, { recording: "request-0001.json", model: "owner-model", repeat: 3 });
  assert.match(markdown, /Recording: request-0001\.json\. Model: owner-model\. 3 request\(s\) per variant\./);
  assert.match(markdown, /## recorded\n\nMedian time 200 ms, to the first output 100 ms; median thought 20 characters, answer 0\./);
  assert.match(markdown, /\| 2 of 3 \| calls delegate_tasks \[coder\] \|/); assert.match(markdown, /\| 1 of 1 \| calls delegate_tasks \[reviewer\] \|/);
});

test("a recording is replayed as it was and with a variant, and the difference in what the model decided is counted", async () => {
  const seen = [];
  const provider = await fakeProvider((body, response, _count, request) => {
    seen.push({ body, key: request.headers.authorization, url: request.url });
    const system = body.messages.find(message => message.role === "system").content;
    if (system.includes("BROKEN")) { response.writeHead(500); return response.end("no"); }
    reply(response, { thinking: "Who should take it?", calls: [{ name: "delegate_tasks", args: { tasks: [{ bot_id: system.includes("failed twice") ? "reviewer" : "coder" }] } }] });
  });
  try {
    const recording = { schema: "recorded-request-v1", path: "/v1/chat/completions", body: recorded() };
    const variants = { recorded: [], "with the record": [{ appendSystem: " Forge failed twice." }], broken: [{ appendSystem: " BROKEN" }] };
    const result = await replayRecording({ recording, to: provider.url, variants, repeat: 3, extract: "tasks.*.bot_id", key: "replay-key", model: "another-model" });
    assert.equal(result.rows.length, 9); assert.equal(result.model, "another-model");
    assert.deepEqual(result.summary.map(item => [item.variant, item.outcomes]), [
      ["recorded", [{ signature: "calls delegate_tasks [coder]", count: 3 }]],
      ["with the record", [{ signature: "calls delegate_tasks [reviewer]", count: 3 }]],
      ["broken", [{ signature: "error 500", count: 3 }]]]);
    assert.equal(result.summary[0].medianThoughtChars, "Who should take it?".length);
    assert.ok(seen.every(item => item.key === "Bearer replay-key" && item.url === "/v1/chat/completions" && item.body.model === "another-model"));
    assert.equal(seen[0].body.messages[0].content, recorded().messages[0].content, "the first variant is the recording, byte for byte");
    assert.ok(!JSON.stringify(result).includes("PRIVATE-TASK") && !JSON.stringify(result).includes("Who should"), "a result holds no text of the request or of an answer");
    // A mistake in a later variant costs no request.
    const before = seen.length;
    await assert.rejects(replayRecording({ recording, to: provider.url, variants: { recorded: [], wrong: [{ dropTool: "browser" }] }, repeat: 2 }), /does not offer browser/);
    assert.equal(seen.length, before);
    // A bare body goes to <to>/chat/completions; a recording of another endpoint is refused.
    await replayRecording({ recording: recorded(), to: provider.url, repeat: 1 });
    assert.equal(seen.at(-1).url, "/v1/chat/completions"); assert.equal(seen.at(-1).key, undefined);
    assert.throws(() => readRecording({ schema: "recorded-request-v1", path: "/v1/messages", body: recorded() }), /Only chat completions/);
    assert.throws(() => readRecording({ nothing: true }), /neither a recorded request/);
  } finally { await provider.close(); }
});

test("the recorder passes a request through unchanged and saves its body, never a header; the saved file replays", async () => {
  const temp = tempWorkspace(), upstreamSeen = [];
  const provider = await fakeProvider((body, response, _count, request) => {
    upstreamSeen.push({ body, key: request.headers.authorization, url: request.url });
    reply(response, { content: "The module is fine." });
  });
  let recorder;
  try {
    assert.equal(outsideRepository(join(root, "docs", "requests")), false); assert.equal(outsideRepository(temp.path), true);
    await assert.rejects(startRecorder({ to: provider.url, out: join(root, "docs", "requests"), port: 0 }), /outside the repository/);
    const lines = [];
    recorder = await startRecorder({ to: provider.url, out: join(temp.path, "requests"), port: 0, log: line => lines.push(line) });
    const response = await fetch(`${recorder.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer SECRET-KEY-123" }, body: JSON.stringify(recorded()) });
    const text = await response.text();
    assert.equal(response.status, 200); assert.match(response.headers.get("content-type"), /text\/event-stream/);
    assert.equal(readAnswer(text, true).content, "The module is fine.", "the app gets the server's answer");
    assert.deepEqual(upstreamSeen[0], { body: recorded(), key: "Bearer SECRET-KEY-123", url: "/v1/chat/completions" }, "the server gets the app's request, key included");
    assert.equal((await fetch(`${recorder.url}/v1/models`)).status, 404, "another request passes through with its own status");
    const files = readdirSync(join(temp.path, "requests"));
    assert.deepEqual(files, ["request-0001.json"], "only chat requests are saved");
    const raw = readFileSync(join(temp.path, "requests", files[0]), "utf8"), saved = JSON.parse(raw);
    assert.equal(saved.schema, "recorded-request-v1"); assert.equal(saved.path, "/v1/chat/completions"); assert.deepEqual(saved.body, recorded());
    assert.equal(saved.response.status, 200); assert.ok(saved.response.bytes > 0 && saved.response.ms >= 0);
    assert.ok(!raw.includes("SECRET-KEY-123") && !/authorization/i.test(raw) && !raw.includes("The module is fine"), "no header and no answer text is written");
    assert.match(lines[0], /request-0001\.json: owner-model, 2 messages, 2 tools, status 200/);
    const replayed = await replayRecording({ recording: saved, to: provider.url, repeat: 2 });
    assert.deepEqual(replayed.summary[0].outcomes, [{ signature: "answer", count: 2 }]);
    await provider.close();
    assert.equal((await fetch(`${recorder.url}/v1/chat/completions`, { method: "POST", body: "{}" })).status, 502, "a server that is gone is said, not hidden");
  } finally { await recorder?.close(); await provider.close().catch(() => {}); temp.cleanup(); }
});

test("the replay command writes a report without the request's text and refuses a call it cannot make", async () => {
  const temp = tempWorkspace();
  const provider = await fakeProvider((_body, response) => reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: [{ bot_id: "coder" }] } }] }));
  const run = (args, env = {}) => new Promise((accept, reject) => {
    const child = spawn(process.execPath, ["scripts/request-replay.mjs", ...args], { cwd: root, windowsHide: true, env: { ...process.env, ...env } });
    let stdout = "", stderr = ""; child.stdout.on("data", chunk => { stdout += chunk; }); child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject); child.on("close", code => accept({ code, stdout, stderr }));
  });
  try {
    const file = join(temp.path, "request-0001.json"), out = join(temp.path, "out");
    writeFileSync(file, JSON.stringify({ schema: "recorded-request-v1", path: "/v1/chat/completions", body: recorded() }));
    const done = await run([file, "--to", provider.url, "--repeat", "2", "--extract", "tasks.*.bot_id", "--out", out]);
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stdout, /\| 2 of 2 \| calls delegate_tasks \[coder\] \|/); assert.match(done.stderr, /recorded #2: calls delegate_tasks \[coder\]/);
    const raw = readFileSync(join(out, "results.json"), "utf8"), report = JSON.parse(raw);
    assert.equal(report.schema, "request-replay-v1"); assert.equal(report.rows.length, 2); assert.equal(report.recording, "request-0001.json");
    assert.ok(!raw.includes("PRIVATE-TASK") && !readFileSync(join(out, "report.md"), "utf8").includes("PRIVATE-TASK"));
    assert.equal((await run([file])).code, 2, "no server named");
    assert.equal((await run([file, "--to", "http://user:pass@127.0.0.1:9/v1"])).code, 2, "a key never goes into the address");
    assert.equal((await run([file, "--to", provider.url, "--repeat", "0"])).code, 2);
    assert.equal((await run([join(temp.path, "absent.json"), "--to", provider.url])).code, 2);
    assert.equal((await run([file, "--to", "http://127.0.0.1:9/v1", "--repeat", "1", "--seconds", "10"])).code, 1, "nothing but failures is not a measurement");
  } finally { await provider.close(); temp.cleanup(); }
});
