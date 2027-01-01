import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync as read,writeFileSync as write,mkdtempSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {execFileSync} from "node:child_process";
import {removeTreeSync} from "../lib/platform/removeTree.ts";
import {sceneSkill} from "../lib/tools/sceneSkills.ts";
import {BUILD_INPUTS} from "../scripts/release-stamp.mjs";
import {assess,applyReview,parseDraft,planPhoto,reviewPhoto,reviewBudget} from "../skills/relay-blender/photo_workflow.mjs";
import {createHash} from "node:crypto";

test("the approved Blender helper is bundled with its fixed modules",()=>{
 const bundle=read("scripts/bundle.mjs","utf8");
 const stage=read("scripts/release.mjs","utf8");
 for(const file of ["PHOTO.md","photo.mjs","photo_build.py","photo_shapes.py","photo_space.py","photo_context.py","photo_workflow.mjs","photo_fit.py","photo_measure.py","photo_vision.py","photo_stereo.py","photo_segments.py","photo_depth.py","photo_evidence.mjs","photo_depth_pose.py","photo_room_fit.py","photo_object_fit.py","photo_occlusion.py","photo_preflight.py"]){
  const found=sceneSkill("relay-blender",file);
  assert.ok(found.content.length>100);
  assert.ok(bundle.includes(JSON.stringify(file)));
  assert.ok(stage.includes(JSON.stringify(file)));
  assert.match("skills/relay-blender/"+file,BUILD_INPUTS);
  assert.throws(()=>sceneSkill("relay-blender","../"+file));
 }
 assert.throws(()=>sceneSkill("relay-blender","photo-runtime.cjs"));
 assert.ok(bundle.includes("await bundlePhoto("));
 for(const module of ["bundle-photo.mjs","photo-loader.cjs","photo-model.mjs","photo-session.mjs","photo-runtime.mjs","photo-pipeline.mjs","photo-vision.mjs","photo-proposals.mjs"]){
   assert.match("scripts/"+module,BUILD_INPUTS);
 }
});

test("photo planner accepts only data and retries a malformed draft once",async()=>{
 let calls=0;
 const model=async()=>++calls===1?"invalid":'{"parts":[{"id":"a","ref":"wall-1"}]}';
 const before=await planPhoto({objects:[]},model);
 assert.equal(calls,2);
 for(const id of ["../out","a.py","a b",""]){
   assert.throws(()=>parseDraft(JSON.stringify({parts:[{id}]})));
 }
 assert.throws(()=>parseDraft('{"parts":[{"id":"a"},{"id":"a"}]}'));
 assert.throws(()=>applyReview(before,'{"issues":[],"changes":[{"id":"a","ref":"other-2"}]}'));
 const after=applyReview(before,'{"issues":["gap"],"changes":[{"id":"a","color":"#fedcba"},{"id":"b","parent":"a"}]}');
 assert.equal(after.draft.parts[0].ref,"wall-1");
 assert.equal(before.parts.length,1);
 assert.equal(before.parts[0].color,undefined);
 assert.equal(after.draft.parts.length,2);
});

function record(values,errors=0){
 return {geometry:{warnings:Array(errors).fill({})},alignment:{source:"original",mean:values.reduce((a,b)=>a+b)/values.length,
  rows:values.map((iou,id)=>({id,iou}))}};
}
test("unchanged evidence is not progress, and correcting a contact can trade a small box error",()=>{
 const pair=(values,count)=>{
  const view=record(values);
  view.alignment.physical={issueCount:count};
  view.alignment.pixels={colorError:.12,edgeError:.08};
  return view;
 };
 const a=pair([.52,.62],1);
 assert.equal(assess(a,pair([.52,.62],1)).accept,false);
 assert.equal(assess(a,pair([.46,.67],0)).accept,true);
 assert.equal(assess(a,pair([0,.98],0)).accept,false);
 assert.equal(assess(a,pair([.88,.97],2)).accept,false);
});
test("a repaired surface can move another well-aligned part but cannot erase one",()=>{
 const broken=record([0,.92,.6],1);
 assert.equal(assess(broken,record([.75,.71,.67])).accept,true);
 assert.equal(assess(broken,record([.75,.71,.67],1)).accept,false);
 assert.equal(assess(broken,record([.95,.49,.8])).accept,false);
 assert.equal(assess(broken,record([.95,.95,0])).accept,false);
 assert.equal(assess(broken,record([.95,.95,.8],2)).accept,false);
 assert.equal(assess(broken,record([0,.8,.55])).accept,false);
 assert.throws(()=>assess(broken,record([.85,.85])));
 const changed=record([.85,.85,.85]); changed.alignment.source="other";
 assert.throws(()=>assess(broken,changed));
 const split=record([.91,.99,.96]); split.geometry.jointWarnings=[{parts:["side","back"]}];
 assert.equal(assess(record([.8,.85,.87]),split).accept,false);
});

test("the foreground budget reserves time for final rendering and limits optional calls and builds",()=>{
 const first=reviewBudget(580000,220000,25000,18000,2880,90000);
 assert.ok(first.start);
 assert.ok(first.respondBy+25000<first.compileBy);
 assert.ok(first.compileBy<=508000);
 assert.equal(reviewBudget(580000,450000,25000,18000,2880,90000).start,false);
 assert.equal(reviewBudget(Infinity,450000,25000,18000,2880,90000).respondBy,Infinity);
});

