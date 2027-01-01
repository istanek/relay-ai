import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation } from "../lib/storage/db.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { sceneSkill } from "../lib/tools/sceneSkills.ts";
import { referenceSheet, compareImages } from "../lib/tools/imageEvidence.ts";
import { readImageEvidence } from "../lib/tools/imageEvidence.ts";
import { workingInputBudget } from "../lib/prompt/assembly.ts";
import { sceneWorkflow, compactMcpOutput } from "../lib/integrations/sceneWorkflow.ts";
import { dismissDrawer, inspectEditor, modeKey, startPie, switchView, walkForward, walkKey } from "../lib/integrations/sceneScripts.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { sceneChecks } from "../lib/review/verification.ts";
import { claimsSceneSuccess, sceneRequirements } from "../lib/harness/sceneRequirements.ts";
import { contractStatus } from "../lib/harness/contract.ts";

for (const name of ["relay-blender", "relay-unreal"]) test(name + " is bundled verbatim", () => {
  assert.equal(sceneSkill(name).content, readFileSync("skills/" + name + "/SKILL.md", "utf8").replaceAll("\r", "").trim());
  assert.throws(() => sceneSkill(name, "../secret"));
});

test("working budget only limits retention, respects smaller windows and opt-out", () => {
  assert.equal(workingInputBudget(997000, ""), 96000);
  assert.equal(workingInputBudget(997000, "64000"), 64000);
  assert.equal(workingInputBudget(997000, "0"), 997000);
  assert.equal(workingInputBudget(8000, "96000"), 8000);
});

async function photos(t) {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  for (const [file, background] of [["a.png","red"],["b.png","red"],["c.png","blue"]]) {
    const data = await sharp({create:{width:2000,height:100,channels:3,background}}).png().toBuffer();
    writeFileSync(join(temp.path,file), data);
  }
  return temp.path;
}

test("a Czech request exposes the built-in skills and image modes through normal tool admission", async t => {
  const root = await photos(t);
  const old = { ...process.env };
  const server = await fakeProvider((_body,response,_i,request) => response.end(JSON.stringify(request.url === "/props"
    ? {model_alias:"test-model",modalities:{vision:true}} : {data:[{id:"test-model"}]})),{metadata:true});
  t.after(async () => {
    await server.close(); closeDb();
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
    Object.assign(process.env, old);
  });
  useProvider(server.url);
  const conversation = createConversation("Scene");
  addMessage(conversation.id,"user","Udělej scénu v Blenderu a Unreal Engine podle fotek.");
  const ctx={conversationId:conversation.id,workspace:root,endpoint:"test",model:"test-model"};
  const tools=availableTools(undefined,conversation.id).map(t=>t.function);
  assert.ok(tools.some(t=>t.name==="read_skill"));
  assert.ok(tools.find(t=>t.name==="view_image").parameters.properties.sheet_page);
  assert.match((await executeTool("read_skill",{id:"relay-unreal"},ctx)).result.content,/relay.unreal.preview/);
  const sheet=await executeTool("view_image",{path:".",sheet_page:1},ctx);
  assert.equal(sheet.images.length,1);
  assert.equal(sheet.result.total,3);
  assert.equal((await executeTool("view_image",{path:"a.png",compare_with:"c.png"},ctx)).images.length,2);
});

test("clearly reversed comparison folders are corrected before hashing and visual review", async t => {
  const root = await photos(t);
  const source = "refs/photos/exterior.png", render = "renders/blender/exterior.png";
  for (const dir of ["refs/photos","renders/blender"]) mkdirSync(join(root,dir),{recursive:true});
  writeFileSync(join(root,source),readFileSync(join(root,"a.png")));
  writeFileSync(join(root,render),readFileSync(join(root,"c.png")));
  const correct = await compareImages(source,render,root);
  const reversed = await compareImages(render,source,root);
  assert.ok(reversed.result.orderCorrection);
  assert.equal(correct.result.orderCorrection,undefined);
  assert.equal(correct.result.sha256,reversed.result.sha256);
  assert.equal(correct.result.render.sha256,reversed.result.render.sha256);
  assert.deepEqual(correct.images.map(a=>a.data),reversed.images.map(a=>a.data));
  mkdirSync(join(root,"previews-v5"));
  writeFileSync(join(root,"previews-v5","view-01.png"),readFileSync(join(root,"c.png")));
  const preview = await compareImages("previews-v5/view-01.png",source,root);
  assert.ok(preview.result.orderCorrection);
  assert.equal(preview.result.sha256,correct.result.sha256);
  const ambiguous = await compareImages(render,"a.png",root);
  assert.equal(ambiguous.result.orderCorrection,undefined);
  assert.equal(ambiguous.result.reference.sha256,correct.result.render.sha256);
});

