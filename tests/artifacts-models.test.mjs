import { ggufModel } from "./ggufFixture.mjs";
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, createConversation, addMessage, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { generateImage } from "../lib/tools/imageGeneration.ts";
import { imageType } from "../lib/tools/artifacts.ts";
import { publicAddress, downloadPublicImage } from "../lib/tools/publicDownload.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { reviewEvidence, evidenceExcerpt } from "../lib/review/reviewEvidence.ts";
import { reviewAnswer } from "../lib/review/typesafe.ts";
import { connectionSettings, connectionConfigValues } from "../lib/models/connections.ts";
import { GET as imageGet, POST as openHtml } from "../app/api/artifacts/route.ts";
import { GET as workspaceGet } from "../app/api/workspace/route.ts";
import { hubManifest, selectModelFiles, startModelDownload, listDownloads, cancelDownload, modelHome, searchHubModels } from "../lib/models/modelLibrary.ts";
import { listLocalModels, importLocalModel } from "../lib/models/localModels.ts";
import { jevAnswers, fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";

const initialEnv = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkModelDownloads; delete globalThis.sparkNativeRuntime; delete globalThis.__sparkChatOpenFile;
  for (const key of Object.keys(process.env)) if (!(key in initialEnv)) delete process.env[key]; Object.assign(process.env, initialEnv);
});
function setup() { const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1"); Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), NODE_ENV: "test", LLAMA_MODEL_DIRS: join(temp.path, "external") }); return temp.path; }
async function mock(handler) { const server = await fakeProvider(handler, { metadata: true }); cleanups.push(() => server.close()); return server; }
const jsonRequest = body => new Request("http://localhost/api/artifacts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
async function settled(id) { for (let i=0; i<300; i++) { const job = listDownloads().find(j => j.id === id); if (job.status !== "downloading") return job; await new Promise(r=>setTimeout(r,10)); } throw new Error("Download did not settle"); }

test("image generation uses the selected Images API and persists binary artifacts with receipts", async () => {
  const root = setup(); const server = await mock((body, response, _n, request) => {
    assert.equal(request.url, "/v1/images/generations"); assert.equal(request.headers.authorization, "Bearer image-test-key");
    assert.deepEqual(body, { model: "openai/openai/gpt-image-2", prompt: "A sunset", n: 1, size: "1024x1024" });
    response.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }));
  });
  Object.assign(process.env, { IMAGE_GENERATOR_ENDPOINT: "test", IMAGE_GENERATOR_MODEL: "openai/openai/gpt-image-2", LLM_TEST_URL: server.url, LLM_TEST_KEY: "image-test-key" });
  assert.ok(availableTools().some(t => t.function.name === "generate_image"));
  const conv = createConversation("Image"), entry = beginRun(conv.id, root, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id,"completed"); entry.dispose(); });
  const events = [];
  const output = await executeTool("generate_image", { prompt: "A sunset" }, { conversationId: conv.id, workspace: root, runId: entry.run.id, emit: event => events.push(event) });
  assert.ok(readFileSync(join(root,output.result.path)).equals(png)); assert.ok(!JSON.stringify(output).includes(png.toString("base64")));
  const preview = events.find(event => event.type === "code_preview")?.preview;
  assert.equal(preview?.path, output.result.path); assert.equal(preview?.phase, "saved");
  assert.equal(preview?.runId, entry.run.id); assert.equal(preview?.sha256, output.result.sha256);
  assert.equal(preview?.content, "", "Binary pixels never enter a text code preview");
  addMessage(conv.id,"tool",JSON.stringify(output.result),{runId:entry.run.id,name:"generate_image"});
  assert.equal(buildReceipt(entry.run.id).changes[0].operation,"generate_image");
  const response = await imageGet(new Request(`http://localhost/api/artifacts?file=${encodeURIComponent(output.result.path)}&runId=${entry.run.id}`));
  assert.equal(response.headers.get("content-type"),"image/png"); assert.ok(Buffer.from(await response.arrayBuffer()).equals(png));
});
test("image integration rejects invalid responses and private download URLs without retry or credentials", async () => {
  const root=setup(); assert.ok(!availableTools().some(t=>t.function.name==="generate_image"));
  await assert.rejects(generateImage("test",root),/disabled/);
  const server=await mock((_body,response)=>response.end(JSON.stringify({data:[{b64_json:Buffer.from('<svg onload="alert(1)">').toString('base64')}]})));
  Object.assign(process.env,{IMAGE_GENERATOR_ENDPOINT:"test",LLM_TEST_URL:server.url});
  await assert.rejects(generateImage("test",root),/Expected a PNG/); assert.equal(server.requests.length,1);
  for (const ip of ["127.0.0.1","192.168.1.2","10.0.0.1","::1","::ffff:127.0.0.1","169.254.169.254"]) assert.equal(publicAddress(ip),false);
  assert.equal(publicAddress("8.8.8.8"),true);
  await assert.rejects(downloadPublicImage("https://127.0.0.1/secret",new AbortController().signal),/public server/);
  assert.throws(()=>imageType(Buffer.from("<html>")),/Expected/);
  const cfg=connectionSettings(); cfg.imageEndpoint="test";cfg.imagePath="//evil.test/images"; assert.throws(()=>connectionConfigValues(cfg),/relative API/);
});
test("artifact opening is an explicit same-origin HTML action pinned to the run's workspace", async () => {
  const root=setup(), other=join(root,"other");mkdirSync(other);writeFileSync(join(root,"index.html"),"<h1>Hi</h1>");writeFileSync(join(root,"run.exe"),"no");
  const conv=createConversation("HTML"), entry=beginRun(conv.id,root,"test","test-model"); cleanups.push(()=>{finishRun(entry.run.id,"completed");entry.dispose();});
  process.env.AGENT_WORKSPACE=other; let opened="";globalThis.__sparkChatOpenFile=async path=>{opened=path;return "";};
  assert.equal((await openHtml(jsonRequest({file:"index.html",root,runId:entry.run.id}))).status,200);assert.equal(opened,join(root,"index.html"));opened="";
  for(const file of ["../index.html","run.exe"]) assert.equal((await openHtml(jsonRequest({file,root,runId:entry.run.id}))).status,400);
  assert.equal((await openHtml(jsonRequest({file:"index.html",root}))).status,400);
  const foreign=new Request(jsonRequest({file:"index.html",runId:entry.run.id}),{headers:{origin:"https://evil.example","content-type":"application/json"}});
  assert.equal((await openHtml(foreign)).status,403);assert.equal(opened,"");
  writeFileSync(join(root,"notes.md"),"# Notes\n"+"A line\n".repeat(1300));
  const file=await(await workspaceGet(new Request(`http://localhost/api/workspace?file=notes.md&preview=1&runId=${entry.run.id}`))).json();assert.ok(file.content.endsWith("A line\n"));assert.equal(file.truncated,false);
});
test("Hugging Face pins revisions, downloads complete GGUF shards, checks hashes and lists nested models", async () => {
  setup();const revision="a".repeat(40), weights=new Map([["model-00001-of-00002.gguf",ggufModel([], { value: 1 })],["model-00002-of-00002.gguf",ggufModel([], { value: 2 })]]);
  const server=await mock((_body,response,_n,request)=>{
    if(request.url.startsWith("/api/models?")) {assert.match(request.url,/filter=gguf/);response.end(JSON.stringify([{id:"owner/model",downloads:10}]));}
    else if(request.url.startsWith("/api/models/"))response.end(JSON.stringify({sha:revision,siblings:[...weights].map(([rfilename,bytes])=>({rfilename,size:bytes.length,lfs:{size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}}))}));
    else {assert.ok(request.url.includes(`/resolve/${revision}/`));response.end(weights.get(request.url.split('/').at(-1)));}
  });process.env.SPARK_HF_TEST_URL=new URL(server.url).origin;
  assert.equal((await searchHubModels("model","gguf"))[0].id,"owner/model");
  const manifest=await hubManifest("owner/model");assert.equal(selectModelFiles(manifest,"gguf",[...weights.keys()][0]).length,2);
  const job=await startModelDownload("owner/model",revision,"gguf",[...weights.keys()][0]);const done=await settled(job.id);assert.equal(done.status,"completed",done.error);
  assert.equal(listLocalModels().length,1);assert.ok(listLocalModels()[0].file.startsWith(modelHome()));
  assert.ok(readFileSync(join(done.destination,[...weights.keys()][1])).equals([...weights.values()][1]));
  await assert.rejects(startModelDownload("owner/model",revision,"gguf",[...weights.keys()][0]),/already installed/);
  await assert.rejects(hubManifest("../evil"),/repository ID/);
  const shards=Array.from({length:12},(_,i)=>({path:`m-${String(i+1).padStart(5,'0')}-of-00012.gguf`,bytes:ggufModel().length}));const folder=join(modelHome(),"tail-test");mkdirSync(folder);for(const f of shards)writeFileSync(join(folder,f.path),ggufModel());assert.equal(listLocalModels().filter(m=>m.name.startsWith('m-')).length,1);
});
test("failed and cancelled model downloads never appear as loadable models", async () => {
  setup();const revision="b".repeat(40);let slow=false;
  const server=await mock(async(_body,response,_n,request)=>{
    if(request.url.startsWith('/api/models/'))response.end(JSON.stringify({sha:revision,siblings:[{rfilename:'model.gguf',size:100,lfs:{size:100,sha256:'0'.repeat(64)}}]}));
    else if(slow){response.write('G');await new Promise(r=>setTimeout(r,400));response.end('G'.repeat(99));}else response.end('G'.repeat(100));
  });process.env.SPARK_HF_TEST_URL=new URL(server.url).origin;
  const first=await startModelDownload("owner/bad",revision,"gguf","model.gguf");assert.equal((await settled(first.id)).status,"failed");assert.equal(listLocalModels().length,0);
  slow=true;const second=await startModelDownload("owner/slow",revision,"gguf","model.gguf");cancelDownload(second.id);assert.equal((await settled(second.id)).status,"cancelled");assert.equal(listLocalModels().length,0);
  assert.equal(existsSync(second.destination),false);
});
test("import copies all existing model shards into the agent library and preserves originals", async () => {
  const root=setup(),folder=join(root,"external");mkdirSync(folder);for(const n of [1,2])writeFileSync(join(folder,`old-0000${n}-of-00002.gguf`),ggufModel([], { value: n }));
  const job=await importLocalModel(join(folder,"old-00001-of-00002.gguf"));const done=await settled(job.id);assert.equal(done.status,"completed",done.error);assert.deepEqual(readFileSync(join(done.destination,"old-00002-of-00002.gguf")),ggufModel([], { value: 2 }));assert.ok(existsSync(join(folder,"old-00001-of-00002.gguf")));
});
test("automatic runtime preparation finishes before weights download, and failures or cancellation prevent weight requests", async () => {
  setup();process.env.LLAMA_SERVER_EXE=process.execPath;
  const revision="c".repeat(40),weights=Buffer.from("GGUF runtime gate"),digest=createHash("sha256").update(weights).digest("hex");let weightRequests=0;
  const server=await mock((_body,response,_n,request)=>{
    if(request.url.startsWith("/api/models/"))response.end(JSON.stringify({sha:revision,siblings:[{rfilename:"model.gguf",lfs:{size:weights.length,sha256:digest}}]}));
    else {weightRequests++;response.end(weights);}
  });process.env.SPARK_HF_TEST_URL=new URL(server.url).origin;
  for(const scenario of ["success","failure","cancel"]) {
    let ready,failed;globalThis.sparkNativeRuntime={state:{phase:"checking"},promise:new Promise((resolve,reject)=>{ready=resolve;failed=reject;})};
    const before=weightRequests,job=await startModelDownload(`owner/${scenario}`,revision,"gguf","model.gguf",{runtime:"unsloth",autoSetup:true});
    await new Promise(r=>setTimeout(r,30));assert.equal(listDownloads().find(j=>j.id===job.id).phase,"runtime");assert.equal(weightRequests,before);
    if(scenario==="success") ready(process.execPath);
    else if(scenario==="failure") failed(new Error("Runtime archive failed its integrity check."));
    else cancelDownload(job.id);
    const done=await settled(job.id);assert.equal(done.status,scenario==="success"?"completed":scenario==="failure"?"failed":"cancelled",done.error);
    assert.equal(weightRequests,before+(scenario==="success"?1:0));assert.equal(existsSync(done.destination),scenario==="success");ready(process.execPath);await new Promise(r=>setTimeout(r,0));
  }
});
test("Jev receives mid-sized research and separately checks a cited claim against a bounded provider-report passage", async () => {
  const root=setup(),conv=createConversation("News"),entry=beginRun(conv.id,root,"test","test-model");cleanups.push(()=>{finishRun(entry.run.id,"completed");entry.dispose();});
  const report="Before ".repeat(450)+"CRITICAL SOURCE DATE 2026-09-20"+" After".repeat(450);
  addMessage(conv.id,"user","Latest news on X",{runId:entry.run.id});addMessage(conv.id,"tool",JSON.stringify({report,sources:[{url:"https://x.com/example/status/1"}]}),{name:"x_search",runId:entry.run.id});
  const server=await mock((body,response)=>{
    assert.ok(body.state.evidence[0].result.includes("CRITICAL SOURCE DATE"));assert.equal(body.state.evidence_coverage,"complete");
    assert.equal(body.questions.research_grounded,undefined);assert.equal(body.questions.source_claim_1.type,"choice");
    const source=body.state.research_checks.source_claim_1.sources[0];
    assert.equal(source.url,"https://x.com/example/status/1");assert.equal(source.kind,"provider_report");
    assert.match(source.text,/CRITICAL SOURCE DATE 2026-09-20/);assert.ok(source.text.length<=3000);assert.equal(source.excerpted,true);
    response.end(JSON.stringify(jevAnswers(body,{},"jev-test")));
  });
  Object.assign(process.env,{TYPESAFE_ENABLED:"true",TYPESAFE_API_KEY:"test-jev",TYPESAFE_BASE_URL:server.url});
  assert.equal((await reviewAnswer(conv.id,entry.run.id,"The report dates the topics to 2026-09-20. [Source](https://x.com/example/status/1)")).status,"supported");
  const refuting=await mock((body,response)=>response.end(JSON.stringify(jevAnswers(body,{source_claim_1:{type:"choice",choice:"contradicted",confidence:.97,probabilities:{supported:.01,contradicted:.98,not_shown:.01}}},"jev-test"))));process.env.TYPESAFE_BASE_URL=refuting.url;
  const refuted=await reviewAnswer(conv.id,entry.run.id,"The report says the CEO resigned. [Source](https://x.com/example/status/1)");
  assert.equal(refuted.status,"concern");assert.match(refuted.detail,/possible contradiction.*CEO resigned/);
  // 2026-11-13: the budget is passed; the default is EVIDENCE_BUDGET now, where it was a stale 18000.
  const large=reviewEvidence([{id:"1",name:"fetch_page",role:"tool",created:1,state:"done",content:"x".repeat(50000)}],18000);assert.ok(large.gaps.includes("evidence_truncated"));assert.ok(large.suppliedBytes<=18000);
});

