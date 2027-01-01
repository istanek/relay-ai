import test from "node:test";
import assert from "node:assert/strict";
import {assess} from "../skills/relay-blender/photo_workflow.mjs";
import {revise,isolate,selection} from "../scripts/photo-revisions.mjs";

function scene(parts,scores,index=0){
 const rows=parts.filter(p=>p.ref).map(({ref},i)=>({id:ref,iou:scores[i]}));
 const mean=rows.reduce((s,t)=>s+t.iou,0)/rows.length;
 return {index,draft:{parts},geometry:{warnings:[],parts:Object.fromEntries(parts.map(p=>[p.id,true]))},
  alignment:{source:"original",rows,mean,physical:{issueCount:0,issues:[]},pixels:{colorError:.26,edgeError:.12}},
  renders:["a","b","c"],compileMs:50,previewMs:100};
}
const features={type:"photo",objects:[]};

test("a loss follows all changed ancestors across unchanged supports without rolling back unrelated siblings",()=>{
 for(let i=0;i<36;i++){
  const id=j=>"Object_"+(i+1)*79+"-"+j,ref=j=>"Observation_"+i+"-"+j;
  const parts=[{id:id(0)},{id:id(1),parent:id(0)},{id:id(2),on:id(1),ref:ref(1)},
   {id:id(3),on:id(1)},{id:id(4),ref:ref(2)}];
  const before=scene(parts,[.74,.44]),after=structuredClone(before);
  const items=after.draft.parts;
  const changedParent=i%2===0;
  if(changedParent)items[0].depth=4;
  items[2].depth=3;
  items[3].depth=3.1;
  items[4].depth=5;
  after.alignment.rows[0].iou=.1;
  const recovery=isolate(before,after,assess(before,after));
  assert.deepEqual(recovery.draft.parts[2],parts[2]);
  assert.deepEqual(recovery.draft.parts[0],parts[0]);
  assert.equal(recovery.draft.parts[4].depth,5);
  assert.equal(recovery.draft.parts[3].depth,changedParent?undefined:3.1);
  assert.equal(items[2].depth,3);
 }
});

test("changes affecting one prototype, additions and new collisions roll back as groups",()=>{
 const base=scene([{id:"a"},{id:"b",like:"a"},{id:"c"},{id:"d",ref:"item"}],[.6]);
 const after=structuredClone(base);
 for(const part of after.draft.parts)part.color="#cccccc";
 after.draft.parts.push({id:"e",on:"c"});
 after.alignment.physical={issueCount:1,issues:["b and c may intersect"]};
 const r=isolate(base,after,assess(base,after));
 assert.deepEqual(r.kept,["d"]);
 assert.deepEqual(r.draft.parts.map(p=>p.id),["a","b","c","d"]);
 assert.deepEqual(r.draft.parts.slice(0,3),base.draft.parts.slice(0,3));
});

test("lost visibility identifies the moved blocker even when room faces have no part ID",()=>{
 const a=scene([{id:"oak"},{id:"other",ref:"table"}],[.55]),b=structuredClone(a);
 for(const p of b.draft.parts)p.depth=2.8;
 a.geometry.parts={oak:"P001.",other:"P002."};
 b.geometry.parts={oak:"P002.",other:"P001."};
 a.geometry.refs=b.geometry.refs={boundary:["Room.front."]};
 a.visibility={width:4,height:3,labels:["Room.front.","P002."],cells:[0,0,0,0,0,0,0,0,0,0,1,1]};
 b.visibility={width:4,height:3,labels:["P001.","P002.","Room.front."],cells:[1,1,1,1,1,1,1,1,2,2,0,0]};
 const why={reasons:["Lost alignment of boundary"]};
 const choice=isolate(a,b,why);
 assert.deepEqual(choice.reverted,["oak"]);
 assert.deepEqual(choice.kept,["other"]);
 assert.deepEqual(choice.covered,[{ref:"boundary",id:"oak",cells:8,lost:8}]);
 b.visibility.cells.fill(2,1,8);
 assert.equal(isolate(a,b,why),null);
});
test("previous first hits explain newly exposed geometry only outside the observation",()=>{
 for(const [width,height] of [[12,8],[8,12],[10,10]])for(let side=0;side<4;side++){
  const ref="item"+width+side,wall="fixed"+side,blocker="moved"+width;
  const a=scene([{id:wall,ref},{id:blocker},{id:"independent"}],[.8]);
  const b=structuredClone(a);
  b.draft.parts[1].depth=8;
  b.draft.parts[2].depth=2;
  a.geometry.parts={[wall]:"P005.",[blocker]:"P004."};
  b.geometry.parts={[wall]:"P004.",[blocker]:"P005."};
  a.geometry.refs={[ref]:["P005."]};
  b.geometry.refs={[ref]:["P004."]};
  const cells=Array.from({length:width*height},(_,i)=>{
   const x=i%width,y=Math.floor(i/width);
   return Number([x<2,y<2,x>=width-2,y>=height-2][side]);
  });
  a.visibility={width,height,cells,labels:["P005.","P004."]};
  b.visibility={...a.visibility,cells:cells.map(()=>1)};
  const box=[0,0,1,1];
  a.alignment.rows[0].box=box;
  const loss={reasons:["Lost alignment of "+ref]};
  assert.equal(isolate(a,b,loss),null);
  box[side]+=(side<2?2:-2)/(side%2?height:width);
  const choice=isolate(a,b,loss);
  assert.deepEqual(choice.reverted,[blocker]);
  assert.deepEqual(choice.kept,["independent"]);
  const n=2*(side%2?width:height);
  assert.deepEqual(choice.covered,[{ref,id:blocker,cells:n,revealed:n}]);
  assert.equal(isolate(a,b,{reasons:[]}),null);
 }
});

