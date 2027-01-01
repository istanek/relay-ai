import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdirSync,mkdtempSync,readFileSync as read,writeFileSync as write} from "node:fs";
import {removeTreeSync} from "../lib/platform/removeTree.ts";
import {digest} from "../scripts/photo-model.mjs";
import {rankEvidence,refineInitial,propose,promote} from "../scripts/photo-proposals.mjs";

const hash=value=>digest(JSON.stringify(value,null,2));
const features={sha256:digest("source"),type:"exterior",width:800,height:640,
 objects:[{id:"near",box:[0,.2,.3,.7]},{id:"back",box:[.4,0,.9,.9]}]};
const plan=id=>({parts:[{id,ref:"near"}]});
function scene(draft,value=.55,photo=.08,inventory=features){
 const geometry={draft:hash(draft),features:hash(inventory),blend:digest("blend"+value),warnings:[],parts:{},room:{}};
 const alignment={source:inventory.sha256,mean:value,physical:{issueCount:0,issues:[]},
  pixels:{colorError:photo,edgeError:photo},rows:inventory.objects.map(row=>({...row,iou:value}))};
 return {geometry,alignment,draft,compileMs:150,previewMs:10,preview:digest("preview")};
}
function options(t){
 const out=mkdtempSync(join(tmpdir(),"proposal-test-"));
 t.after(()=>removeTreeSync(out));
 const calls=[];
 return {features,out,calls,width:1440,deadline:Infinity,requested:2,
  async ask(label,instruction,images){
   calls.push([label,instruction,images]);
   return JSON.stringify(plan("opaque"+calls.length));
  },
  async compile(draft,index,stop,tones,{base}){
   const folder=join(base,"v"+index),renders=[join(folder,"preview.png")];
   mkdirSync(folder);
   write(renders[0],"preview");
   return {...scene(draft,.5+calls.length*.01),folder,renders};
  }};
}
test("each candidate uses fresh messages and the same observations, and promotion retains all originals",async t=>{
 const o=options(t);
 const {best,proposals}=await propose(o);
 assert.equal(proposals.selected,2);
 assert.deepEqual(o.calls.map(c=>c[0]),["plan0","proposal2-plan0"]);
 assert.ok(o.calls[1][1].endsWith(o.calls[0][1]));
 assert.ok(o.calls.every(([,s,images])=>!s.includes("opaque")&&!images&&s.includes(JSON.stringify(features.objects))));
 assert.deepEqual(proposals,JSON.parse(read(join(o.out,"proposals.json"))));
 const current=promote(best,o.out);
 assert.equal(current.index,0);
 assert.equal(current.draft.parts[0].id,"opaque2");
 assert.equal(current.renders[0],join(o.out,"v0","preview.png"));
 write(current.renders[0],"new");
 assert.equal(read(best.renders[0],"utf8"),"preview");
 assert.throws(()=>promote(best,o.out));
});
test("independent retry labels, a discarded build and deterministic ties",async t=>{
 const o=options(t),seen=[];
 o.ask=async label=>{
  seen.push(label);
  return label==="proposal2-plan0"?"{}":JSON.stringify(plan(label));
 };
 o.requested=3;
 o.compile=async draft=>{
  if(draft.parts[0].id==="plan0")throw Error("broken build");
  return scene(draft);
 };
 const {proposals:p}=await propose(o);
 assert.deepEqual(seen,["plan0","proposal2-plan0","proposal2-plan1","proposal3-plan0"]);
 assert.equal(p.candidates[0].error,"broken build");
 assert.equal(p.candidates[1].label,"proposal2-plan1");
 assert.equal(p.selected,2);
});
test("final reserve skips optional calls, and all failed attempts remain inspectable",async t=>{
 const o=options(t);
 const {proposals:p}=await propose({...o,deadline:Date.now()});
 assert.equal(p.selected,1);
 assert.ok(p.candidates[1].skipped);
 assert.equal(o.calls.length,1);
 const broken=options(t);
 await assert.rejects(propose({...broken,ask:async()=>""}),/No usable/);
 const saved=JSON.parse(read(join(broken.out,"proposals.json")));
 assert.equal(saved.selected,null);
 assert.ok(saved.candidates.every(c=>!c.valid&&c.error));
 for(const requested of [0,4,1.5,NaN])await assert.rejects(propose({...o,requested}),/Invalid proposal/);
});
test("lost observations, incorrect inputs and malformed measurements cannot win",()=>{
 const a=scene(plan("a"),.85,.45),b=scene(plan("b"),.72,.05);
 assert.ok(rankEvidence(features,b).score>rankEvidence(features,a).score);
 for(const mutate of [
  s=>s.alignment.rows.pop(),s=>s.alignment.rows[1].id="near",s=>s.alignment.rows[0].box=[],
  s=>s.alignment.pixels.edgeError=NaN,s=>s.geometry.draft="other",s=>s.geometry.features="stale",
  s=>s.alignment.secondary={source:"other"},s=>s.alignment.source="other"
 ]){
  const next=structuredClone(b);
  mutate(next);
  assert.throws(()=>rankEvidence(features,next));
 }
});
test("a registered camera survives a higher-scoring single view",async t=>{
 const o=options(t);
 o.features={...features,inputs:{alternate:digest("second")}};
 o.compile=async draft=>{
  const first=o.calls.length===1;
  const item=scene(draft,first ? .4 : .9,.1,o.features);
  if(first)item.alignment.secondary={source:o.features.inputs.alternate,cutaway:[],pixels:item.alignment.pixels};
  return item;
 };
 assert.equal((await propose(o)).proposals.selected,1);
});
test("accepted initial camera persists through preflight while a regressed placement is discarded",async t=>{
 const o=options(t),flags={},best=scene(plan("a"));
 o.compile=async (draft,index,stop,tones,opts)=>{
  assert.equal(opts.camera,true);
  const next=scene(draft,opts.check ? .84 : .68,opts.check ? .3 : .06);
  next.geometry.fit={camera:{accepted:true,method:"single-view"}};
  next.geometry.room.preflight={adjusted:["a"]};
  return next;
 };
 const updated=await refineInitial({...o,flags,best});
 assert.deepEqual(flags,{camera:true});
 assert.equal(updated.best.alignment.mean,.68);
 assert.deepEqual(updated.trials.map(t=>t.accept),[true,false]);
 assert.ok(updated.trials[1].reasons.some(r=>r.includes("color")));
});
test("architectural exteriors get only a guarded camera trial with a single view",async t=>{
 for(const stereo of [true,false]){
  const o=options(t),flags={},best=scene(plan("x")),called=[];
  o.compile=async (draft,index,stop,tones,opts)=>{
   called.push(opts.trial);
   const next=scene(draft,.85);
   next.geometry.fit={camera:{accepted:true}};
   return next;
  };
  await refineInitial({...o,flags,best,room:false,stereo});
  assert.deepEqual(called,stereo?[]:["camera"]);
  assert.deepEqual(flags,stereo?{}:{camera:true});
 }
});
test("a stereo registration prevents single-view calibration, unchanged or unbound proposals are rejected",async t=>{
 for(const unbound of [true,false]){
  const o=options(t),flags={},best=scene(plan("a"));
  let calls=0;
  o.compile=async (draft,index,stop,tones,opts)=>{
   calls++;
   assert.equal(opts.trial,"check");
   const next=scene(unbound?plan("other"):draft,.85);
   next.geometry.room.preflight={adjusted:unbound?["a"]:[]};
   return next;
  };
  const result=await refineInitial({...o,flags,best,stereo:true});
  assert.equal(calls,1);
  assert.deepEqual(flags,{});
  assert.equal(result.best,best);
  assert.match(result.trials[0].reasons[0],/Unverified/);
 }
});
