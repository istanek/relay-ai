import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { RunProgress } from "../lib/runProgress.ts";
import { isRepeatedActionLoop } from "../lib/runLoopDispatch.ts";
import { recoveryPacket, recoveryInstruction } from "../lib/runRecovery.ts";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, listMessages, saveContract, saveReceipt } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { runChat } from "../lib/llm.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const cleanups = [], original = { ...process.env };
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const digest = value => createHash("sha256").update(value).digest("hex");
const file = (content = "alpha\nbeta", startLine = 1, sha256 = "original") => ({ path: "page.txt", sha256, startLine, totalLines: 100, content });

test("measured repeated reads ignore changing max_lines and equivalent paths, then stop after one bounded correction", () => {
  const tracker = new RunProgress();
  assert.equal(tracker.observe("read_file", { path: "page.txt" }, file(), "done").fresh, true);
  let warnings = 0, last;
  for (let n = 0; n < 7; n++) {
    last = tracker.observe("read_file", { path: n % 2 ? "./page.txt" : "page.txt", max_lines: 100 + n }, file(), "done");
    warnings += Number(last.warning);
  }
  assert.equal(warnings, 1); assert.equal(last.stop, true);
  assert.match(tracker.reason(), /unfinished/);
});

test("new file ranges, changed hashes and archive pages remain progress", () => {
  const tracker = new RunProgress();
  for (let page = 1; page < 20; page++) {
    assert.equal(tracker.observe("read_file", { path: "page.txt", start_line: page }, file(`line ${page}`, page), "done").fresh, true);
    assert.equal(tracker.observe("obs_recall", { handle: "h", page }, { handle: "h", page, text: `Evidence ${page}` }, "done").stop, false);
  }
  assert.equal(tracker.observe("read_file", { path: "page.txt" }, file("new alpha", 1, "changed"), "done").fresh, true);
  assert.equal(tracker.instruction(), "");
});

test('recorded repeated scroll amounts continue while viewport advances, then boundary no-ops stop', () => {
  const tracker=new RunProgress(), repeat={previousActions:'',repeated:0};
  const batch=()=>[{id:'scroll',type:'function',function:{name:'browser',arguments:'{"action":"scroll","amount":800}'}}];
  tracker.observe('browser',{action:'open'},{url:'relay-test/index.html',browserSession:{id:'session'},page:'viewport 1281x802 · scroll 0/2789'},'done');
  for(const [y,label] of [[800,'All'],[1600,'ADD TO CART'],[1987,'Back to top']]){
    assert.equal(isRepeatedActionLoop(repeat,batch()),false,'Third identical scroll is not refused before its changed observation');
    const measured=tracker.observe('browser',{action:'scroll',amount:800},{summary:`Scrolled · scroll ${y}/2789 · 1 element came into view`,
      ms:y,newElements:[`[e${y}] button: ${label}`],changed:''},'done');
    assert.equal(measured.fresh,true);assert.equal(measured.stop,false);
  }
  let measured,warnings=0;
  for(let n=0;n<7;n++){
    assert.equal(isRepeatedActionLoop(repeat,batch()),false);
    measured=tracker.observe('browser',{action:'scroll',amount:n%2?800:900,ref:`e${n}`},{summary:`Scrolled to e${n} · scroll 1987/2789 · 1 element came into view`,
      ms:n+1,elapsedMs:n*3,newElements:[`[e${500+n}] button: Back to top`],changed:''},'done');
    warnings+=Number(measured.warning);assert.equal(measured.fresh,false,'Timing, wording, ref IDs and requested amount cannot invent movement');
  }
  assert.equal(warnings,1);assert.equal(measured.stop,true);assert.equal(measured.stalled,7);
});

test('structured scroll observations measure horizontal positions, not metadata churn', () => {
  const tracker=new RunProgress();
  const result=(x,y)=>({scroll:{x,y,width:4000,height:1000},summary:'Scrolled',newElements:[],changed:''});
  assert.equal(tracker.observe('browser',{action:'scroll'},result(800,0),'done').fresh,true);
  assert.equal(tracker.observe('browser',{action:'scroll'},result(1600,0),'done').fresh,true);
  let last;
  for(let n=0;n<7;n++)last=tracker.observe('browser',{action:'scroll',amount:n},{...result(1600,0),ms:n,requestId:`new-${n}`},'done');
  assert.equal(last.stop,true);
  const noEvidence=new RunProgress();
  for(let n=0;n<7;n++)last=noEvidence.observe('browser',{action:'scroll'},{summary:`Unstructured success ${n}`,scroll:{x:'bad',y:n},ms:n},'done');
  assert.equal(last.stop,true,'Malformed or missing observed positions are not proof of movement');
});

