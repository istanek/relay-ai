import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {join,resolve} from "node:path";
import {mkdtempSync,readFileSync as read} from "node:fs";
import {tmpdir} from "node:os";
import {removeTreeSync} from "../lib/platform/removeTree.ts";
import sharp from "sharp";
import {digest} from "../scripts/photo-model.mjs";
import {localVision,inspectPhoto,cues,estimatePose} from "../scripts/photo-vision.mjs";
import {assess} from "../skills/relay-blender/photo_workflow.mjs";

const blender=process.env.RELAY_TEST_BLENDER;
const home=process.env.RELAY_TEST_VISION;
const worker=resolve("skills/relay-blender/photo_build.py");

test("vision cannot be activated with a model-supplied path, disabled means no runtime",()=>{
 assert.throws(()=>localVision("ignored",worker,"./dir"),/mode/);
 assert.equal(localVision("ignored",worker,"off"),null);
 assert.equal(estimatePose(null,null,{accepted:false,reason:"Planar"},[]).accepted,false);
});
function candidate(mask,error){
 return {geometry:{warnings:[]},alignment:{source:"a",rows:[{id:"A",iou:.8}],mean:.8,
  pixels:{edgeError:.15,colorError:.08},
  vision:{masks:["a","b","c"].map(id=>({id,confidence:.85,iou:mask})),depth:{accepted:true,medianError:.024}},
  secondary:{source:"b",cutaway:[],pixels:{edgeError:.11,colorError:error}}}};
}
test("a better primary view cannot hide a missing view or a regression in the other one",()=>{
 const a=candidate(.71,.15),b=candidate(.74,.11);
 assert.equal(assess(a,b).accept,true);
 b.alignment.mean=.86;
 b.alignment.secondary.pixels.colorError=.184;
 assert.equal(assess(a,b).accept,false);
 b.alignment.secondary.pixels.colorError=.1;
 b.alignment.secondary.cutaway=["right"];
 assert.equal(assess(a,b).accept,false);
 b.alignment.secondary.cutaway=[];
 a.alignment.secondary.depth={accepted:true,medianError:.012};
 b.alignment.secondary.depth={accepted:true,medianError:.1};
 assert.deepEqual(assess(a,b).reasons,["Worse second view depth fit"]);
 b.alignment.secondary.depth={accepted:true,medianError:.012};
 assert.equal(assess(a,b).accept,true);
 b.alignment.secondary.source="different";
 assert.throws(()=>assess(a,b),/reference changed/);
 delete b.alignment.secondary;
 assert.equal(assess(a,b).accept,false);
});
test("mask and relative depth regressions each block a better mean",()=>{
 const a=candidate(.71,.15),b=candidate(.52,.11);
 assert.equal(assess(a,b).accept,false);
 const c=candidate(.83,.1);
 c.alignment.vision.depth.medianError=.2;
 assert.equal(assess(a,c).accept,false);
});
test("two flat frames produce bound depth evidence without inventing a stereo pose",
 {skip:!home||!blender},async t=>{
 const dir=mkdtempSync(join(tmpdir(),"photo-vision-"));
 t.after(()=>removeTreeSync(dir,{force:true,maxRetries:5}));
 const old=process.env.RELAY_PHOTO_VISION_HOME;
 process.env.RELAY_PHOTO_VISION_HOME=home;
 t.after(()=>{if(old)process.env.RELAY_PHOTO_VISION_HOME=old;else delete process.env.RELAY_PHOTO_VISION_HOME});
 const config=localVision(blender,worker,"required");
 const photo=await sharp({create:{width:480,height:320,channels:3,background:"#807450"}}).png().toBuffer();
 const f={sha256:digest(photo),objects:[],inputs:{alternate:digest(photo)}};
 await assert.rejects(inspectPhoto(config,dir,f,photo,Buffer.from("other")),/changed/);
 const analysis=await inspectPhoto(config,dir,f,photo,photo);
 assert.equal(analysis.stereo.accepted,false);
 assert.equal(cues(analysis).stereo,0);
 for(const [name,hash] of Object.entries(analysis.maps))assert.equal(digest(read(join(dir,name))),hash);
});

test("alternate camera transform and staggered surface edges survive rebuilding in Blender",
 {skip:!blender},()=>{
 const checks=`import sys
sys.dont_write_bytecode=True
sys.path.insert(0,sys.argv[-1])
import bpy,numpy as np
from mathutils import Vector
import photo_shapes,photo_measure
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene
sc.camera=bpy.data.objects.new("First",bpy.data.cameras.new("First"))
sc.collection.objects.link(sc.camera)
fit=dict(accepted=True,matrixWorld=np.eye(4).tolist(),lensFov=70)
alt=photo_measure.install_camera(sc,fit)
assert sc.camera is not alt and abs(alt.data.lens-25.70666)<.01
try:photo_measure.install_camera(sc,dict(fit,matrixWorld=np.zeros((4,4)).tolist()))
except ValueError:pass
else:raise AssertionError("Invalid pose accepted")
photo_shapes.build("wood","Panel",[(-2,3,1),(2,3,1),(2,3,-1),(-2,3,-1)],"#785638",.1,dict(count=4,cols=3))
bpy.context.view_layer.update()
for x in (-1.84,1.84):
 for z in (-.75,-.25,.25,.75):
  hit=sc.ray_cast(bpy.context.evaluated_depsgraph_get(),Vector((x,0,z)),Vector((0,1,0)))
  assert hit[0] and "Plank" in hit[4].name, (x,z,hit)
`;
 const p=spawnSync(blender,["--background","--factory-startup","--disable-autoexec","--python-exit-code","1",
  "--python-expr",checks,"--",resolve("skills/relay-blender")],{timeout:80000,windowsHide:true,encoding:"utf8"});
 assert.equal(p.status,0,p.stdout+p.stderr);
});