test("reference sheets group duplicates and crop before shrinking, with normal confinement", async t => {
  const root = await photos(t);
  const {result,images} = await referenceSheet(".",1,root);
  assert.equal(images.length,1);
  assert.equal(result.entries[1].duplicateOf,1);
  assert.equal(result.entries[2].cell,2);
  assert.equal((await readImageEvidence("a.png",root,undefined,"1900,10,95,40")).metadata.viewedWidth,95);
  await assert.rejects(readImageEvidence("a.png",root,undefined,"1930,10,95,40"));
  await assert.rejects(referenceSheet("..",1,root));
  await assert.rejects(compareImages("a.png","b.png",root));
});

test("exact duplicate JSON only is dropped and Blender errors propagate", () => {
  const content = [{type:"text",text:'{"answer":42}'}];
  assert.equal(compactMcpOutput({content,structuredContent:{answer:42}}).content, undefined);
  assert.deepEqual(compactMcpOutput({content,structuredContent:{answer:22}}).content, content);
  const text = "Code executed successfully: measured";
  assert.equal(compactMcpOutput({content:[{type:"text",text}],structuredContent:{result:text}}).content,undefined);
  assert.ok(compactMcpOutput({content:[{type:"text",text:"Rejected by safe mode - denied"}]}).error);
  assert.ok(compactMcpOutput({content:[{type:"text",text:"Error executing code: failure"}]}).error);
});

test("a repeated failed MCP operation triggers targeted correction", () => {
  const progress = new RunProgress();
  const fail = () => progress.observe("mcp_call",{server:"one",tool:"write",arguments:"{}"},{error:"err"},"error");
  assert.equal(fail().warning,false); assert.equal(fail().warning,true);
  assert.match(progress.correctionText(),/MCP failure/);
});

const contract = { objective:"Průchod v Unreal Engine s přepínáním PT/RT", runId:"run",
  requirements:[{id:"r1",text:"Unreal přepínání Path Tracing a RT",kind:"behavior"}], checks:[
    { id:"c1", state:"active", kind:"command", requirement:"r1", target:"verify_ue.ps1", description:"Different PNGs" }] };
const catalog = [{name:"call_tool",inputSchema:{type:"object",properties:{toolset_name:{},tool_name:{},arguments:{}}}}];
function editor(rt, frames = []) {
  const state = {project:"test.uproject",map:"test",version:"5.9",game:"",pawn:"",camera:"",rt,pt:1,view:rt?"lit":"unknown",
    location:[0,0,0],lights:1,walking:true};
  let moves=0, captures=0;
  const invoke = async (tool,args) => {
    assert.equal(tool,"call_tool");
    if (args.tool_name.endsWith(".CaptureGameViewport")) {
      assert.equal(args.arguments.world.refPath, "test:PIE");
      return {pictures:[frames[captures++] ?? {path:"image.png"}],output:{}};
    }
    const script = args.arguments.script.content;
    if (script===startPie) Object.assign(state,{pawn:"player",game:"test:PIE",camera:"player"});
    else if (script===walkForward) {state.location[0]+=2; moves++}
    else if (script===switchView(true)) { assert.equal(rt,1); state.view="pathtracing"; }
    else if (script===switchView(false)) state.view="lit";
    else assert.equal(script,inspectEditor);
    return {pictures:[],output:{structuredContent:{returnValue:JSON.stringify(state)}}};
  };
  return {state,invoke,moves:()=>moves};
}
const run = invoke => sceneWorkflow("relay.unreal.preview",'{"start":true,"walk":true,"modes":true}',catalog,invoke);
const messages = (value,tool="relay.unreal.preview") => [
  {run_id:"run",role:"assistant",tool_calls:JSON.stringify([{id:"a",function:{name:"mcp_call",arguments:JSON.stringify({tool,server:"configured"})}}])},
  {run_id:"run",role:"tool",tool_call_id:"a",state:"done",name:"mcp_call",content:JSON.stringify(value)}
];

test("one preview starts, waits, walks, captures Lit and PT and restores the viewport", async t => {
  const root = await photos(t);
  const pair = (await compareImages("a.png","c.png",root)).result;
  const service = editor(1,[pair.reference,pair.render]);
  const {output} = await run(service.invoke);
  assert.equal(output.scene.modeRoundTrip,true);
  assert.equal(service.moves(),1);
  assert.equal(service.state.view,"lit");
  const rows = messages(output);
  const checks = await sceneChecks(rows,contract,"run",root);
  assert.equal(checks.length,2);
  assert.ok(checks.every(c=>c.passed));
  assert.ok((await sceneChecks(messages(output,"spoofed"),contract,"run",root)).every(c=>!c.passed));
  rows.push({run_id:"run",role:"tool",name:"edit_file"});
  assert.ok((await sceneChecks(rows,contract,"run",root)).every(c=>!c.passed));
  writeFileSync(join(root,"c.png"),"changed");
  assert.equal((await sceneChecks(messages(output),contract,"run",root)).find(c=>c.checkId==="scene-modes").passed,false);
});

