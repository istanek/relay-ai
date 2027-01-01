import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { withTaskUsageContext } from "../lib/team/taskUsageContext.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { resolveInside } from "../lib/tools/workspace.ts";
import { sceneFocus } from "../lib/review/sceneCritique.ts";
import { extractScene, extractionPrompt } from "../lib/review/sceneExtraction.ts";
import { photoHistory, matchPrompt, reviewPreservation } from "../lib/review/scenePreservation.ts";
import { bindSceneView } from "../lib/review/sceneView.ts";
import { sceneChecks } from "../lib/review/verification.ts";

const prompt = "Vytvoř model v Blenderu podle téhle fotky a zachovej rozmístění detailů.";
const mark = { kind:"window", box:[.13,.14,.36,.45], color:"#ff0000", confidence:.89, material:"paint", details:["four panes"] };
const observed = { id:"window-1", box:mark.box, color:mark.color, material:mark.material, lost:[] };
const source = {path:"photo.png", sha256:"a".repeat(64)};
const render = {path:"render.png", sha256:"b".repeat(64)};
const proposal = {objects:[mark], dimensions:[]};

test("preservation recognizes photo reconstruction without a style keyword", () => {
  for (const q of [prompt, "Relay 3D, model z této fotografie", "Build in Unreal from reference images", "Match the photo in Blender"]) {
    assert.equal(sceneFocus(q).paired,true,q);
  }
  for (const q of ["Srovnej dvě fotky", "Describe Blender photo features", "Render a scene in Blender"]) {
    assert.equal(sceneFocus(q).paired,false,q);
  }
});

test("per-camera receipts reject a swapped photo or render", async t => {
  const tmp = tempWorkspace();
  t.after(() => tmp.cleanup());
  writeFileSync(join(tmp.path,"view.json"), JSON.stringify({
    version:1, sceneId:"Test", revision:render.sha256, sha256:source.sha256, blend:"scene.blend",
    referenceSha256:source.sha256, renderSha256:render.sha256,
    camera:{id:"A",location:[1,2,3],target:[0,0,0],fov:66,width:320,height:240}
  }));
  for (const [a,b] of [[source.sha256,"c".repeat(64)],["d".repeat(64),render.sha256]]) {
    await assert.rejects(bindSceneView(tmp.path,"view.json",a,b,undefined,resolveInside),/different photo or render/);
  }
});

test("a second inventory cannot discard repeated items, invent IDs or hide items across batches", async () => {
  const full = { objects:Array.from({length:48}, () => mark), dimensions:[] };
  const entry = data => JSON.stringify({source,features:extractScene("photo", JSON.stringify(data),source)});
  const history = photoHistory(["error",entry(full),entry(proposal)],source.sha256);
  const review = inspect => reviewPreservation(history,source,render,[],inspect);
  let count=0;
  const receipt = await review(async inventory => {
    const group = JSON.parse(inventory.slice(inventory.indexOf("[")));
    count++;
    assert.ok(group.length <= 10 && group.every(item => !("box" in item) && !("color" in item)));
    return JSON.stringify({objects:group.map(({id}) => ({...observed,id}))});
  });
  assert.equal(receipt.passed,true);
  assert.equal(count,5);
  assert.equal(receipt.matches.length,48);
  const split = await review(async inventory => {
    const group = JSON.parse(inventory.slice(inventory.indexOf("[")));
    if (group.length > 4) return null;
    return JSON.stringify({objects:group.map(({id})=>({...observed,id}))});
  });
  assert.deepEqual(split,receipt);
  await assert.rejects(review(async()=>null), /Insufficient room/);
  await assert.rejects(review(async () => JSON.stringify({objects:[{...observed,id:"other-6"}]})), /Unexpected/);
  assert.equal((await review(async () => '{"objects":[]}')).passed,false);
  await assert.rejects(review(async () => "not a judgment"));
});