test("different search queries returning the same matched lines cannot pretend progress", () => {
  const tracker = new RunProgress(), result = { scanned: 1, matches: [{ path: "page.txt", line: 7, text: "broken sample data" }], truncated: false };
  assert.equal(tracker.observe("search_files", { query: "broken" }, result, "done").fresh, true);
  let last;
  for (let n = 0; n < 8; n++) last = tracker.observe("search_files", { query: `different spelling ${n}` }, result, "done");
  assert.equal(last.stop, true);
});

test("new archive handles for identical result pages do not evade measured repetition", () => {
  const tracker = new RunProgress();
  tracker.observe("obs_recall", { handle: "first", page: 1 }, { handle: "first", tool: "read_file", page: 1, text: "Same current file bytes" }, "done");
  let last;
  for (let n = 0; n < 7; n++) last = tracker.observe("obs_recall", { handle: `new-${n}`, page: 1 }, { handle: `new-${n}`, tool: "read_file", page: 1, text: "Same current file bytes" }, "done");
  assert.equal(last.stop, true);
});

test("image recalls use content identity and missing text or malformed results never throw or invent evidence", () => {
  const tracker = new RunProgress(), sha256 = digest('saved image bytes');
  const first = tracker.observe('obs_recall', {}, {handle:'image-a', attachment_id:'image-a', sha256, historical:true}, 'done');
  assert.equal(first.fresh, true);
  const alias = tracker.observe('obs_recall', {}, {handle:'frame-alias', attachment_id:'image-b', sha256, capturedAt:Date.now()}, 'done');
  assert.equal(alias.fresh, false); assert.equal(alias.stalled, 1);
  assert.equal(tracker.observe('obs_recall', {}, {attachment_id:'changed', sha256:digest('different image')}, 'done').fresh, true);
  for (const result of [undefined, null, {}, {error:'Unknown handle'}, {text:null}, {text:123}, {text:''}, {attachment_id:'legacy', historical:true}, {attachment_id:'invalid', sha256:'not-a-hash'}]) {
    let measured;
    assert.doesNotThrow(()=>{ measured = tracker.observe('obs_recall', {}, result, 'done'); });
    assert.equal(measured.fresh, false);
  }
  assert.equal(tracker.observe('obs_recall', {}, {text:'valid evidence'}, 'error').fresh, false);
});

test("evicted source recovery is neutral and bounded by source bytes rather than handles or compaction generations", () => {
  const tracker = new RunProgress(), original = file('alpha\nbeta\ngamma', 1, digest('alpha\nbeta\ngamma'));
  tracker.observe('read_file', {}, original, 'done');
  for (let n=0;n<4;n++) tracker.observe('read_file', {}, original, 'done');
  const restored = {...original, contextRecovery:{reason:'omitted', sourceMessageId:'old-source'}};
  let measured = tracker.observe('read_file', {}, restored, 'done');
  assert.equal(measured.fresh, false); assert.equal(measured.restored, true); assert.equal(measured.stalled, 4);
  for (let n=0;n<3;n++) measured = tracker.observe('read_file', {}, {...restored, path:'./page.txt', contextRecovery:{reason:'packed', sourceMessageId:`new-source-${n}`}}, 'done');
  assert.equal(measured.stop, true, 'renamed source records and repeated compaction do not renew recovery');

  const limited = new RunProgress(), content=Array.from({length:8},(_,i)=>`line ${i}`).join('\n'), source=file(content,1,digest(content));
  limited.observe('read_file',{},source,'done');
  for(let n=0;n<5;n++) {
    const one={...source, content:`line ${n}`, startLine:n+1, contextRecovery:{reason:'omitted', sourceMessageId:'original'}};
    const read=limited.observe('read_file',{},one,'done');
    assert.equal(read.fresh,false); assert.equal(read.restored,n<4 ? true : undefined);
  }
  assert.equal(limited.observe('read_file',{},source,'done').stalled,2,'recovery does not clear the unchanged-evidence counter');
});

