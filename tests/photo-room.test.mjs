import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync as read, writeFileSync as write, mkdtempSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {execFileSync} from "node:child_process";
import {removeTreeSync} from "../lib/platform/removeTree.ts";
import {sceneSkill} from "../lib/tools/sceneSkills.ts";
import {pairPhoto,planPhoto,applyReview} from "../skills/relay-blender/photo_workflow.mjs";
import {dimensions,roomSpans} from "../skills/relay-blender/photo_inputs.mjs";

const chains=dimensions(Buffer.from(JSON.stringify({chains:[
 {id:"north",segmentsMm:[1500,1000,2500],totalMm:5000,probe:{objects:["private"]}},
 {id:"side",segmentsMm:[6250],totalMm:6250}
]})));
test("one room envelope can accompany part edits without exposing measured dimensions",()=>{
 const seed={room:{width:"west",length:5,wall:"#ee0011"},parts:[{id:"seat",ref:"item"}]};
 const room={wall:"#123123",width:15,length:17,floor:"#888888",hidden:"x"};
 const part={id:"seat",depth:3};
 const review=(changes,global)=>applyReview(seed,JSON.stringify({issues:[],changes,room:global})).draft;
 const next=review([part,{room}]);
 assert.deepEqual(next,review([part],room));
 assert.deepEqual(next.room,{...seed.room,wall:room.wall,floor:room.floor});
 assert.equal(next.parts[0].depth,3);
 assert.equal(seed.room.wall,"#ee0011");
 assert.throws(()=>review([{room}],room),/Multiple room patches/);
 assert.throws(()=>review([{room},{room}]),/Multiple room patches/);
 for(const bad of [{room,depth:2},{room:[]},{wall:"#ffeeaa"}]){
   assert.throws(()=>review([bad]),/unique short ASCII id/);
 }
});

const features={sha256:"f".repeat(64),type:"interior",width:800,height:500,
 inputs:{chains,images:["alternate","floor plan"]},
 objects:[{id:"seat",box:[.22,.44,.38,.82]},{id:"print",box:[.56,.23,.63,.36]},
          {id:"light",box:[.33,0,.62,.18]},{id:"other",box:[.65,.45,.82,.83]},
          {id:"floor",box:[0,.75,1,1]}]};

test("interior planner gets measurements and auxiliary image roles without prior geometry",async()=>{
 let prompt;
 const scene=await planPhoto(features,async(_,q)=>{
  prompt=q;
  return JSON.stringify({room:{width:"north",length:"side"},parts:[{id:"a",ref:"seat",kind:"chair"}]});
 });
 assert.match(prompt,/north/);
 assert.match(prompt,/6250/);
 assert.match(prompt,/floor plan/);
 assert.doesNotMatch(prompt,/private|probe/);
 const revised=applyReview(scene,JSON.stringify({issues:[],changes:[],room:{distance:4,width:7}}));
 assert.equal(revised.draft.room.width,"north");
 assert.equal(revised.draft.room.distance,4);
 assert.equal(scene.room.distance,undefined);
});

test("camera matching only binds existing mesh names to unique existing observations",async()=>{
 const names=["Frame","Frame.002","Shade","Stool","Other"];
 const ask=async()=>JSON.stringify({pairs:[
  {id:"seat",names:["Stool"],box:[0,0,1,1]},
  {id:"print",names:["Frame"]},{id:"other",names:["Stool"]},
  {id:"light",names:["Shade"]},{id:"oops",names:["Other"]},{id:"other",names:["Made up"]}
 ]});
 assert.deepEqual(await pairPhoto(features,names,ask,"preview.png"),[
  {id:"seat",names:["Stool"]},{id:"print",names:["Frame","Frame.002"]},{id:"light",names:["Shade"]}
 ]);
 await assert.rejects(pairPhoto(features,["Stool"],ask,"preview.png"),/Insufficient/);
});

test("unknown dimensions or ambiguous axes trigger a bounded retry before construction",async()=>{
 const specified={...features,inputs:{...features.inputs,roomSpans:["north","side"]}};
 let attempts=0;
 const proposal=room=>JSON.stringify({room,parts:[{id:"armchair"}]});
 const result=await planPhoto(specified,async(_,q)=>{
  assert.match(q,/full inside wall spans/);
  return proposal(++attempts===1?{width:"imaginary",length:4}:{length:"north",width:"side"});
 });
 assert.equal(attempts,2);
 assert.equal(result.room.length,"north");
 await assert.rejects(planPhoto(specified,async()=>proposal({width:"side",length:"side"})),/ambiguous/);
 await assert.rejects(planPhoto(specified,async()=>proposal({})),/Missing room/);
});

