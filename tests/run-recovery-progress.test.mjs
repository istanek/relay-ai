import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { RunProgress, PROGRESS_CORRECTION } from "../lib/agent/runProgress.ts";
import { RunRecoveryEpisode } from "../lib/agent/runRecoveryEpisode.ts";
import { canRecoverOutput, canRecoverStream } from "../lib/agent/runLoopTurn.ts";
import { InterruptedModelStreamError } from "../lib/models/interruptedStream.ts";
import { recoveryPacket, recoveryInstruction } from "../lib/agent/runRecovery.ts";
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, listMessages, saveContract, saveReceipt } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { runChat } from "../lib/agent/llm.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { readContract } from "../lib/harness/contract.ts";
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

test("replayed same-command hash inspection cannot renew progress through new termination PIDs", () => {
  // Same command and output recorded twice in live worker mw0k0q5z90dwr7;
  // only execution time and Windows Job primaryPid changed.
  const command = "Get-FileHash -Algorithm SHA256 relay-test/index.html | Format-List; (Get-Item relay-test/index.html).Length";
  const stdout = "C285C6373BA7144584D2359C2E6FC6652758869078D4F9D0B51E2EDA5B38E4D3\n61339\n";
  const sample = primaryPid => ({ command, exitCode: 0, timedOut: false, cancelled: false, stdout, stderr: "", outputTruncated: false,
    terminationError: "", terminationProof: { kind: "windows-job", empty: true, primaryPid, started: true }, ms: primaryPid });
  const tracker = new RunProgress(), first = sample(54072);
  const preserved = structuredClone(first);
  assert.equal(tracker.observe("run_command", { command }, first, "done").fresh, true);
  const revision = tracker.revision(); let measured, warnings = 0;
  for (let n = 0; n < 7; n++) {
    const next = sample(65228 + n), before = structuredClone(next);
    measured = tracker.observe("run_command", { command }, next, "done");
    assert.equal(measured.fresh, false); warnings += Number(measured.warning);
    tracker.correctionDelivered(); // One completed provider response per observed command.
    assert.deepEqual(next, before, "Full containment proof and exact output remain intact for safety/accounting");
  }
  assert.equal(warnings, 1); assert.equal(measured.stalled, 7); assert.equal(measured.stop, true); assert.equal(tracker.revision(), revision);
  assert.deepEqual(first, preserved);
});

test("command progress retains distinct commands, outcomes, source hashes, errors and running-to-settled transitions", () => {
  const tracker = new RunProgress(), command = "check-current-output", args = { command };
  const result = { command, background: true, running: true, pid: 100, exitCode: null, stdout: "", stderr: "", timedOut: false, cancelled: false };
  assert.equal(tracker.observe("run_command", args, result, "done").fresh, true);
  assert.equal(tracker.observe("run_command", args, { ...result, pid: 200, ms: 500 }, "done").fresh, false);
  const settled = { ...result, running: false, exitCode: 0, terminationProof: { kind: "posix-process-group", empty: true, primaryPid: 200, started: true } };
  assert.equal(tracker.observe("run_command", args, settled, "done").fresh, true);
  assert.equal(tracker.observe("run_command", args, { ...settled, pid: 300, terminationProof: { ...settled.terminationProof, primaryPid: 300 } }, "done").fresh, false);
  assert.equal(tracker.observe("run_command", args, { ...settled, stdout: "Changed source hash: abc123" }, "done").fresh, true);
  assert.equal(tracker.observe("run_command", args, { ...settled, stdout: "Changed source hash: def456" }, "done").fresh, true);
  assert.equal(tracker.observe("run_command", args, { ...settled, exitCode: 1, stderr: "New concrete assertion failure" }, "error").fresh, true);
  assert.equal(tracker.observe("run_command", args, { ...settled, exitCode: 1, terminationError: "Process group still active", terminationProof: undefined }, "error").fresh, true);
  assert.equal(tracker.observe("run_command", { command: "different-check" }, { ...settled, command: "different-check" }, "done").fresh, true);
  const checked = { passed: false, results: [{ check: { kind: "command", target: command }, passed: false, evidence: settled }] };
  assert.equal(tracker.observe("verify_task", {}, checked, "error").fresh, true);
  assert.equal(tracker.observe("verify_task", {}, { ...checked, results: [{ ...checked.results[0], evidence: { ...settled, terminationProof: { ...settled.terminationProof, primaryPid: 400 } } }] }, "error").fresh, false);
  assert.equal(tracker.observe("verify_task", {}, { ...checked, passed: true, results: [{ ...checked.results[0], passed: true }] }, "done").fresh, true);
});