test("evicted archive recovery shares canonical source coverage across aliases", () => {
  const tracker=new RunProgress(), source=file('original content '.repeat(400),1,digest('original content '.repeat(400)));
  const payload=JSON.stringify(source), text=Buffer.from(payload).subarray(0,4096).toString();
  tracker.registerArchive('one','read_file',payload); tracker.registerArchive('two','read_file',payload);
  const page={handle:'one',tool:'read_file',page:1,text};
  tracker.observe('obs_recall',{},page,'done');
  const recovery={...page,contextRecovery:{reason:'omitted',sourceMessageId:'evicted-page'}};
  const restored=tracker.observe('obs_recall',{},recovery,'done');
  assert.equal(restored.fresh,false); assert.equal(restored.restored,true); assert.equal(restored.stalled,0);
  const again=tracker.observe('obs_recall',{}, {...recovery,handle:'two'},'done');
  assert.equal(again.fresh,false); assert.equal(again.restored,undefined); assert.equal(again.stalled,1);
});

test("overlapping archived file ranges deduplicate source bytes across shifted pages while new ranges remain useful", () => {
  const tracker = new RunProgress();
  const lines = Array.from({ length: 60 }, (_, n) => `${n}: žluťoučký ${"data ".repeat(110)}`);
  const archive = (handle, start, end) => {
    const payload = JSON.stringify(file(lines.slice(start - 1, end).join("\n"), start));
    tracker.registerArchive(handle, "read_file", payload);
    const bytes = Buffer.from(payload), pages = [];
    for (let offset = 0; offset < bytes.length; offset += 4096) {
      let from = offset, to = Math.min(bytes.length, offset + 4096);
      while (from > 0 && (bytes[from] & 0xc0) === 0x80) from--;
      while (to < bytes.length && (bytes[to] & 0xc0) === 0x80) to--;
      pages.push({ handle, tool: "read_file", page: pages.length + 1, text: bytes.subarray(from, to).toString("utf8") });
    }
    return pages;
  };
  for (const page of archive("original", 1, 40)) assert.equal(tracker.observe("obs_recall", {}, page, "done").fresh, true);
  for (const page of archive("shifted", 10, 40)) assert.equal(tracker.observe("obs_recall", {}, page, "done").fresh, false);
  for (const page of archive("new-range", 41, 60)) assert.equal(tracker.observe("obs_recall", {}, page, "done").fresh, true);
  let last;
  for (const page of [...archive("shifted-again", 2, 40), ...archive("shifted-third", 3, 40)]) last = tracker.observe("obs_recall", {}, page, "done");
  assert.equal(last.stop, true);
});

test("changed output and a changed check result reset inspection stagnation, cosmetic plan updates do not", () => {
  const tracker = new RunProgress();
  tracker.observe("read_file", {}, file(), "done");
  for (let n = 0; n < 3; n++) tracker.observe("read_file", {}, file(), "done");
  assert.equal(tracker.observe("edit_file", { path: "page.txt" }, { path: "page.txt", sha256: "changed" }, "done").stalled, 0);
  assert.equal(tracker.observe("verify_task", {}, { passed: false, checkedAt: 1, results: [{ passed: false, detail: "bad JSON" }] }, "error").fresh, true);
  assert.equal(tracker.observe("verify_task", {}, { passed: false, checkedAt: 2, results: [{ passed: false, detail: "bad JSON" }] }, "error").fresh, false);
  assert.equal(tracker.observe("verify_task", {}, { passed: true, checkedAt: 3, results: [{ passed: true }] }, "done").fresh, true);
  tracker.observe("update_plan", {}, { steps: ["old plan"] }, "done");
  assert.equal(tracker.observe("update_plan", {}, { steps: ["renamed plan"] }, "done").fresh, false);
});

function recordedFixture() {
  useProvider("http://127.0.0.1:1/v1", { LLM_MAX_ROUNDS: "20" });
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  process.env.SPARK_AGENT_HOME = join(temp.path, "agent");
  const conversation = createConversation("Recovery fixture");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { temp, conversation, entry };
}