const squareChains=dimensions(Buffer.from(JSON.stringify({chains:[
 {id:"west",segmentsMm:[1500,2700.5],totalMm:4200.5},
 {id:"south",segmentsMm:[4200.5],totalMm:4200.5}
]})));
const square={...features,inputs:{chains:squareChains,roomSpans:roomSpans("west, south","interior",squareChains)}};
const squareDraft={room:{width:"south",length:"west"},parts:[{id:"seat1",kind:"chair",ref:"seat",depth:3}]};

test("square rooms accept equal measured totals while still requiring distinct chain IDs",async()=>{
 assert.deepEqual(square.inputs.roomSpans,["west","south"]);
 for(const keys of ["west, west","west,unknown","west","","west,south,south"]){
  assert.throws(()=>roomSpans(keys,"interior",squareChains),/distinct/);
 }
 assert.throws(()=>roomSpans("west,south","exterior",squareChains),/distinct/);
 const proposal=async()=>JSON.stringify(squareDraft);
 assert.deepEqual((await planPhoto(square,proposal)).room,squareDraft.room);
 await assert.rejects(planPhoto(square,async()=>JSON.stringify({...squareDraft,room:{width:"west",length:"west"}})),/ambiguous/);
 await assert.rejects(planPhoto({...square,inputs:{...square.inputs,roomSpans:["west","west"]}},proposal),/ambiguous/);
});

test("Blender preserves both named axes of a square room even in reversed chain order",{
 skip:!process.env.RELAY_TEST_BLENDER,
},t=>{
 const folder=mkdtempSync(join(tmpdir(),"photo-square-"));
 t.after(()=>removeTreeSync(folder,{force:true,maxRetries:4}));
 for(const [file,x] of Object.entries({draft:squareDraft,features:square}))write(join(folder,file+".json"),JSON.stringify(x));
 const builder=sceneSkill("relay-blender","photo_build.py").helperPath;
 execFileSync(process.env.RELAY_TEST_BLENDER,["--background","--factory-startup","--disable-autoexec",
  "--python-exit-code","1","--python",builder,"--","build",folder,"800"],{timeout:120000,windowsHide:true,stdio:"pipe"});
 const g=JSON.parse(read(join(folder,"geometry.json")));
 assert.deepEqual(g.warnings,[]);
 assert.deepEqual(g.room.fromChains,squareDraft.room);
 assert.deepEqual(g.room.spanBinding,{});
 for(const axis of ["width","length"])assert.ok(Math.abs(g.room[axis]-4.2005)<1e-6);
});

test("packaged photo helpers include the reusable room, furniture and PDF modules",()=>{
 for(const file of ["photo_furniture.py","photo_decor.py","photo_room.py","photo_inputs.mjs","photo_room_audit.py","photo_spacing.py"]){
  assert.ok(sceneSkill("relay-blender",file).content.length>100);
  for(const script of ["bundle","release"])assert.ok(read("scripts/"+script+".mjs","utf8").includes(JSON.stringify(file)));
 }
 assert.ok(read("scripts/bundle.mjs","utf8").includes("pdf.worker.mjs"));
});