test("review keeps the original as the only target and receives remaining seams and pixel diagnostics",async()=>{
 const files=["preview.png","orbit-plus.png","orbit-minus.png"];
 const pixels={colorError:.12,edgeError:.23,regions:[]};
 const draft={parts:[{id:"a",kind:"wood",depth:3}]};
 const build={warnings:[],jointWarnings:[{parts:["a","b"]}],residualWarnings:[],fit:{joints:1}};
 const result=await reviewPhoto({objects:[]},draft,build,{rows:[],pixels},async (label,prompt,images)=>{
  assert.equal(label,"review1");
  assert.deepEqual(images,files);
  assert.match(prompt,/ONLY image 1/);
  const info=JSON.parse(prompt.split("\n").at(-1));
  assert.deepEqual(info.possibleGaps,[]);
  assert.deepEqual(info.pixels,pixels);
  assert.equal(info.fit.joints,1);
  return '{"changes":[],"issues":[]}';
 },files,1);
 assert.deepEqual(result.draft,draft);
});

test("better inventory scores cannot conceal a substantial loss of photo fidelity or a new seam",()=>{
 const a=record([.6]), b=record([.95]);
 a.alignment.pixels={edgeError:.2,colorError:.05};
 assert.throws(()=>assess(a,b),/pixel/);
 b.alignment.pixels={edgeError:.2,colorError:.09};
 assert.equal(assess(a,b).accept,false);
 b.alignment.pixels={edgeError:.38,colorError:.04};
 assert.equal(assess(a,b).accept,false);
 b.alignment.pixels={edgeError:.18,colorError:.04};
 b.geometry.jointWarnings=[{parts:["a","b"]}];
 b.geometry.residualWarnings=[];
 assert.equal(assess(a,b).accept,true);
 b.geometry.residualWarnings=b.geometry.jointWarnings;
 assert.equal(assess(a,b).accept,false);
});

test("Blender reopens a perspective photo draft, flags malformed geometry and measures occlusion",{
 skip:!process.env.RELAY_TEST_BLENDER,
},t=>{
 const folder=mkdtempSync(join(tmpdir(),"photo-geometry-"));
 t.after(()=>removeTreeSync(folder,{force:true,maxRetries:4}));
 const builder=sceneSkill("relay-blender","photo_build.py").helperPath;
 const run=mode=>execFileSync(process.env.RELAY_TEST_BLENDER,["--background","--factory-startup","--disable-autoexec",
   "--python-exit-code","1","--python",builder,"--",mode,folder,"640"],{timeout:120000,windowsHide:true,stdio:"pipe"});
 const obj=(id,box)=>({id,box,color:"#816144"});
 const save=(file,data)=>write(join(folder,file+".json"),JSON.stringify(data));
 const get=file=>JSON.parse(read(join(folder,file+".json")));
 save("features",{sha256:"a".repeat(64),width:640,height:480,
  objects:[obj("s",[.2,.25,.8,.65]),obj("f",[.35,.35,.45,.5]),obj("b",[.5,.4,.6,.5])]});
 save("draft",{fov:51,horizon:560,parts:[
  {id:"wall",kind:"wood",ref:"s",depth:[6,8,0]},
  {id:"light",kind:"window",ref:"f",parent:"wall"},
  {id:"behind",kind:"solid",ref:"b",depth:13},
  {id:"x",kind:"wood",p:[[30,5],[120,90],[30,90],[120,5]],depth:4},
  {id:"missing",kind:"solid",ref:"s",parent:"elsewhere"},
  {id:"adjacent",kind:"wood",p:[800,250,900,650],depth:8},
  {id:"floating",kind:"wood",p:[100,250,200,650],depth:10},
 ]});
 run("build");
 assert.deepEqual(get("geometry").warnings.map(w=>w.index),[3,4]);
 const gaps=get("geometry").jointWarnings;
 assert.equal(gaps.length,1);
 assert.deepEqual(gaps[0].parts,["wall","floating"]);
 assert.equal(gaps[0].depthDifferenceM,4);
 assert.deepEqual(get("geometry").residualWarnings,[]);
 assert.ok(get("geometry").fit.afterMaxM<.01);
 run("preview");
 const check=get("alignment");
 assert.ok(check.rows[0].iou>.89);
 assert.ok(check.rows[1].iou>.89);
 assert.equal(check.rows[2].projected,null);
 assert.equal(check.rows[2].iou,0);
 assert.equal(get("geometry").blend,get("preview").blend);
 assert.deepEqual(get("preview").resolution,[960,720]);
 const views=get("preview").views;
 assert.deepEqual(views.map(view=>view.degrees),[12,-12]);
 const digest=file=>createHash("sha256").update(read(join(folder,file))).digest("hex");
 assert.equal(get("geometry").blend,digest("Scene.blend"));
 assert.equal(new Set([get("preview").file,...views.map(v=>v.file)]).size,3);
 for(const view of views)assert.equal(view.file,digest(view.name));
 assert.throws(()=>run("build"));
 save("draft",{parts:[]});
 assert.throws(()=>run("final"));
});