test("Continue packet recovers original request, unchanged checks and previous failure without rewriting or reading another chat", () => {
  const { temp, conversation, entry } = recordedFixture();
  const original = addMessage(conversation.id, "user", "Keep the original chart and repair its sample data.", { runId: entry.run.id });
  const contract = { objective: "Repair original chart", scope: ["chart.html"], constraints: ["Do not weaken tests"], acceptance: ["JSON parses"],
    checks: [{ kind: "command", target: "node verify-chart.mjs", description: "Original JSON check" }], decisions: [], risks: [], proposedBy: "agent", runId: entry.run.id };
  saveContract(conversation.id, contract);
  addMessage(conversation.id, "tool", JSON.stringify({ exitCode: 1, stderr: "Unexpected token in demo-samples" }), { runId: entry.run.id, name: "run_command", state: "error", detail: "exit 1" });
  saveReceipt(entry.run.id, { userRequest: original.content, verification: { passed: false, results: [{ passed: false, check: contract.checks[0], detail: "JSON is invalid" }] } });
  finishRun(entry.run.id, "budget_exhausted", "Stopped reading without repair"); entry.dispose();
  const foreign = createConversation("Private other task"); addMessage(foreign.id, "user", "FOREIGN_CONTENT_MUST_NOT_APPEAR");
  const next = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(next.run.id, "stopped"); next.dispose(); });
  addMessage(conversation.id, "user", "Continue", { runId: next.run.id });
  const before = JSON.stringify(listMessages(conversation.id)), packet = recoveryPacket(conversation.id, next.run.id);
  assert.equal(packet.source.originalRequestMessageId, original.id);
  assert.equal(packet.originalRequest, original.content);
  assert.equal(packet.previousOutcome.status, "budget_exhausted");
  assert.equal(packet.contract.checks[0].target, "node verify-chart.mjs");
  assert.match(packet.recentToolFailures[0].result, /Unexpected token/);
  assert.equal(packet.failedChecks[0].detail, "JSON is invalid");
  assert.doesNotMatch(JSON.stringify(packet), /FOREIGN_CONTENT/);
  assert.match(recoveryInstruction(conversation.id, next.run.id), /small exact edit|smallest complete invalid block/);
  assert.equal(JSON.stringify(listMessages(conversation.id)), before);
  assert.deepEqual(getAgentState(conversation.id).contract, contract);
});

test("runtime interrupts varied no-progress inspections after correction instead of claiming completed", async () => {
  const { temp, conversation, entry } = recordedFixture();
  writeFileSync(join(temp.path, "page.txt"), "broken sample data\nkeep this line");
  addMessage(conversation.id, "user", "Repair page.txt.", { runId: entry.run.id });
  const provider = await fakeProvider((_body, response, count) => reply(response, { calls: count % 2
    ? [{ name: "read_file", args: { path: count % 3 ? "page.txt" : "./page.txt", max_lines: count + 20 } }]
    : [{ name: "search_files", args: { path: "page.txt", query: count % 4 ? "sample" : "broken" } }] }));
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const events = [], result = await runChat(conversation.id, event => events.push(event), { runId: entry.run.id, workspace: temp.path, endpoint: "test", model: "test-model" });
  assert.equal(result.status, "needs_review"); assert.match(result.reason, /unfinished/);
  assert.ok(provider.requests.length < 15);
  assert.equal(events.filter(event => event.type === "stage" && event.id.startsWith("progress_")).length, 1);
  assert.ok(provider.requests.some(request => JSON.stringify(request.messages).includes("one small targeted edit")));
  assert.equal(readFileSync(join(temp.path, "page.txt"), "utf8"), "broken sample data\nkeep this line");
});

test("runtime uses the correction to edit and freshly verify rather than treating all repeated reads as a failure", async () => {
  const { temp, conversation, entry } = recordedFixture();
  const content = "broken sample data\nkeep this line";
  writeFileSync(join(temp.path, "page.txt"), content);
  addMessage(conversation.id, "user", "Repair only the broken sample data in page.txt.", { runId: entry.run.id });
  saveContract(conversation.id, { objective: "Repair page", scope: ["page.txt"], constraints: [], acceptance: ["Repaired content"],
    checks: [{ kind: "file_contains", target: "page.txt", expected: "repaired sample data", description: "Content repaired" }], decisions: [], risks: [], proposedBy: "agent", runId: entry.run.id });
  let repaired = false;
  const provider = await fakeProvider((body, response) => {
    if (repaired) return reply(response, { content: "The sample data is repaired." });
    if (JSON.stringify(body.messages).includes("one small targeted edit")) {
      repaired = true;
      return reply(response, { calls: [{ name: "edit_file", args: { path: "page.txt", old_text: "broken", new_text: "repaired", expected_hash: digest(content) } }] });
    }
    reply(response, { calls: [{ name: "read_file", args: { path: "page.txt" } }] });
  });
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const result = await runChat(conversation.id, () => {}, { runId: entry.run.id, workspace: temp.path, endpoint: "test", model: "test-model" });
  assert.equal(result.status, "completed");
  assert.equal(readFileSync(join(temp.path, "page.txt"), "utf8"), "repaired sample data\nkeep this line");
  assert.equal(getAgentState(conversation.id).verification?.passed, true);
});