test('repeated increment clicks are progress; fresh refs, session and request IDs for the same result are not',()=>{
  const progress=new RunProgress();
  for(let count=1;count<=6;count++) {
    assert.equal(progress.observe('browser',{action:'click',ref:'e2'},{changed:`Cart quantity: ${count}`,element:{ref:'e2',role:'button',name:'Increase quantity'},ms:count},'done').fresh,true);
  }
  const revision=progress.revision();let result;
  for(let n=0;n<8;n++) { result=progress.observe('browser',{action:'click',ref:`e${n+10}`},{changed:'Cart quantity: 6',element:{ref:`e${n+10}`,role:'button',name:'Increase quantity'},requestId:`request-${n}`,browserSession:{id:`session-${n}`},ms:Math.random()},'done'); progress.correctionDelivered(); }
  assert.equal(result.stop,true);assert.equal(progress.revision(),revision);
});

test('recovery allowances reset on actual evidence or explicit user input, never transport metadata',()=>{
  const progress=new RunProgress(),episode=new RunRecoveryEpisode();
  const error=new InterruptedModelStreamError({content:'',reasoning:'',toolCalls:[],promptTokens:0,completionTokens:0,generatedChars:0,finishReason:'',servedModel:''});
  const gate=round=>({aborted:false,final:false,round,maxRounds:Infinity,summaryTimeReached:()=>false,roundsRemaining:()=>Infinity,...episode.at(progress.revision())});
  assert.equal(canRecoverStream(error,gate(0)),true);
  episode.used('stream',progress.revision(),0);assert.equal(canRecoverStream(error,gate(1)),false);
  progress.observe('browser',{action:'click'},{ms:100,requestId:'next',browserSession:{id:'new'}},'done');
  assert.equal(canRecoverStream(error,gate(2)),false);
  progress.observe('read_file',{},file(),'done');assert.equal(canRecoverStream(error,gate(3)),true);
  episode.used('output',progress.revision(),3);assert.equal(canRecoverOutput(gate(4)),false,'Adjacent cutoffs must not loop');assert.equal(canRecoverOutput(gate(5)),true);
  episode.used('output',progress.revision(),5);assert.equal(canRecoverOutput(gate(7)),false);
  progress.observe('edit_file',{path:'page.txt'},{path:'page.txt',sha256:'real-change'},'done');assert.equal(canRecoverOutput(gate(8)),true);
  episode.used('stream',progress.revision(),8);progress.resetForUserMessage();assert.equal(canRecoverStream(error,gate(9)),true);
});

test('source recovery is renewed after a real change, not after another compaction',()=>{
  const progress=new RunProgress(),source=file('alpha\nbeta',1,digest('alpha\nbeta'));progress.observe('read_file',{},source,'done');
  const restored={...source,contextRecovery:{reason:'omitted',sourceMessageId:'source'}};
  assert.equal(progress.observe('read_file',{},restored,'done').restored,true);
  assert.equal(progress.observe('read_file',{},restored,'done').restored,undefined);
  progress.observe('edit_file',{path:'other.txt'},{path:'other.txt',sha256:'changed'},'done');
  assert.equal(progress.observe('read_file',{},restored,'done').restored,true);
});

