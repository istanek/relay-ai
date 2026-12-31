import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { fakeProvider, tempWorkspace, useProvider, reply } from "./helpers.mjs";
import { closeDb, createConversation, addMessage, db, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { withTaskUsageContext } from "../lib/team/taskUsageContext.ts";
import { outputBudgetInstruction } from "../lib/agent/outputBudget.ts";
import { pendingActionMessage } from "../lib/agent/runLoopCompletion.ts";
import { planCadence } from "../lib/harness/planCadence.ts";
import { completionFailure } from "../lib/harness/sceneRequirements.ts";
import { localMcpAliases } from "../lib/integrations/mcpServers.ts";
import { relayActions, sceneQuery, sceneWorkflow } from "../lib/integrations/sceneWorkflow.ts";
import { inspectEditor, inspectImport, lookAt } from "../lib/integrations/sceneScripts.ts";
import { gamePresentation, gradeScene, sceneFocus, unsafeSceneCheck } from "../lib/review/sceneCritique.ts";
import { sceneChecks } from "../lib/review/verification.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { sceneSkill } from "../lib/tools/sceneSkills.ts";
import { compareImages } from "../lib/tools/imageEvidence.ts";
import { withOperationEffects } from "../lib/tools/operationEffects.ts";
import { archiveIfLarge, project, recall } from "../lib/prompt/observations.ts";

test("rephrased visual critiques do not reset the final-answer retry guard", () => {
  const fail = (detail,missing) => completionFailure({checkId:"scene-fidelity",check:{description:"View"},detail,
    passed:false,evidence:{sceneProbe:"scene-fidelity",missing}});
  const first = fail("Window absent",["interior","exterior"]);
  assert.equal(first,fail("Add a window",["exterior","interior"]));
  assert.notEqual(first,fail("Window absent",["interior"]));
  assert.equal(completionFailure({checkId:"c1",check:{description:"Script"},detail:"Exit 1"}),"c1 Script: Exit 1");
});

const prompt = "Fotorealistické rendery podle fotek interiéru i exteriéru v Blenderu a průchod v Unreal Engine.";
const verdict = (view="exterior", extra={}) => JSON.stringify({view, reference:view, sameSubject:true, framed:true,
  detailed:true, editorUi:false, fix:"Keep the framing.", ...extra});
const user = {role:"user",run_id:"run",content:prompt};
test("large editor catalogs are indexed on the wire, with exact schemas still available by handle",t=>{
  const old=process.env.SPARK_CHAT_DB;
  process.env.SPARK_CHAT_DB=":memory:";
  t.after(()=>{closeDb();if(old===undefined)delete process.env.SPARK_CHAT_DB;else process.env.SPARK_CHAT_DB=old;});
  const conversation=createConversation("Catalog");
  const name="editor.Tools";
  const tools=Array.from({length:35},(_,i)=>({name:name+".Action"+i,inputSchema:{description:"D".repeat(500)}}));
  const raw=JSON.stringify({content:[{type:"text",text:JSON.stringify({toolsets:{[name]:{name,tools}},errors:{}})}]});
  const {handle}=archiveIfLarge(conversation.id,"mcp_call",raw,1);
  const args=JSON.stringify({tool:"describe_toolsets"});
  const view=JSON.parse(project(raw,handle,"stored",undefined,args));
  assert.equal(view.handle,handle);
  assert.deepEqual(view.index[0].methods,tools.map(t=>t.name.split(".").at(-1)));
  assert.equal(Array.from({length:view.pages},(_,i)=>recall(handle,i+1,conversation.id).text).join(""),raw);
  assert.equal(project(raw,handle,"full",undefined,args),raw);
  assert.equal(project(raw,handle,"stored",undefined,'{"tool":"call_tool"}'),raw);
  const rows=Array.from({length:40},(_,i)=>"- editor.Set"+i+": "+"x".repeat(500));
  const list=JSON.stringify({content:[{type:"text",text:rows.join("\n")}]});
  const archived=archiveIfLarge(conversation.id,"mcp_call",list,2);
  assert.equal(JSON.parse(project(list,archived.handle,"stored",undefined,'{"tool":"list_toolsets"}')).index.length,40);
});
test("the public asset catalog keeps every ID and the original metadata remains recallable",t=>{
  const old=process.env.SPARK_CHAT_DB;
  process.env.SPARK_CHAT_DB=":memory:";
  t.after(()=>{closeDb();if(old===undefined)delete process.env.SPARK_CHAT_DB;else process.env.SPARK_CHAT_DB=old;});
  const conversation=createConversation("Asset index");
  const items=Object.fromEntries(Array.from({length:100},(_,i)=>["wood_"+i,
    {name:"Wood",type:1,categories:["wood"],description:"d".repeat(900)}]));
  const run=(url,data=items,extras={})=>{
    const raw=JSON.stringify({url,text:JSON.stringify(data),rendered:false,undeclaredOutputs:"notice",...extras});
    const {handle}=archiveIfLarge(conversation.id,"fetch_page",raw,1);
    const projected=project(raw,handle);
    assert.equal(project(raw,handle,"full"),raw);
    return {projected,raw,handle};
  };
  const url="https://api.polyhaven.com/assets?type=textures";
  const {projected,raw,handle}=run(url);
  const receipt=JSON.parse(projected), index=JSON.parse(receipt.text);
  assert.equal(receipt.undeclaredOutputs,"notice");
  assert.equal(receipt.url,url);
  assert.deepEqual(index.ids,Object.keys(items));
  assert.equal(index.handle,handle);
  assert.equal(Array.from({length:index.pages},(_,i)=>recall(handle,i+1,conversation.id).text).join(""),raw);
  for(const sample of [run("https://api.polyhaven.com.example.org/assets"),run("https://api.polyhaven.com/files/a"),
    run(url,{...items,other:{}}),run(url,items,{rendered:true})]) assert.equal(sample.projected,sample.raw);
});

test("the tested Cycles helper ships with the Blender guide only",()=>{
  const file="cycles_preview.py";
  assert.equal(sceneSkill("relay-blender",file).content,readFileSync("skills/relay-blender/"+file,"utf8").replaceAll("\r","").trimEnd());
  assert.throws(()=>sceneSkill("relay-unreal",file));
});
const tool = (name,output) => ({role:"tool",name,state:"done",content:JSON.stringify(output),run_id:"run"});
const mcp = (action,output) => [{role:"assistant",run_id:"run",tool_calls:JSON.stringify([{id:action,
  function:{name:"mcp_call",arguments:JSON.stringify({server:"editor",tool:action})}}])},{...tool("mcp_call",output),tool_call_id:action}];
const catalog = [{name:"call_tool",inputSchema:{type:"object",properties:{tool_name:{},toolset_name:{},arguments:{}}}}];

test("the nested preflight from a real turn becomes the same direct state read before admission",()=>{
  const outer={server:"ue",tool:"call_tool",arguments:'{"tool_name":"relay.unreal.preflight","arguments":{}}',outputs:[]};
  assert.deepEqual(sceneQuery(outer),{...outer,tool:"relay.unreal.preflight",arguments:"{}"});
  const script=JSON.stringify({toolset_name:"configured",tool_name:"execute_python",arguments:{script:{language:"Python",content:"print('hello')"}}});
  assert.throws(()=>sceneQuery({...outer,arguments:script.slice(0,-1)}),/Nothing was sent.*missing its final/);
  assert.throws(()=>sceneQuery({...outer,arguments:script.slice(0,-6)}),/Nothing was sent.*Encode/);
  const whole={...outer,arguments:script};
  assert.equal(sceneQuery(whole),whole);
  for(const payload of [{tool_name:"relay.unreal.preview",arguments:{}},{tool_name:"relay.blender.inspect",arguments:{code:"change"}},
    {toolset_name:"native",tool_name:"relay.unreal.preflight",arguments:{}},{tool_name:"unknown",arguments:{}}]){
    const request={...outer,arguments:JSON.stringify(payload)};
    assert.equal(sceneQuery(request),request);
  }
});

test("plan checkpoints count successful batches, never invent completion and stop when closed", () => {
  const fresh=planCadence([]);
  const tasks=n=>[{name:"set_task_contract",done:true,requirements:n}];
  assert.equal(fresh.observe(tasks(1)),false);
  assert.equal(fresh.observe(tasks(4)),true);
  assert.equal(fresh.consume(),true);
  const saved=[{status:"in_progress"},{status:"pending"}];
  const clock=planCadence(saved);
  const batch=[{name:"view_image",done:true}];
  for(let i=0;i<8;i++) assert.equal(clock.observe([{name:"write_file",done:false}]),false);
  for(let i=0;i<4;i++) assert.equal(clock.observe(Array(8).fill(batch[0])),false);
  assert.equal(clock.observe(batch),true);
  assert.equal(clock.consume(),true);
  assert.equal(clock.consume(),false);
  assert.deepEqual(saved.map(step=>step.status),["in_progress","pending"]);
  clock.observe(batch);
  assert.equal(clock.observe([{name:"verify_task",done:true}]),true);
  clock.observe([{name:"update_plan",done:true,steps:[{status:"completed"}]}]);
  for(let i=0;i<12;i++) assert.equal(clock.observe(batch),false);
  assert.equal(clock.consume(),false);
  assert.match(outputBudgetInstruction(16384),/resets on each model call/);
});

test("unchanged plan status backs off once, but verification and progress restore prompt updates", () => {
  const saved=[{status:"in_progress"},{status:"pending"}];
  const clock=planCadence(saved);
  const observe=()=>clock.observe([{name:"mcp_call",done:true}]);
  const plan=steps=>clock.observe([{name:"update_plan",done:true,steps}]);
  plan(saved);
  for(let i=1;i<10;i++) assert.equal(observe(),false);
  assert.equal(observe(),true);
  plan(saved);
  observe();
  assert.equal(clock.observe([{name:"verify_task",done:true}]),true);
  plan([{status:"completed"},{status:"in_progress"}]);
  for(let i=1;i<5;i++) assert.equal(observe(),false);
  assert.equal(observe(),true);
});

test("only identical unauthenticated loopback connections share a discovery ID", () => {
  const cfg = {enabled:true,transport:"http",url:"http://127.0.0.1:8000/mcp",id:"first"};
  const list = [cfg, ...[{},{enabled:false},{authentication:"oauth"},{token:"another"},{transport:"sse"},
    {url:cfg.url+"2"},{url:cfg.url+"?id=one"},{url:"https://example.test/"},{url:"https://example.test/"}]
    .map((x,i)=>({...cfg,...x,id:"other"+i}))];
  assert.deepEqual([...localMcpAliases(list)],[["other0","first"]]);
  assert.equal(list.length,10);
  const actions=relayActions(catalog);
  assert.deepEqual(actions.map(a=>a.name),["relay.unreal.preflight","relay.unreal.preview"]);
  assert.ok(actions[1].inputSchema.properties.lookAtCm);
  assert.deepEqual(relayActions([{name:"call_tool"}]),[]);
});

test("a missing or invalid opinion, placeholder or cropped subject cannot certify a match", () => {
  assert.deepEqual(sceneFocus(prompt),{paired:true,game:true,inside:true,outside:true});
  assert.equal(sceneFocus("Compare vacation photos").paired,false);
  for (const flags of [{framed:false},{detailed:false},{view:"unclear"},{reference:"interior"},{sameSubject:false}]) {
    assert.equal(gradeScene(verdict("exterior",flags),true).passed,false);
  }
  assert.throws(()=>gradeScene(verdict("exterior",{framed:"false"}),true));
  assert.equal(gradeScene(verdict("exterior",{sameSubject:false,detailed:false}),false).passed,true);
  assert.equal(gradeScene(verdict("exterior",{framed:false}),false).passed,false);
});

test("verification avoids scene regeneration while permitting Blender inspection", () => {
  assert.equal(unsafeSceneCheck('blender -b scene.blend -P "check file.py"',true,()=>"print(len(bpy.data.cameras))"),false);
  assert.equal(unsafeSceneCheck('blender -b scene.blend --python "my file.py"',true,()=>"bpy.ops.wm.save_as_mainfile(filepath=p)"),true);
  assert.equal(unsafeSceneCheck("blender -b -P build_house.py",true),true);
  assert.equal(unsafeSceneCheck("python build.py",true),false);
});

test("a visible house is insufficient for presentation with a checkerboard roof or a content browser",()=>{
  for(const flags of [{editorUi:true},{detailed:false},{editorUi:undefined}]) {
    const view=gradeScene(verdict("exterior",flags),false);
    assert.equal(view.framed,true);
    assert.equal(gamePresentation(view),false);
  }
  assert.equal(gamePresentation(gradeScene(verdict(),false)),true);
});

test("an uncertain preview stays unresolved, is labelled without leaking an arbitrary command, and is never replayed",async()=>{
  const uncertain=withOperationEffects(new Error("fetch failed"),{dispatch:"dispatched_unknown",localExecutionSettled:true,localWriteStarted:false});
  let attempts=0;
  const state={project:"A",version:"5",map:"test",game:"",pawn:"",camera:"",rt:1,pt:1,view:"lit",walking:false,lights:1,location:[]};
  const action=sceneWorkflow("relay.unreal.preview",'{"start":true}',catalog,async (_,args)=>{
    attempts++;
    if(args.arguments.script.content===inspectEditor) return {pictures:[],output:{structuredContent:{returnValue:state}}};
    throw uncertain;
  });
  await assert.rejects(action,/fetch failed/);
  assert.equal(attempts,2);
  const op={state:"remote_outcome_unknown",tool:"mcp_call",started:0,detail:"relay.unreal.preview (connection failed). private data"};
  const reason=pendingActionMessage([op],"Review.");
  assert.match(reason,/relay\.unreal\.preview.*00:00:00 UTC/);
  assert.doesNotMatch(reason,/private/);
  assert.equal(pendingActionMessage([{...op,state:"executing"}],"Review."),"Review.");
});

test("the first state read can wait for an explicitly busy editor without retrying a connection loss",async()=>{
  const state={project:"A",version:"5",map:"test",game:"",pawn:"",camera:"",rt:1,pt:1,view:"lit",walking:false,lights:1,location:[]};
  let attempts=0;
  const read=async(_,args)=>{
    assert.equal(args.arguments.script.content,inspectImport);
    if(++attempts===1)return {pictures:[],output:{error:"Not run: the Unreal Editor is running a slow task, which blocks editor tools."}};
    return {pictures:[],output:{structuredContent:{returnValue:state}}};
  };
  assert.equal((await sceneWorkflow("relay.unreal.preflight","{}",catalog,read)).output.scene.project,"A");
  assert.equal(attempts,2);
  const failed=await sceneWorkflow("relay.unreal.preflight","{}",catalog,async()=>{attempts++;throw new Error("fetch failed");});
  assert.match(failed.output.error,/fetch failed/);
  assert.equal(attempts,3);
});

test("preflight reports empty imported slots and renderer issues together without scanning on each game tick",async()=>{
  assert.doesNotMatch(inspectEditor,/static_materials/);
  assert.match(inspectImport,/comp\.get_material\(i\)/);
  const materials={meshes:1173,slots:1197,missing:1197,examples:[{actor:"Table",slot:"Oak"}],truncated:false};
  const unsaved={content:38,maps:0};
  const state={project:"A",version:"5",map:"test",game:"",pawn:"",camera:"",rt:1,pt:0,view:"lit",walking:false,lights:1,location:[],materials,unsaved};
  const probe=()=>sceneWorkflow("relay.unreal.preflight","{}",catalog,async()=>({pictures:[],output:{structuredContent:{returnValue:state}}}));
  const result=await probe();
  assert.deepEqual(result.output.scene.materials,materials);
  assert.match(result.output.warning,/Path tracing.*Empty mesh slots.*Unsaved packages/);
  assert.deepEqual(result.output.scene.unsaved,unsaved);
  state.pt=1; materials.missing=0; materials.examples=[];
  assert.match((await probe()).output.warning,/Unsaved packages/);
  unsaved.content=0;
  assert.equal((await probe()).output.warning,undefined);
});

test("PIE rejects a non-character early and aims only at an explicit 3D point",async()=>{
  const state={project:"A",version:"5",map:"test",game:"game",pawn:"player",camera:"player",rt:1,pt:1,view:"lit",
    character:false,walking:false,lights:1,location:[1,2,3]};
  const scripts=[];
  const invoke=async(_,args)=>{
    if(args.tool_name.endsWith(".CaptureGameViewport"))return {pictures:[{path:"a.png"}],output:{}};
    scripts.push(args.arguments.script.content);
    return {pictures:[],output:{structuredContent:{returnValue:state}}};
  };
  const run=args=>sceneWorkflow("relay.unreal.preview",JSON.stringify(args),catalog,invoke);
  assert.match((await run({walk:true})).output.error,/Character/);
  assert.equal(scripts.length,2);
  assert.ok((await run({lookAtCm:[1,2,"bad"]})).output.error);
  assert.equal(scripts.length,2);
  state.character=true;
  const point=[-100,200,30];
  assert.equal((await run({lookAtCm:point})).output.scene.frames.length,1);
  assert.equal(scripts.filter(x=>x===lookAt(point)).length,1);
  assert.doesNotMatch(lookAt(point),/set_actor_location/);
});

async function photos(t){
  const temp=tempWorkspace();t.after(()=>temp.cleanup());
  for(const [i,background] of ["red","blue","black","yellow"].entries()){
    const data=await sharp({create:{width:256,height:160,channels:3,background}}).png().toBuffer();
    writeFileSync(join(temp.path,i+".png"),data);
  }
  return temp.path;
}

test("actual image bytes, both kinds of view, grounded movement, controls and player framing are independent",async t=>{
  const root=await photos(t);
  const outside=(await compareImages("0.png","1.png",root)).result;
  const inside=(await compareImages("2.png","3.png",root)).result;
  const view=(pair,kind)=>tool("view_image",{...pair,critique:gradeScene(verdict(kind),true)});
  const picture=inside.render;
  const preview={scene:{project:"A",map:"map",game:"game",pawn:"player",walking:true,movedCm:12,
    frames:[{view:"lit",camera:"player"}],routeChecks:[{pass:true,expectedBlocked:false},{pass:true,expectedBlocked:true}]},
    pictures:[picture],framing:{...gradeScene(verdict("interior",{framed:false}),false),sha256:picture.sha256}};
  const checks=async rows=>Object.fromEntries((await sceneChecks([user,...rows],null,"run",root)).map(c=>[c.checkId,c.passed]));
  const rows=[view(outside,"exterior")];
  const earlier=await checks([...rows,...mcp("relay.unreal.preview",preview)]);
  assert.equal(earlier["scene-reference"],true);
  assert.equal(earlier["scene-walk"],true);
  assert.equal(earlier["scene-routes"],true);
  assert.equal(earlier["scene-fidelity"],false);
  assert.equal(earlier["scene-framing"],false);
  preview.framing={...gradeScene(verdict("interior"),false),sha256:picture.sha256};
  rows.push(view(inside,"interior"),...mcp("relay.unreal.preview",preview),...mcp("relay.blender.measure",{}));
  assert.ok(Object.values(await checks(rows)).every(Boolean));
  assert.equal((await checks([...rows,tool("edit_file",{})]))["scene-framing"],false);
  writeFileSync(join(root,"3.png"),"changed");
  const stale=await checks(rows);
  assert.equal(stale["scene-framing"],false);
  assert.equal(stale["scene-fidelity"],false);
});

test("the comparison sends only the selected pair for tool-free review and charges it to the same run",async t=>{
  const old={...process.env},root=await photos(t);
  const calls=[];
  const server=await fakeProvider((body,response,_i,request)=>{
    if(body.messages){calls.push(body);return reply(response,{content:verdict()});}
    response.end(JSON.stringify(request.url==="/props"?{model_alias:"test-model",modalities:{vision:true}}:{data:[{id:"test-model"}]}));
  },{metadata:true});
  useProvider(server.url,{AGENT_WORKSPACE:root,SPARK_TASK_MAX_ROUNDS:"15"});
  const conversation=createConversation("Photo comparison"),entry=beginRun(conversation.id,root,"test","test-model");
  t.after(async()=>{
    finishRun(entry.run.id,"completed");entry.dispose();await server.close();closeDb();
    for(const key of Object.keys(process.env))if(!(key in old))delete process.env[key];
    Object.assign(process.env,old);
  });
  const ctx={conversationId:conversation.id,runId:entry.run.id,workspace:root,endpoint:"test",model:"test-model"};
  addMessage(conversation.id,"user",prompt+" Private chat marker",{runId:ctx.runId});
  const result=await withTaskUsageContext(ctx.runId,()=>executeTool("view_image",{path:"0.png",compare_with:"1.png"},ctx));
  assert.equal(calls.length,1);
  assert.ok(!calls[0].tools?.length);
  assert.equal(calls[0].messages.at(-1).content.filter(p=>p.type==="image_url").length,2);
  assert.doesNotMatch(JSON.stringify(calls[0]),/Private chat marker/);
  assert.equal(result.result.critique.passed,true);
  assert.equal(db().prepare("SELECT count(*) n FROM task_usage WHERE purpose='scene_visual_review' AND run_id=?").get(ctx.runId).n,1);
});