test("disabled RT, absent probe and differing screenshots cannot prove switching", async () => {
  const {output} = await run(editor(0).invoke);
  assert.equal(output.scene.modeRoundTrip,false);
  assert.match(output.scene.issues.join(" "),/hardware RT/);
  const checks = { c1:{passed:true,detail:"different hashes"} };
  assert.equal(contractStatus(contract,{checks}).complete,false);
  checks["scene-modes"]={passed:false,detail:"no readback"};
  assert.equal(contractStatus(contract,{checks}).complete,false);
  checks["scene-modes"].passed=true;
  assert.equal(contractStatus(contract,{checks}).complete,true);
});

test("unsupported schemas and cancellation never dispatch a scene write", async () => {
  let n=0;
  const invoke = async () => {n++; throw new Error("unexpected")};
  assert.ok((await sceneWorkflow("relay.unreal.preview","{}",[],invoke)).output.error);
  assert.ok((await sceneWorkflow("relay.unreal.preview",'{"command":"unsafe"}',catalog,invoke)).output.error);
  await assert.rejects(sceneWorkflow("relay.unreal.preview","{}",catalog,invoke,AbortSignal.abort()));
  assert.equal(n,0);
  assert.ok((await sceneWorkflow("relay.unreal.preflight","{}",[{name:"call_tool"}],invoke)).output.error);
  assert.equal(n,0);
  const wrong = editor(1);
  const target = await sceneWorkflow("relay.unreal.preview",'{"start":true,"map":"other"}',catalog,wrong.invoke);
  assert.match(target.output.error,/differs/);
  assert.equal(wrong.state.game,"");
});

test("Czech delivery and limitations stay distinct on early termination", () => {
  assert.ok(claimsSceneSuccess("PT funguje a přepínání je ověřené."));
  assert.ok(!claimsSceneSuccess("PT se nepodařilo ověřit."));
  assert.ok(!claimsSceneSuccess("PT is not working."));
  assert.deepEqual(sceneRequirements("Blender rekonstrukce podle výkresu a fotek"),["scene-reference","scene-geometry"]);
  assert.deepEqual(sceneRequirements("Udělej web pro procházení fotek"),[]);
});

test("world bounds must match non-estimated, current scene.json measurements", async t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const task = { ...contract, objective:"Blender model z výkresu", requirements:[] };
  const servers = [{name:"execute_blender_code",inputSchema:{type:"object",properties:{code:{},user_prompt:{}}}}];
  const entry = {object:"wall",axis:"x",metres:6.09,tolerance:0.01,confidence:"measured",source:"plan p.3 crop 1"};
  const result = async (x, measurement=entry) => {
    const reply = async (_,args) => {
      assert.match(args.code,/evaluated_get/);
      assert.doesNotMatch(args.code,/6\.09/);
      const text = "Code executed successfully:\nRELAY_BOUNDS " + JSON.stringify({file:"file.blend",dirty:false,spans:{wall:[x,1,1]}});
      return {pictures:[],output:{content:[{type:"text",text}]}};
    };
    return (await sceneWorkflow("relay.blender.measure",JSON.stringify({measurements:[measurement]}),servers,reply)).output;
  };
  assert.equal((await result(5.70)).geometry.matched,false);
  assert.equal((await result(6.09,{...entry,confidence:"estimated"})).geometry.matched,false);
  const rows = messages(await result(6.09),"relay.blender.measure");
  const check = async () => (await sceneChecks(rows,task,"run",temp.path))[0].passed;
  assert.equal(await check(),false);
  writeFileSync(join(temp.path,"scene.json"),JSON.stringify({measurements:[entry]}));
  assert.equal(await check(),true);
  writeFileSync(join(temp.path,"scene.json"),JSON.stringify({measurements:[{...entry,metres:5.7}]}));
  assert.equal(await check(),false);
});