test("measured repeated reads ignore changing max_lines and equivalent paths, then stop after one bounded correction", () => {
  const tracker = new RunProgress();
  assert.equal(tracker.observe("read_file", { path: "page.txt" }, file(), "done").fresh, true);
  let warnings = 0, last;
  for (let n = 0; n < 7; n++) {
    last = tracker.observe("read_file", { path: n % 2 ? "./page.txt" : "page.txt", max_lines: 100 + n }, file(), "done");
    warnings += Number(last.warning);
    tracker.correctionDelivered();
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
  const tracker=new RunProgress();
  tracker.observe('browser',{action:'open'},{url:'relay-test/index.html',browserSession:{id:'session'},page:'viewport 1281x802 · scroll 0/2789'},'done');
  for(const [y,label] of [[800,'All'],[1600,'ADD TO CART'],[1987,'Back to top']]){
    const measured=tracker.observe('browser',{action:'scroll',amount:800},{summary:`Scrolled · scroll ${y}/2789 · 1 element came into view`,
      ms:y,newElements:[`[e${y}] button: ${label}`],changed:''},'done');
    assert.equal(measured.fresh,true);assert.equal(measured.stop,false);
  }
  let measured,warnings=0;
  for(let n=0;n<7;n++){
    measured=tracker.observe('browser',{action:'scroll',amount:n%2?800:900,ref:`e${n}`},{summary:`Scrolled to e${n} · scroll 1987/2789 · 1 element came into view`,
      ms:n+1,elapsedMs:n*3,newElements:[`[e${500+n}] button: Back to top`],changed:''},'done');
    warnings+=Number(measured.warning);assert.equal(measured.fresh,false,'Timing, wording, ref IDs and requested amount cannot invent movement');
    tracker.correctionDelivered();
  }
  assert.equal(warnings,1);assert.equal(measured.stop,true);assert.equal(measured.stalled,7);
});

test('structured scroll observations measure horizontal positions, not metadata churn', () => {
  const tracker=new RunProgress();
  const result=(x,y)=>({scroll:{x,y,width:4000,height:1000},summary:'Scrolled',newElements:[],changed:''});
  assert.equal(tracker.observe('browser',{action:'scroll'},result(800,0),'done').fresh,true);
  assert.equal(tracker.observe('browser',{action:'scroll'},result(1600,0),'done').fresh,true);
  let last;
  for(let n=0;n<7;n++) { last=tracker.observe('browser',{action:'scroll',amount:n},{...result(1600,0),ms:n,requestId:`new-${n}`},'done'); tracker.correctionDelivered(); }
  assert.equal(last.stop,true);
  const noEvidence=new RunProgress();
  for(let n=0;n<7;n++) { last=noEvidence.observe('browser',{action:'scroll'},{summary:`Unstructured success ${n}`,scroll:{x:'bad',y:n},ms:n},'done'); noEvidence.correctionDelivered(); }
  assert.equal(last.stop,true,'Malformed or missing observed positions are not proof of movement');
});

test("different search queries returning the same matched lines cannot pretend progress", () => {
  const tracker = new RunProgress(), result = { scanned: 1, matches: [{ path: "page.txt", line: 7, text: "broken sample data" }], truncated: false };
  assert.equal(tracker.observe("search_files", { query: "broken" }, result, "done").fresh, true);
  let last;
  for (let n = 0; n < 8; n++) { last = tracker.observe("search_files", { query: `different spelling ${n}` }, result, "done"); tracker.correctionDelivered(); }
  assert.equal(last.stop, true);
});

test("new archive handles for identical result pages do not evade measured repetition", () => {
  const tracker = new RunProgress();
  tracker.observe("obs_recall", { handle: "first", page: 1 }, { handle: "first", tool: "read_file", page: 1, text: "Same current file bytes" }, "done");
  let last;
  for (let n = 0; n < 7; n++) { last = tracker.observe("obs_recall", { handle: `new-${n}`, page: 1 }, { handle: `new-${n}`, tool: "read_file", page: 1, text: "Same current file bytes" }, "done"); tracker.correctionDelivered(); }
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
  tracker.correctionDelivered();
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
    assert.equal(read.fresh,false); assert.equal(read.restored,true);
  }
  assert.equal(limited.observe('read_file',{},source,'done').stalled,1,'recovery does not clear the unchanged-evidence counter');
});