test("unchanged warning counts cannot conceal a lost part, support, or new intersection",()=>{
 const a=scene([{id:"a"},{id:"b",on:"a"},{id:"c",ref:"r"}],[.65]);
 a.geometry.room={placements:{b:{on:"a"}}};
 a.alignment.physical={issueCount:1,issues:["old issue"]};
 const b=structuredClone(a);
 b.alignment.pixels.colorError=.19;
 delete b.geometry.parts.a;
 b.geometry.room.placements.b.on=null;
 b.alignment.physical.issues=["b and c may intersect"];
 assert.deepEqual(assess(a,b).reasons,["Lost part a","Lost support for b","New physical issue"]);
});

test("only a fully re-rendered partial proposal may survive the ordinary checks",async()=>{
 for(const passes of [true,false]){
  const initial=scene([{id:"x",ref:"f"},{id:"y",ref:"g"}],[.7,.45]);
  const calls=[];
  const run=await revise({initial,features,deadline:Infinity,width:960,rounds:8,modelMs:0,
   ask:async(label,prompt,images,deadline,info)=>{
    assert.equal(info.round,Number(label.slice(6)));
    return JSON.stringify({issues:[],changes:label==="review1"?[{id:"x",depth:4},{id:"y",depth:6}]:[]});
   },
   compile:async(draft,index)=>{
    calls.push(index);
    if(index===1)return scene(draft.parts,[.1,.9],index);
    assert.deepEqual(draft.parts,[initial.draft.parts[0],{id:"y",ref:"g",depth:6}]);
    return scene(draft.parts,[passes ? .7 : .1,.9],index);
   }});
  assert.deepEqual(calls,[1,"1-partial"]);
  assert.equal(run.best.index,passes?"1-partial":0);
  assert.equal(run.history[0].full.accept,false);
  assert.equal(run.history[0].accept,passes);
  assert.equal(run.optimization.stopReason,"no edits");
 }
});

test("a second revealed conflict shrinks the same proposal without a new model answer",async()=>{
 const parts=["a","b","c","d"].map(id=>({id,ref:id}));
 const initial=scene(parts,[.75,.6,.7,.4]);
 for(const pass of [true,false]){
  let requests=0;
  const calls=[];
  const run=await revise({initial,features,deadline:Infinity,width:960,rounds:1,modelMs:0,
   ask:async()=>{
    requests++;
    return JSON.stringify({issues:[],changes:parts.map(({id})=>({id,depth:2}))});
   },
   compile:async(draft,index)=>{
    calls.push(draft.parts.filter(p=>p.depth).map(p=>p.id));
    const scores=[[.1,.64,.7,.8],[.75,.12,.7,.8],[.75,.6,pass ? .7 : .1,.8]];
    return scene(draft.parts,scores[calls.length-1],index);
   }});
  assert.equal(requests,1);
  assert.deepEqual(calls,[["a","b","c","d"],["b","c","d"],["c","d"]]);
  const [record]=run.history;
  assert.equal(record.partial.accept,false);
  assert.deepEqual(record.partial.edits.reverted,["a"]);
  assert.deepEqual(record.edits.reverted,["a","b"]);
  assert.equal(record.selected,pass?"v1-partial-retry":"v0");
  assert.equal(record.accept,pass);
 }
 assert.ok(selection.test("v11-partial-retry-camera-objects-fit"));
 for(const name of ["v0-retry","v1-retry-partial","v1-partial-retry-retry"])assert.ok(!selection.test(name));
});

test("independent improvements can reach round 12, repeated proposals stop after two stalls",async()=>{
 for(const improve of [true,false]){
  const initial=scene([{id:"x",ref:"f"}],[.5]);
  let builds=0;
  const run=await revise({initial,features,deadline:Infinity,width:960,rounds:12,modelMs:0,
   ask:async label=>JSON.stringify({issues:[],changes:[{id:"x",depth:improve?Number(label.slice(6)):3}]}),
   compile:async(draft,i)=>{builds++;return scene(draft.parts,[improve ? .5+i*.02 : .22],i)}});
  assert.equal(run.history.length,improve?12:2);
  assert.equal(builds,improve?12:1);
  assert.equal(run.best.index,improve?12:0);
 }
 assert.ok(selection.test("v12-partial-camera-objects-soft-fit"));
 for(const bad of ["v13","v-1","v02","v2/partial","../v0","v1-objects-camera","v1-soft"])assert.ok(!selection.test(bad));
});

test("a truncated revision discards the entire response and asks for a smaller independent change",async()=>{
 const initial=scene([{id:"a",ref:"z"}],[.35]);
 const run=await revise({initial,features,deadline:Infinity,width:960,rounds:2,modelMs:0,
  ask:async(label,prompt)=>{
   if(label==="review1")throw Object.assign(Error("length"),{code:"INCOMPLETE_PHOTO_REVIEW"});
   assert.match(prompt,/at most 4 edits/);
   return JSON.stringify({issues:[],changes:[{id:"a",depth:2}]});
  },
  compile:async(draft,i)=>scene(draft.parts,[.8],i)});
 assert.equal(run.history[0].incomplete,true);
 assert.equal(run.best.index,2);
 assert.equal(initial.draft.parts[0].depth,undefined);
});