test("Continue executes unchanged checks before first model request and supplies their current failure for repair", async () => {
  const { temp, conversation, entry } = recordedFixture();
  const content = "broken sample data";
  writeFileSync(join(temp.path, "page.txt"), content);
  addMessage(conversation.id, "user", "Repair sample data.", { runId: entry.run.id });
  const contract = { objective: "Repair page", scope: ["page.txt"], constraints: [], acceptance: ["Repaired content"],
    checks: [{ kind: "file_contains", target: "page.txt", expected: "repaired sample data", description: "Original acceptance" }], decisions: [], risks: [], proposedBy: "agent", runId: entry.run.id };
  saveContract(conversation.id, contract);
  finishRun(entry.run.id, "budget_exhausted", "Earlier attempt did not repair it"); entry.dispose();
  const before = listMessages(conversation.id);
  const next = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(next.run.id, "stopped"); next.dispose(); });
  addMessage(conversation.id, "user", "Continue", { runId: next.run.id });
  const provider = await fakeProvider((body, response, count) => {
    if (count === 1) {
      // The packet is in the run's context block, the user-role envelope just before "Continue"; the head does not change.
      const resumed = body.messages.findIndex(message => message.role === "user" && message.content === "Continue");
      assert.match(body.messages[resumed - 1].content, /^\[Run context from the app, not a user request\][\s\S]*Continue recovery packet/);
      assert.ok(body.messages.filter(message => message.role === "system").every(message => !/Continue recovery packet/.test(message.content)));
      const latest = body.messages.findLast(message => message.role === "tool");
      assert.equal(latest.role, "tool");
      assert.match(latest.content, /Original acceptance/);
      assert.match(latest.content, /"passed":false/);
      return reply(response, { calls: [{ name: "edit_file", args: { path: "page.txt", old_text: "broken", new_text: "repaired", expected_hash: digest(content) } }] });
    }
    reply(response, { content: "Repaired the sample data." });
  });
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const result = await runChat(conversation.id, () => {}, { resume: true, runId: next.run.id, workspace: temp.path, endpoint: "test", model: "test-model" });
  assert.equal(result.status, "completed");
  assert.equal(getAgentState(conversation.id).verification?.passed, true);
  assert.deepEqual(getAgentState(conversation.id).contract, contract);
  for (const original of before) assert.deepEqual(listMessages(conversation.id).find(row => row.id === original.id), original);
});

test("a no-contract invalid HTML write cannot be marked completed by a confident final answer", async () => {
  const { temp, conversation, entry } = recordedFixture();
  addMessage(conversation.id, "user", "Create a page with valid inline JSON.", { runId: entry.run.id });
  const provider = await fakeProvider((_body, response, count) => count === 1
    ? reply(response, { calls: [{ name: "write_file", args: { path: "broken.html", content: '<script type="application/json">{invalid}</script>' } }] })
    : reply(response, { content: "Everything is complete and working." }));
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const events = [], outcome = await runChat(conversation.id, event => events.push(event), { runId: entry.run.id, workspace: temp.path, endpoint: "test", model: "test-model", maxRounds: 10 });
  assert.equal(outcome.status, "needs_review");
  assert.equal(getAgentState(conversation.id).contract, null);
  assert.equal(getAgentState(conversation.id).verification?.passed, false);
  assert.match(JSON.stringify(getAgentState(conversation.id).verification), /invalid inline JSON/);
  assert.equal(events.filter(event => event.type === "replace_reply").length, 0);
  assert.ok(events.some(event => event.type === "correction" && event.reason.startsWith("Verification incomplete:")));
  assert.ok(listMessages(conversation.id).some(row => row.role === "assistant" && row.content === "Everything is complete and working." && row.state === "done"));
  assert.equal(listMessages(conversation.id).filter(row => row.name === "verify_task" && row.state === "error").length, 1, "Unchanged invalid HTML is checked once before the bounded explanation opportunity.");
  assert.match(outcome.reason, /Verification incomplete:.*invalid inline JSON/);
});