test('restoring the same evicted text in small pages has the same progress effect as one larger read', () => {
  const lines = Array.from({ length: 8 }, (_, n) => `Section ${n}: ${'source evidence '.repeat(120)}`);
  const content = lines.join('\n'), source = file(content, 1, digest(content));
  const whole = new RunProgress(), paged = new RunProgress();
  for (const tracker of [whole, paged]) {
    tracker.observe('read_file', {}, source, 'done');
    for (let n = 0; n < 4; n++) tracker.observe('read_file', {}, source, 'done');
    tracker.correctionDelivered();
  }
  const recovery = { reason: 'omitted', sourceMessageId: 'original-source' };
  const bulk = whole.observe('read_file', {}, { ...source, contextRecovery: recovery }, 'done');
  const revision = paged.revision();
  for (let n = 0; n < lines.length; n++) {
    const page = { ...source, content: lines[n], startLine: n + 1, contextRecovery: recovery };
    const before = structuredClone(page);
    assert.deepEqual(paged.observe('read_file', {}, page, 'done'), bulk,
      'A different non-overlapping page of the same evicted source is neutral restoration, regardless of page count');
    assert.deepEqual(page, before, 'Recorded source evidence is never rewritten');
  }
  assert.equal(bulk.restored, true); assert.equal(bulk.fresh, false); assert.equal(bulk.stalled, 4);
  assert.equal(paged.revision(), revision, 'Restoring context does not renew the recovery episode');
  for (let n = 0; n < 3; n++) {
    whole.observe('read_file', {}, { ...source, contextRecovery: recovery }, 'done');
    paged.observe('read_file', {}, { ...source, content: lines[0], startLine: 1, contextRecovery: recovery }, 'done');
  }
  assert.equal(whole.shouldStop(), true); assert.equal(paged.shouldStop(), true, 'Repeated restored bytes still stop');
});