test("long command output keeps its failure lines when excerpted, and plain text without markers keeps head and tail", () => {
  const lines = Array.from({ length: 600 }, (_, index) => `ok ${index + 1} - check ${index + 1} passed`); lines[190] = "FAIL 191 - config schema mismatch (expected 8080, got 3000)"; lines[420] = "not ok 421 - cache warmup timed out";
  const content = JSON.stringify({ command: "pwsh scripts/run-checks.ps1", exitCode: 0, stdout: lines.join("\n"), stderr: "" });
  const { evidence, gaps } = reviewEvidence([{ id: "m1", role: "tool", name: "run_command", content, created: 1, state: "done", tool_call_id: "c1" }], 4000);
  assert.equal(evidence[0].excerpted, true); assert.deepEqual(gaps, ["evidence_truncated"]); assert.ok(Buffer.byteLength(evidence[0].result) <= 4000);
  assert.match(evidence[0].result, /FAIL 191 - config schema mismatch/); assert.match(evidence[0].result, /not ok 421 - cache warmup timed out/); assert.match(evidence[0].result, /\[… \d+ lines omitted …\]/);
  assert.match(evidence[0].result, /^\{"command":"pwsh scripts\/run-checks.ps1","exitCode":0,"stdout":"ok 1 - check 1 passed/, "The head is kept"); assert.match(evidence[0].result, /ok 600 - check 600 passed","stderr":""\}$/, "The tail is kept");
  const plain = evidenceExcerpt("x".repeat(500) + "\n" + "y".repeat(500), 300); assert.match(plain, /middle omitted/, "Without a marker the head-and-tail excerpt applies");
  assert.equal(evidenceExcerpt("short", 300), "short");
});
