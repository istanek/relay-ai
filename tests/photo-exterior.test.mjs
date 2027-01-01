import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {resolve} from "node:path";
import {readFileSync as read} from "node:fs";
import {sceneSkill} from "../lib/tools/sceneSkills.ts";
import {BUILD_INPUTS} from "../scripts/release-stamp.mjs";
import {planPhoto} from "../skills/relay-blender/photo_workflow.mjs";

test("the exterior compiler ships only registered modules and describes bay counts to the planner",async()=>{
 const bundle=read("scripts/bundle.mjs","utf8");
 const stage=read("scripts/release.mjs","utf8");
 for(const file of ["photo_exterior.py","photo_glazing.py","photo_envelope.py","photo_outdoors.py"]){
  const found=sceneSkill("relay-blender",file);
  assert.ok(found.content.length>100);
  assert.ok(bundle.includes(JSON.stringify(file)));
  assert.ok(stage.includes(JSON.stringify(file)));
  assert.match("skills/relay-blender/"+file,BUILD_INPUTS);
  assert.throws(()=>sceneSkill("relay-blender","../"+file));
 }
 const answer=JSON.stringify({parts:[{kind:"window",id:"a",layout:"bank",cols:4,rows:6}]});
 const result=await planPhoto({type:"exterior",width:800,height:640,objects:[]},async (_,prompt)=>{
  assert.match(prompt,/layout bank/);
  assert.match(prompt,/finish thatch/);
  assert.match(prompt,/finish water/);
  return answer;
 });
 assert.deepEqual(result,JSON.parse(answer));
});