test("a no-contract artifact can be repaired against independent failures and complete with fresh evidence", async () => {
  const { temp, conversation, entry } = recordedFixture();
  addMessage(conversation.id, "user", "Create result.json containing a valid JSON object.", { runId: entry.run.id });
  let repaired = false;
  const provider = await fakeProvider((body, response, count) => {
    if (count === 1) return reply(response, { calls: [{ name: "write_file", args: { path: "result.json", content: '{"ok":' } }] });
    if (!repaired && body.messages.some(message => message.role === "tool" && message.name === "verify_task" && message.content.includes('"passed":false'))) {
      repaired = true;
      return reply(response, { calls: [{ name: "edit_file", args: { path: "result.json", old_text: '{"ok":', new_text: '{"ok":true}', expected_hash: digest('{"ok":') } }] });
    }
    reply(response, { content: "The requested JSON is ready." });
  });
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const outcome = await runChat(conversation.id, () => {}, { runId: entry.run.id, workspace: temp.path, endpoint: "test", model: "test-model" });
  assert.equal(outcome.status, "completed"); assert.equal(repaired, true);
  assert.equal(getAgentState(conversation.id).contract, null);
  const verification = getAgentState(conversation.id).verification;
  assert.equal(verification?.passed, true);
  assert.equal(verification.artifacts.find(file => file.path === "result.json").sha256, digest('{"ok":true}'));
});

test("an unrelated later text-only task does not inherit a previous no-contract broken artifact", async () => {
  const { temp, conversation, entry } = recordedFixture();
  writeFileSync(join(temp.path, "old.json"), "broken");
  addMessage(conversation.id, "user", "Old file task", { runId: entry.run.id });
  addMessage(conversation.id, "tool", JSON.stringify({ path: "old.json" }), { runId: entry.run.id, name: "write_file", state: "done" });
  finishRun(entry.run.id, "needs_review", "Old unfinished task"); entry.dispose();
  const next = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(next.run.id, "stopped"); next.dispose(); });
  addMessage(conversation.id, "user", "Explain what JSON is in one sentence. Do not edit files.", { runId: next.run.id });
  const provider = await fakeProvider((_body, response) => reply(response, { content: "JSON is a text format for structured data." }));
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const outcome = await runChat(conversation.id, () => {}, { runId: next.run.id, workspace: temp.path, endpoint: "test", model: "test-model" });
  assert.equal(outcome.status, "completed");
  assert.equal(provider.requests.length, 1);
  assert.equal(listMessages(conversation.id).filter(row => row.run_id === next.run.id && row.name === "verify_task").length, 0);
});

test("explicit Continue checks and repairs an earlier no-contract artifact from the same task", async () => {
  const { temp, conversation, entry } = recordedFixture();
  writeFileSync(join(temp.path, "result.json"), '{"ok":');
  addMessage(conversation.id, "user", "Create a valid result.json", { runId: entry.run.id });
  addMessage(conversation.id, "tool", JSON.stringify({ path: "result.json" }), { runId: entry.run.id, name: "write_file", state: "done" });
  finishRun(entry.run.id, "needs_review", "Invalid JSON remains"); entry.dispose();
  const next = beginRun(conversation.id, temp.path, "test", "test-model", undefined, { resume: true });
  cleanups.push(() => { finishRun(next.run.id, "stopped"); next.dispose(); });
  addMessage(conversation.id, "user", "Continue", { runId: next.run.id });
  const provider = await fakeProvider((body, response, count) => {
    if (count === 1) {
      const result = body.messages.findLast(message => message.role === "tool");
      assert.match(result.content, /Independent artifact check: result.json/);
      assert.match(result.content, /"passed":false/);
      return reply(response, { calls: [{ name: "edit_file", args: { path: "result.json", old_text: '{"ok":', new_text: '{"ok":true}', expected_hash: digest('{"ok":') } }] });
    }
    reply(response, { content: "The JSON is valid now." });
  });
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const outcome = await runChat(conversation.id, () => {}, { resume: true, runId: next.run.id, workspace: temp.path, endpoint: "test", model: "test-model" });
  assert.equal(outcome.status, "completed");
  assert.equal(getAgentState(conversation.id).verification?.passed, true);
  assert.equal(getAgentState(conversation.id).contract, null);
});
