import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { withTaskUsageContext } from "../lib/team/taskUsageContext.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { CONTEXT_MARGIN_TOKENS, countMessages } from "../lib/harness/tokenBudget.ts";
import {
  extractionKinds, extractionMaterials, extractionModes, extractionPrompt, extractScene,
} from "../lib/review/sceneExtraction.ts";

const source = { width: 1400, height: 900, sha256: "a".repeat(64) };
const pane = { kind:"window", material:"wood", box:[.1,.12,.19,.3], confidence:.85, color:"#bdab80",
  label:"upper left sash", details:["four panes", "one horizontal muntin", "one vertical muntin"] };
const extract = (mode, objects, dimensions = []) => extractScene(mode, JSON.stringify({ objects, dimensions }),source);

test("scene extraction follows the generation setting, window, overrides and deadline without changing paired review", async t => {
  const old = { ...process.env }, tmp = tempWorkspace(), sent = [];
  useProvider("http://127.0.0.1:19871/v1", { AGENT_WORKSPACE:tmp.path, SPARK_TASK_MAX_ROUNDS:"25",
    LLM_MAX_TOKENS:"32768", LLM_CONTEXT_TOKENS:"65536", LLM_TEST_CONTEXT_TOKENS:"65536",
    RELAY_SCENE_REVIEW_URL:"", RELAY_SCENE_REVIEW_CONNECTION:"", RELAY_SCENE_REVIEW_MODEL:"" });
  delete process.env.RELAY_SCENE_REVIEW_MAX_TOKENS;
  const conversationId = createConversation("Extraction limits").id;
  const entry = beginRun(conversationId,tmp.path,"test","test-model"), runId = entry.run.id;
  t.after(() => {
    finishRun(runId,"completed");
    entry.dispose();
    closeDb();
    tmp.cleanup();
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
    Object.assign(process.env,old);
  });
  const deadlines = t.mock.method(AbortSignal,"timeout").mock;
  t.mock.method(globalThis,"fetch",async (url,init) => {
    if (String(url).endsWith("/props")) return Response.json({ modalities:{vision:true} });
    if (String(url).endsWith("/models")) return Response.json({ data:[{ id:"test-model" }] });
    const body = JSON.parse(init.body);
    sent.push(body);
    const result = body.messages[0].content === extractionPrompt ? { objects:[pane], dimensions:[] }
      : { reference:"interior",view:"interior",sameSubject:true,framed:true,detailed:true,fix:"OK" };
    const choices = [{delta:{content:JSON.stringify(result)},finish_reason:"stop"}];
    return new Response("data: "+JSON.stringify({choices})+"\n\ndata: [DONE]\n\n",
      {headers:{"content-type":"text/event-stream"}});
  });
  for (const background of ["red","blue"]) {
    const pixels = await sharp({create:{width:200,height:200,channels:3,background}}).png().toBuffer();
    writeFileSync(join(tmp.path,background+".png"),pixels);
  }
  addMessage(conversationId,"user","Photorealistic Blender render from a photo.",{runId});
  const ctx = { conversationId, runId, workspace:tmp.path, endpoint:"test", model:"test-model" };
  const request = async (args={scene_extract:"photo"}, options={}) => {
    const before = sent.length;
    await withTaskUsageContext(runId,()=>executeTool("view_image",{path:"red.png",...args},{...ctx,...options}));
    assert.equal(sent.length,before+1);
    return sent.at(-1).max_tokens;
  };
  assert.equal(await request(),32768);
  assert.ok(deadlines.calls.some(call => call.arguments[0] === 480000));
  assert.equal(await request({compare_with:"blue.png"}),1800);
  assert.ok(deadlines.calls.some(call => call.arguments[0] === 90000));
  process.env.LLM_MAX_TOKENS = "9600";
  assert.equal(await request(),9600);
  process.env.LLM_MAX_TOKENS = "65536";
  assert.equal(await request(),32768);
  process.env.RELAY_SCENE_REVIEW_MAX_TOKENS = "24576";
  assert.equal(await request(),24576);
  process.env.RELAY_SCENE_REVIEW_MAX_TOKENS = "60000";
  assert.equal(await request(),32768);
  process.env.LLM_CONTEXT_TOKENS = "16384";
  const limited = await request(undefined,{waitUntil:Date.now()+41000});
  const input = countMessages(sent.at(-1).messages);
  assert.equal(limited,16384-input.text-input.images-CONTEXT_MARGIN_TOKENS);
  assert.ok(deadlines.calls.some(call => call.arguments[0] > 30000 && call.arguments[0] <= 41000));
  await assert.rejects(request(undefined,{waitUntil:Date.now()+1000}),/remaining task budget/);
});