const checks=String.raw`
import sys,bpy,copy
sys.dont_write_bytecode=True
sys.path.insert(0,sys.argv[-1])
from photo_exterior import prepare
from photo_build import world
from photo_space import Space
import photo_outdoors as out
f=dict(type="exterior",width=1200,height=960,objects=[
 dict(id="o1",kind="facade",material="brick",label="Library block"),
 dict(id="o2",kind="roof",material="vegetation",details=["thick thatched eaves"]),
 dict(id="o3",kind="window",box=[.2,.3,.3,.5],label="Arched window",details=["white curtains"]),
 dict(id="o4",kind="tree",details=["overhanging leafy tree"]),
 dict(id="o5",kind="tree",details=["bare branches without foliage"]),
 dict(id="o6",kind="water",material="water"),
 dict(id="o7",kind="terrain",label="lawn"),
 dict(id="o8",kind="decor",details=["upper cornice"]),
])
parts=[
 dict(id="q",kind="stone",ref="o1",p=[100,125,750,710],depth=[8,10,0]),
 dict(id="r",kind="tile",ref="o2",p=[100,0,750,125],depth=8,color="#907860"),
 dict(id="s",kind="tile",p=[750,0,860,125],depth=10,color="#907860"),
 dict(id="t",kind="window",parent="q",rows=4,cols=4,p=[130,135,710,697]),
 dict(id="u",kind="window",parent="q",ref="o3",rows=3,cols=2,p=[[200,330],[250,300],[300,330],[300,500],[200,500]]),
 dict(id="v",kind="window",parent="q",rows=2,cols=4,p=[173,235,210,295]),
 dict(id="w",kind="tree",ref="o4",p=[870,0,980,550],depth=14),
 dict(id="x",kind="tree",ref="o5",p=[0,0,100,500],depth=7),
 dict(id="y",kind="solid",ref="o6",p=[200,790,800,1000],depth="ground"),
 dict(id="z",kind="solid",ref="o7",p=[0,750,200,1000],depth="ground"),
 dict(id="fr",kind="solid",ref="o8",p=[110,140,740,200],parent="q"),
 dict(id="join",kind="tile",p=[[100,100],[500,480],[500,450],[320,490],[100,495]],depth=9),
 dict(id="guard",kind="tile",p=[[100,100],[500,480],[500,450],[320,490],[100,495]],depth=9,locked=True),
 dict(id="unknown",kind="tile",finish="/unsupported",p=[100,200,300,400],depth=8),
]
d=dict(parts=parts)
original=copy.deepcopy(d)
result,spec=prepare(d,f)
assert d==original and prepare(d,{**f,"type":"interior"})==(d,{})
assert spec["q"]["finish"]=="brick"
assert spec["r"]["finish"]==spec["s"]["finish"]=="thatch"
assert spec["t"]["grid"] and not spec["u"]["grid"] and not spec["v"]["grid"]
assert spec["u"]["arched"] and spec["u"]["curtains"] and len(result["parts"][4]["p"])==4
assert spec["w"]["leafy"] and spec["w"]["canopy"] and "x" not in spec
assert spec["y"]["finish"]=="water" and spec["z"]["finish"]=="grass"
assert "unknown" not in spec and "guard" not in spec and spec["join"]["uncrossed"]
assert spec["q"]["plinth"]
stacks=dict(parts=[dict(id="stack",kind="stone",ref="riser",p=[400,100,490,260],depth=9.4),
                   dict(id="roof",kind="tile",ref="o2",p=[300,305,700,460],depth=9)])
refs={**f,"objects":[*f["objects"],dict(id="riser",kind="chimney",material="brick")]}
attached,receipts=prepare(stacks,refs)
assert receipts["stack"]["roofContact"]=="roof" and attached["parts"][0]["depth"]==9
assert stacks["parts"][0]["p"]==[400,100,490,260]
stacks["parts"][0]["locked"]=True
assert "roofContact" not in prepare(stacks,refs)[1]["stack"]
stacks["parts"][0].update(locked=False,depth=25)
assert "roofContact" not in prepare(stacks,refs)[1]["stack"]
assert sorted(map(tuple,result["parts"][11]["p"]))==sorted(map(tuple,parts[11]["p"]))
for change in [dict(rows=64,cols=64),dict(layout="sash"),dict(locked=True)]:
 variant=copy.deepcopy(d)
 variant["parts"][3].update(change)
 assert not prepare(variant,f)[1]["t"]["grid"]
bpy.ops.wm.read_factory_settings(use_empty=True)
space=Space(result,f)
sc=bpy.context.scene
world(sc,space,d,exterior=True)
from mathutils import Vector
unit=[Vector((x,5,z)) for x,z in [(-1,1),(1,1),(1,-1.34),(-1,-1.4)]]
out.plinth("wall",unit,"#654321",.15,-1.6)
out.support("box",unit,"#654321",.09,-1.6)
assert any("Plinth" in m.name for m in bpy.data.objects)
assert any("Foot" in m.name for m in bpy.data.objects)
assert len(out.build("door",unit,"#666666",.08,{},dict(finish="double-door")))>2
from photo_build import grounded_volume
size,center=(.75,.3,.95),(-1,8,.35)
assert grounded_volume(space,dict(kind="tree"),center,size,dict(canopy=True))==(center,size)
low,s=grounded_volume(space,dict(kind="bush"),(-1,8,-1.5),size)
assert abs(low[2]-s[2]/2+space.eye)<1e-6
for p in result["parts"]:
 kind,xyz,size,color,options=space.geometry(p)
 if p["id"] in ("y","z","fr"):
  objs=out.build(p["id"],xyz,color,size,options,spec[p["id"]])
  assert objs and all(o.type=="MESH" for o in objs)
  if p["id"]=="y":
   assert any(n.type=="BUMP" for n in objs[0].data.materials[0].node_tree.nodes)
assert all(i.source!="FILE" or i.packed_file for i in bpy.data.images)
`;

test("semantic exteriors keep measured parts and distinguish a grid of windows from a single sash",{
 skip:!process.env.RELAY_TEST_BLENDER,
},()=>{
 const run=spawnSync(process.env.RELAY_TEST_BLENDER,["--background","--factory-startup","--disable-autoexec",
  "--python-exit-code","1","--python-expr",checks,"--",resolve("skills/relay-blender")],
 {timeout:90000,encoding:"utf8",windowsHide:true});
 if(run.error)throw run.error;
 assert.equal(run.status,0,run.stdout+run.stderr);
});