test("Blender places repeated seats, wall decoration, supported objects and lights from dimensions",{
 skip:!process.env.RELAY_TEST_BLENDER,
},t=>{
 const folder=mkdtempSync(join(tmpdir(),"photo-room-"));
 t.after(()=>removeTreeSync(folder,{force:true,maxRetries:4}));
 const draft={eye:1.55,horizon:510,fov:66,room:{width:"north",length:"side",height:2.9,cameraX:2.4,distance:4.7,floorRef:"floor"},
  parts:[
   {id:"seat1",kind:"chair",ref:"seat",depth:3,facing:"away",color:"#764321",size:[.43,.52,.85],accent:"#345866"},
   {id:"seat2",kind:"chair",ref:"other",like:"seat1",facing:"left",depth:3},
   {id:"desk",kind:"dining_table",depth:3.85,p:[350,480,610,780],size:[1.36,.71,.74]},
   {id:"flowers",kind:"vase",on:"desk",p:[460,400,510,480],size:[.15,.15,.3]},
   {id:"print",kind:"art",mount:"back",ref:"print",size:[.3,.04,.45]},
   {id:"lamp",kind:"pendant",ref:"light",depth:3.5,size:[.64,.15,.77],watts:20},
   {id:"pane",kind:"window",p:[140,190,420,590],mount:"back",color:"#e5e0dc"},
   {id:"textile",kind:"drape",p:[110,175,170,645],mount:"back",size:[.42,.15,1.8],tied:true},
   {id:"shelf",kind:"wood",p:[635,490,810,507],mount:"back",thick:.04},
   {id:"ceramic",kind:"vase",p:[690,400,760,490],on:"shelf",size:[.16,.19,.25]},
   {id:"ledge",kind:"wood",p:[160,580,400,598],parent:"pane",thick:.035,offset:.12},
   {id:"pot",kind:"vase",p:[210,520,260,580],on:"ledge",size:[.15,.12,.19]},
  ]};
 // One axis was estimated from a crop. Both measured spans must take precedence.
 const specified={...features,inputs:{...features.inputs,roomSpans:["side","north"]}};
 draft.room.length=4.8;
 for(const [file,x] of Object.entries({draft,features:specified}))write(join(folder,file+".json"),JSON.stringify(x));
 const builder=sceneSkill("relay-blender","photo_build.py").helperPath;
 execFileSync(process.env.RELAY_TEST_BLENDER,["--background","--factory-startup","--disable-autoexec",
  "--python-exit-code","1","--python",builder,"--","build",folder,"800"],{timeout:120000,windowsHide:true,stdio:"pipe"});
 const g=JSON.parse(read(join(folder,"geometry.json")));
 assert.deepEqual(g.warnings,[]);
 assert.equal(g.room.width,5);
 assert.equal(g.room.length,6.25);
 assert.equal(g.room.spanBinding.length.applied,"side");
 assert.equal(g.room.spanBinding.length.proposed,4.8);
 const {seat1,seat2,desk,flowers,lamp}=g.room.placements;
 assert.deepEqual(seat2.size,[seat1.size[1],seat1.size[0],seat1.size[2]]);
 assert.ok(Math.abs((desk.center[2]+desk.size[2]/2)-(flowers.center[2]-flowers.size[2]/2))<.0001);
 assert.ok(Math.abs(lamp.center[2]+lamp.size[2]/2-(2.9-draft.eye))<.0001);
 assert.equal(g.refs.seat[0],"P001.");
 execFileSync(process.env.RELAY_TEST_BLENDER,["--background","--factory-startup","--disable-autoexec",
  "--python-exit-code","1","--python",builder,"--","preview",folder,"800"],{timeout:140000,windowsHide:true,stdio:"pipe"});
 const {physical,rows}=JSON.parse(read(join(folder,"alignment.json")));
 const ownership=JSON.parse(read(join(folder,"materials.json")));
 assert.equal(ownership.indices.length,256*256);
 assert.ok(ownership.indices.every(id=>Number.isInteger(id)&&id>=-1&&id<ownership.names.length));
 assert.ok(new Set(ownership.indices).size>3);
 const floor=rows.find(o=>o.id==="floor").projected;
 assert.ok(floor[1]>.5&&floor[1]<.99);
 // The left wall remains visible in the bottom-left corner. Use the actual intersection
 // with the last pixel-centre ray, not the viewport envelope used for the search.
 // A ray entering a recessed plank joint can reach the backing up to 40 mm
 // below the finished floor. Both limits use the exact camera and construction.
 const dx=gap=>draft.room.cameraX*((599.5/600)-draft.horizon/1000)/((draft.eye+gap)*1.6);
 assert.ok(floor[0]>=.5-dx(0)-1/960&&floor[0]<=.5-dx(.04)+1/960);
 assert.deepEqual(floor.slice(2),[1,1]);
 assert.deepEqual(physical.issues,[]);
 assert.equal(physical.measurements.width.chain,"north");
 assert.ok(Math.abs(physical.measurements.width.actualMm-5000)<.1);
 assert.ok(Math.abs(physical.measurements.length.actualMm-6250)<.1);
 assert.ok(g.room.shelves.shelf.bearing>=.19);
 assert.equal(physical.checkedPlacements,9);
});