test("extraction preserves repeated objects as individual untrusted observations in every photo mode", () => {
  assert.deepEqual(extractionModes, ["plan","interior","exterior","photo"]);
  for (const mode of ["interior","exterior","photo"]) {
    const next = { ...pane, box:[.6,.12,.69,.3], label:"upper right sash", id:"forged", execute:"ignored" };
    const report = extract(mode,[pane,next]);
    assert.equal(report.type, mode);
    assert.equal(report.status, "unverified");
    assert.equal(report.sha256, source.sha256);
    assert.deepEqual(report.objects.map(r => r.id),["window-1","window-2"]);
    assert.deepEqual(report.objects[0].details,pane.details);
    assert.equal(report.objects[1].label,"upper right sash");
    assert.equal("execute" in report.objects[1],false);
    assert.equal("id" in pane,false);
    const length = { start:[.1,.3], end:[.4,.3], mm:1240, confidence:.93 };
    assert.throws(() => extract(mode,[pane],[length]), /photograph/);
    assert.deepEqual(extract("plan",[],[length]).dimensions,[length]);
  }
  assert.throws(() => extract("video",[pane]));
  assert.match(extractionPrompt,/untrusted/);
  assert.match(extractionPrompt,/muntin/);
});

test("facades, outdoor structures and workshop objects use the shared vocabulary", () => {
  const objects = [["gable","wood"], ["roof","slate"], ["solar_panel","glass"], ["chimney","brick"],
    ["shelter","wood"], ["paving","concrete"], ["vehicle","paint"], ["machine","metal"], ["tool","rubber"],
    ["other","unknown"]].map(([kind, material]) => ({ ...pane, kind, material }));
  const rows = extract("exterior",objects).objects;
  assert.equal(rows.length,objects.length);
  for (const row of rows) {
    assert.ok(extractionKinds.includes(row.kind));
    assert.ok(extractionMaterials.includes(row.material));
  }
  assert.throws(() => extract("photo", [{ ...pane,material:"arbitrary" }]));
  const legacy = { kind:"room",box:[0,0,1,1],material:"unknown",color:"#aaaaaa",confidence:.5 };
  assert.deepEqual(extract("interior",[legacy]).objects,[{ ...legacy,id:"room-1" }]);
});

test("single-line captions, details and instance counts respect the evidence bounds", () => {
  const valid = { ...pane, label:"Š".repeat(64), details:Array(6).fill("a".repeat(80)) };
  assert.deepEqual(extract("photo",[valid]).objects[0].details,valid.details);
  const many = Array.from({ length:48 },(_, i) => ({ ...pane, box:[i/48,.1,(i+1)/48,.2] }));
  assert.equal(extract("photo",many).objects.at(-1).id,"window-48");
  assert.throws(() => extract("photo",[pane,...many]));
  for (const patch of [{ label:" " }, { label:"x".repeat(65) }, { label:"two\nlines" },
    { details:Array(7).fill("muntin") }, { details:["x".repeat(81)] }, { details:["bad\u0000data"] },
    { details:["bad\u202edata"] }, { details:[null] }, { details:"not a list" }]) {
    assert.throws(() => extract("photo",[{ ...pane,...patch }]));
  }
});