test("compare_with checks the pinned instances and accepted pixels on a photo-only run", async t => {
  const old = {...process.env}, tmp = tempWorkspace();
  const write = async (name,color) => writeFileSync(join(tmp.path,name),
    await sharp({create:{width:320,height:240,channels:3,background:color}}).png().toBuffer());
  await write(source.path,"red");
  await write(render.path,"#fe0101");
  await write("revision.png","blue");
  let candidate = observed;
  const critic = await fakeProvider((body,res,_i,request) => {
    if (!body.messages) return res.end(JSON.stringify(request.url==="/props"
      ? {model_alias:"critic",modalities:{vision:true}} : {data:[{id:"critic"}]}));
    const text=JSON.stringify(body);
    const answer=text.includes(extractionPrompt.slice(0,32)) ? proposal :
      text.includes(matchPrompt.slice(0,32)) ? {objects:[candidate]} :
      {reference:"exterior",view:"exterior",framed:true,sameSubject:true,detailed:true,editorUi:false,fix:"Looks fine."};
    return reply(res,{content:JSON.stringify(answer)});
  }, {metadata:true});
  useProvider(critic.url, {AGENT_WORKSPACE:tmp.path, SPARK_TASK_MAX_ROUNDS:"25", RELAY_SCENE_REVIEW_URL:"",
    RELAY_SCENE_REVIEW_CONNECTION:"test",RELAY_SCENE_REVIEW_MODEL:"critic"});
  const conv = createConversation("Individual windows"), entry=beginRun(conv.id,tmp.path,"test","critic");
  const runId=entry.run.id;
  t.after(async () => {
    finishRun(runId,"completed"); entry.dispose();
    await critic.close(); closeDb(); tmp.cleanup();
    for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k];
    Object.assign(process.env,old);
  });
  const ctx={conversationId:conv.id,workspace:tmp.path,runId,endpoint:"test",model:"critic"};
  addMessage(conv.id,"user",prompt,{runId});
  const execute=async args => {
    const {result,images}=await withTaskUsageContext(runId,()=>executeTool("view_image",{path:source.path,...args},ctx));
    assert.deepEqual(images,[]);
    addMessage(conv.id,"tool",JSON.stringify(result),{runId,name:"view_image"});
    return result;
  };
  const passed=async ()=>(await sceneChecks(listMessages(conv.id),null,runId,tmp.path)).find(c=>c.checkId==="scene-fidelity")?.passed;
  const first=await execute({scene_extract:"exterior"});
  assert.equal(first.features.sha256,first.source.sha256);
  const cached=await execute({scene_extract:"photo"});
  assert.equal(cached.pinned,true);
  assert.deepEqual(cached.reviewer,first.reviewer);
  assert.deepEqual(cached.features,first.features);
  assert.equal(critic.requests.filter(b=>b.messages).length,1);
  assert.equal(await passed(),false);
  const good=await execute({compare_with:render.path});
  assert.equal(good.critique.preservation.passed,true);
  assert.equal(await passed(),true);
  candidate={...observed,lost:["four panes"],box:[.33,.14,.56,.45]};
  const missing=await execute({compare_with:render.path});
  assert.equal(missing.critique.passed,false);
  assert.match(missing.critique.fix,/horizontal shift.*lost details/);
  assert.equal(await passed(),false);
  candidate=observed;
  const wrong=await execute({compare_with:"revision.png"});
  assert.equal(wrong.critique.passed,false);
  assert.match(wrong.critique.fix,/dominant color/);
  assert.equal(wrong.critique.preservation.previousSha256, good.render.sha256);
  await write(render.path,"yellow");
  const calls=critic.requests.filter(b=>b.messages).length;
  const stale=await execute({compare_with:"revision.png"});
  assert.equal(stale.critique.passed,false);
  assert.match(stale.critique.fix,/Restore.*render.png/);
  assert.equal(critic.requests.filter(b=>b.messages).length,calls);
  for (const body of critic.requests.filter(b => b.messages)) {
    assert.ok(!body.tools?.length);
    assert.doesNotMatch(JSON.stringify(body),/photo\.png|revision\.png|rozmístění/);
    const n=body.messages.at(-1).content.filter(p=>p.type==="image_url").length;
    assert.equal(n,JSON.stringify(body).includes(extractionPrompt.slice(0,32)) ? 1 : 2);
  }
});