test('text restoration retains its byte ceiling and cannot consume or renew the separate image allowance', () => {
  const tracker = new RunProgress(), lines = Array.from({ length: 10 }, () => 'x'.repeat(4096));
  const source = file(lines.join('\n'), 1, digest(lines.join('\n')));
  const images = Array.from({ length: 5 }, (_, n) => ({ path: `image-${n}.png`, sha256: digest(`image ${n}`) }));
  for (const image of images) tracker.observe('view_image', {}, image, 'done');
  tracker.observe('read_file', {}, source, 'done');
  const revision = tracker.revision(), recovery = { reason: 'packed', sourceMessageId: 'evicted' };
  for (let n = 0; n < 8; n++) {
    const result = tracker.observe('read_file', {}, { ...source, content: lines[n], startLine: n + 1, contextRecovery: recovery }, 'done');
    assert.equal(result.restored, true); assert.equal(result.fresh, false);
  }
  assert.equal(tracker.observe('read_file', {}, { ...source, content: lines[8], startLine: 9, contextRecovery: recovery }, 'done').restored,
    undefined, 'More than 32 KiB of text cannot be restored in the same progress episode');
  for (let n = 0; n < images.length; n++) {
    const result = tracker.observe('view_image', {}, { ...images[n], contextRecovery: recovery }, 'done');
    assert.equal(result.restored, n < 4 ? true : undefined); assert.equal(result.fresh, false);
  }
  assert.equal(tracker.revision(), revision);
  assert.equal(tracker.observe('obs_recall', {}, { attachment_id: 'renamed-image', sha256: images[0].sha256, contextRecovery: recovery }, 'done').restored,
    undefined, 'An alias or tool change cannot restore the same image again');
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

test("pixel and text restoration retain bounded allowances that only actual progress renews", () => {
  const tracker = new RunProgress(), source = file('original text', 1, digest('original text'));
  const images = Array.from({ length: 5 }, (_, index) => ({ path: `product-${index}.png`, sha256: digest(`actual pixels ${index}`) }));
  tracker.observe('read_file', {}, source, 'done');
  for (const image of images) tracker.observe('view_image', {}, image, 'done');
  const recovery = { reason: 'packed', sourceMessageId: 'original-evidence' };
  assert.equal(tracker.observe('read_file', {}, { ...source, contextRecovery: recovery }, 'done').restored, true);
  const revision = tracker.revision();
  for (const [index, image] of images.entries()) {
    const result = { attachment_id: `attachment-${index}`, sha256: digest(`reencoded ${index}`), sourceSha256: image.sha256, contextRecovery: recovery };
    const measured = tracker.observe('obs_recall', {}, result, 'done');
    assert.equal(measured.fresh, false); assert.equal(measured.restored, index < 4 ? true : undefined);
  }
  assert.equal(tracker.revision(), revision);
  assert.equal(tracker.observe('edit_file', {}, { path: 'index.html', sha256: digest('repaired page') }, 'done').fresh, true);
  assert.equal(tracker.observe('view_image', {}, { ...images[0], contextRecovery: recovery }, 'done').restored, true, 'A concrete edit starts the next progress episode');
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
  for (const page of [...archive("shifted-again", 2, 40), ...archive("shifted-third", 3, 40)]) { last = tracker.observe("obs_recall", {}, page, "done"); tracker.correctionDelivered(); }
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

test("Continue packet indexes original request, unchanged checks and previous failure without rewriting or reading another chat", async () => {
  const { temp, conversation, entry } = recordedFixture();
  const original = addMessage(conversation.id, "user", "Keep the original chart and repair its sample data. Do not use a script to generate the result.", { runId: entry.run.id });
  const contract = { objective: "Repair original chart", scope: ["chart.html"], constraints: ["Do not weaken tests"], acceptance: ["JSON parses"],
    checks: [{ kind: "command", target: "node verify-chart.mjs", description: "Original JSON check" }], decisions: [], risks: [], proposedBy: "agent", runId: entry.run.id };
  saveContract(conversation.id, contract);
  const failed = addMessage(conversation.id, "tool", JSON.stringify({ exitCode: 1, stderr: "Unexpected token in demo-samples" }), { runId: entry.run.id, name: "run_command", state: "error", detail: "exit 1" });
  saveReceipt(entry.run.id, { userRequest: original.content, verification: { passed: false, results: [{ passed: false, check: contract.checks[0], detail: "JSON is invalid" }] } });
  finishRun(entry.run.id, "budget_exhausted", "Stopped reading without repair"); entry.dispose();
  const foreign = createConversation("Private other task"); addMessage(foreign.id, "user", "FOREIGN_CONTENT_MUST_NOT_APPEAR");
  const next = beginRun(conversation.id, temp.path, "test", "test-model", undefined, { resume: true });
  cleanups.push(() => { finishRun(next.run.id, "stopped"); next.dispose(); });
  addMessage(conversation.id, "user", "Continue", { runId: next.run.id });
  const before = JSON.stringify(listMessages(conversation.id)), packet = recoveryPacket(conversation.id, next.run.id);
  assert.equal(packet.source.originalRequestMessageId, original.id);
  assert.deepEqual(packet.originalRequest, { text: original.content, complete: true, hasAttachments: false });
  assert.match(recoveryInstruction(conversation.id, next.run.id), /Do not use a script to generate the result/);
  assert.equal(packet.previous.recordedStatus, "budget_exhausted");
  assert.equal(packet.recentFailureMessages[0].messageId, failed.id);
  const context = { conversationId: conversation.id, workspace: temp.path, runId: next.run.id };
  const request = await executeTool('history_recall', { query: packet.recall.originalRequest }, context);
  assert.ok(request.result.text.endsWith(original.content));
  const criteria = await executeTool('history_recall', { query: packet.recall.contract }, context);
  // Stored contracts of the old shape are read in the current shape (requirements and check ids), never rewritten.
  assert.deepEqual(readContract(JSON.parse(criteria.result.text.split('\n')[1]).contract), readContract(contract));
  const failure = await executeTool('history_recall', { query: failed.id }, context);
  assert.match(failure.result.text, /Unexpected token/);
  assert.doesNotMatch(JSON.stringify(packet), /FOREIGN_CONTENT/);
  assert.match(recoveryInstruction(conversation.id, next.run.id), /bounded repair using current bytes/);
  assert.equal(JSON.stringify(listMessages(conversation.id)), before);
  assert.deepEqual(getAgentState(conversation.id).contract, readContract(contract));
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
  assert.ok(provider.requests.some(request => JSON.stringify(request.messages).includes(PROGRESS_CORRECTION)));
  assert.equal(readFileSync(join(temp.path, "page.txt"), "utf8"), "broken sample data\nkeep this line");
});

test('real local streams recover later independent disconnects after intervening file evidence, with no replay',async()=>{
  const {temp,conversation,entry}=recordedFixture();
  writeFileSync(join(temp.path,'first.txt'),'first source');writeFileSync(join(temp.path,'second.txt'),'second source');
  addMessage(conversation.id,'user','Read both sources and summarize them.',{runId:entry.run.id});
  const provider=await fakeProvider((_body,response,count)=>{
    if(count===1||count===3)return reply(response,{content:'Interrupted candidate',finish:''});
    if(count===2||count===4)return reply(response,{calls:[{name:'read_file',args:{path:count===2?'first.txt':'second.txt'}}]});
    reply(response,{content:'The sources contain first source and second source.'});
  });cleanups.push(()=>provider.close());process.env.LLM_TEST_URL=provider.url;
  const result=await runChat(conversation.id,()=>{},{runId:entry.run.id,workspace:temp.path,endpoint:'test',model:'test-model'});
  assert.equal(result.status,'completed');assert.equal(provider.requests.length,5);
  const rows=listMessages(conversation.id).filter(row=>row.role==='tool');
  assert.equal(rows.filter(row=>row.name==='recover_stream').length,2);
  assert.deepEqual(rows.filter(row=>row.name==='read_file').map(row=>JSON.parse(row.content).path),['first.txt','second.txt']);
});

test('repeated local stream interruption without evidence still stops even with unlimited task settings',async()=>{
  const {temp,conversation,entry}=recordedFixture();addMessage(conversation.id,'user','Read the source.',{runId:entry.run.id});
  const provider=await fakeProvider((_body,response)=>reply(response,{content:'Still interrupted',finish:''}));
  cleanups.push(()=>provider.close());process.env.LLM_TEST_URL=provider.url;process.env.LLM_MAX_ROUNDS='0';
  await assert.rejects(runChat(conversation.id,()=>{},{runId:entry.run.id,workspace:temp.path,endpoint:'test',model:'test-model'}),InterruptedModelStreamError);
  // Owner decision 2026-11-11 (audit B4): after the one recovery the run asks once more, for a closing turn without tools. Interrupted there too, it stops: still bounded, at three requests.
  assert.equal(provider.requests.length,3);assert.equal(listMessages(conversation.id).filter(row=>row.name==='recover_stream').length,1);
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
    if (JSON.stringify(body.messages).includes(PROGRESS_CORRECTION)) {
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
  const next = beginRun(conversation.id, temp.path, "test", "test-model", undefined, { resume: true });
  cleanups.push(() => { finishRun(next.run.id, "stopped"); next.dispose(); });
  addMessage(conversation.id, "user", "Continue", { runId: next.run.id });
  const provider = await fakeProvider((body, response, count) => {
    if (count === 1) {
      // The packet is in the run's context block, the user-role envelope just before "Continue"; the head does not change.
      const resumed = body.messages.findIndex(message => message.role === "user" && message.content === "Continue");
      assert.match(body.messages[resumed - 1].content, /^\[Run context from the app, not a user request\][\s\S]*Continue recovery packet/);
      const currentPacket = JSON.parse(body.messages[resumed - 1].content.split('Continue recovery packet (runtime-selected records, not new authorization):\n')[1].split('\n')[0]);
      assert.equal(currentPacket.currentVerification.recordedPassed, false);
      assert.equal(currentPacket.currentVerification.failedChecks[0].description, 'Original acceptance');
      assert.equal(currentPacket.currentVerification.beforeLaterMutation, false);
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
  assert.deepEqual(getAgentState(conversation.id).contract, readContract(contract));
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
  // 3.7.0 requires the visible answer to agree with the failed check. Retain the
  // failed draft for inspection, but withdraw the terminal success claim.
  const withdrawals = events.filter(event => event.type === "replace_reply");
  assert.equal(withdrawals.length, 1);
  assert.match(withdrawals[0].reason, /invalid inline JSON/);
  assert.ok(events.some(event => event.type === "correction" && event.reason.startsWith("Failed checks:")));
  const last = listMessages(conversation.id).filter(row => row.role === "assistant" && row.content).at(-1);
  assert.equal(last.id, withdrawals[0].rejectedMessageId);
  assert.equal(last.content, "Everything is complete and working.");
  assert.equal(last.state, "rejected");
  assert.equal(listMessages(conversation.id).filter(row => row.name === "verify_task" && row.state === "error").length, 1, "Unchanged invalid HTML is checked once before the bounded explanation opportunity.");
  assert.match(outcome.reason, /^Failed checks: .*invalid inline JSON/);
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