test("PIE key probes require the opt-in pawn and verify the W, P, P sequence without a direct switch", async () => {
  const service = editor(1);
  const raw = JSON.stringify({start:true,walk:true,modes:true,viaKeys:true});
  const probe = invoke => sceneWorkflow("relay.unreal.preview",raw,catalog,invoke);
  assert.match((await probe(service.invoke)).output.error,/RelayWalkCharacter/);
  assert.equal(service.moves(),0);
  service.state.relayWalk=true;
  const keys=[];
  const {output}=await probe(async(tool,args)=>{
    const script=args.arguments.script?.content;
    if (script===walkKey) { keys.push("W"); service.state.location[0]+=5; }
    else if (script===modeKey(true)) { keys.push("P"); service.state.view="pathtracing"; }
    else if (script===modeKey(false)) { keys.push("P"); service.state.view="lit"; }
    else {
      assert.ok(!script || script===inspectEditor);
      return service.invoke(tool,args);
    }
    return {pictures:[],output:{structuredContent:{returnValue:"requested"}}};
  });
  assert.deepEqual(keys,["W","P","P"]);
  assert.deepEqual(output.scene.simulatedKeys,keys);
  assert.equal(output.scene.movedCm,5);
  assert.equal(output.scene.modeRoundTrip,true);
  assert.equal(service.state.view,"lit");
});

test("the optional drawer dismissal targets PIE before capture and tolerates older plugins", async () => {
  for (const result of ["unchanged","dismissed"]) {
    const service = editor(1);
    const order = [];
    const {output} = await sceneWorkflow("relay.unreal.preview",'{"start":true,"dismissContentDrawer":true}',catalog,async (tool,args) => {
      if (args.arguments.script?.content === dismissDrawer) {
        assert.ok(service.state.game);
        order.push("drawer");
        return {pictures:[],output:{structuredContent:{returnValue:result}}};
      }
      if (args.tool_name.endsWith(".CaptureGameViewport")) order.push("capture");
      return service.invoke(tool,args);
    });
    assert.equal(output.error,undefined);
    assert.deepEqual(order,["drawer","capture"]);
  }
});

test("fast route diagnostics preserve the obstruction and never take a frame or change modes", async () => {
  const service = editor(1);
  const routes = [{name:"door",points:[[0,0,0],[150,0,0],[200,0,0]]}];
  const sample = {name:"door",hit:true,support:false,length:200,collisionSegment:2,obstacle:"DoorFrame",
    impactCm:[170,15,20],firstUnsupportedFootCm:[189,0,0]};
  let probes = 0;
  const invoke = async (tool,args) => {
    const script = args.arguments.script?.content;
    if (script?.includes("capsule_trace_single_by_profile")) {
      probes++;
      assert.match(script,/firstUnsupportedFootCm/);
      return {pictures:[],output:{structuredContent:{returnValue:[sample]}}};
    }
    assert.ok(script === startPie || script === inspectEditor);
    return service.invoke(tool,args);
  };
  const probe = extra => sceneWorkflow("relay.unreal.preview",JSON.stringify({start:true,routes,routesOnly:true,...extra}),catalog,invoke);
  for (const bad of [{modes:true},{walk:true},{lookAtCm:[0,0,0]},{cameras:["other"]},{routes:undefined}]) {
    assert.match((await probe(bad)).output.error,/routesOnly/);
    assert.equal(service.state.game,"");
  }
  const {output,pictures} = await probe({});
  assert.equal(probes,1);
  assert.deepEqual(pictures,[]);
  assert.deepEqual(output.scene.frames,[]);
  assert.equal(output.scene.diagnosticOnly,true);
  assert.deepEqual(output.scene.routeChecks,[{...sample,expectedBlocked:false,pass:false}]);
});

test("a doorway blocker or a missing control invalidates route evidence", async t => {
  const root = await photos(t);
  const frame = (await readImageEvidence("a.png",root)).metadata;
  const task = {...contract,objective:"Unreal průchod a kolize",requirements:[]};
  const points=[[0,0,0],[100,0,0]];
  async function check(block, control) {
    const service=editor(1,[frame]);
    const routes=[{name:"door",points},...(control?[{name:"wall",points,blocked:true}]:[])];
    const raw=JSON.stringify({start:true,walk:true,routes});
    const {output}=await sceneWorkflow("relay.unreal.preview",raw,catalog,async (tool,args) => {
      if (!args.arguments.script?.content.includes("capsule_trace_single_by_profile")) return service.invoke(tool,args);
      const results=routes.map(({name})=>({name,hit:block || name==="wall",support:true,length:100}));
      return {pictures:[],output:{structuredContent:{returnValue:results}}};
    });
    return (await sceneChecks(messages(output),task,"run",root)).find(c=>c.checkId==="scene-routes").passed;
  }
  assert.equal(await check(false,true),true);
  assert.equal(await check(true,true),false);
  assert.equal(await check(false,false),false);
});
