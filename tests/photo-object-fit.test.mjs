import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const checks = `import sys,json,bpy
from copy import deepcopy
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view
sys.dont_write_bytecode = True
sys.path.insert(0,sys.argv[-1])
import photo_furniture as furniture
from photo_space import Space, iou
from photo_room import Room
from photo_spacing import resolve_spacing
from photo_room_audit import audit
from photo_build import world

scene = bpy.context.scene
scene.render.resolution_x,scene.render.resolution_y = 1600,1200
chains = [dict(id="w",totalMm=7500),dict(id="l",totalMm=8700)]
features = dict(type="interior",width=1600,height=1200,objects=[],inputs=dict(chains=chains))
draft = dict(eye=1.42,fov=64,horizon=465,
             room=dict(width="w",length="l",distance=7.4,cameraX=3.6,floorKind="solid"),parts=[])
space = Space(draft,features)
world(scene,space,draft)

def box(objects):
    bpy.context.view_layer.update()
    points = [o.matrix_world @ p.co for o in objects for p in o.data.vertices]
    u,v,z = zip(*(world_to_camera_view(scene,scene.camera,p) for p in points))
    return [min(u),1-max(v),max(u),1-min(v)]

def item(name,kind,center,dims,face,proposal,depth,like=None):
    size = dims if face=="toward" else [dims[1],dims[0],dims[2]]
    at = Vector((*center,-space.eye+dims[2]/2))
    truth = furniture.build(kind,"truth"+name,at,size,"#805040",dict(facing=face))
    features["objects"].append(dict(id=name,box=box(truth),confidence=.93))
    part = dict(id=name,kind=kind,ref=name,size=proposal,facing="toward",depth=depth)
    if like:
        part["like"] = like
    draft["parts"].append(part)

item("a","chair",(-.81,4.35),[.52,.5,.92],"toward",[.46,.5,.83],4.8)
item("b","chair",(.12,4.35),[.52,.5,.92],"toward",[.46,.5,.83],4.8,"a")
item("side","cabinet",(1.34,5.25),[1.46,.43,1.8],"left",[1.45,.44,1.66],5.55)
item("table","dining_table",(-1.85,6.1),[1.2,.7,.75],"toward",[1.1,.7,.74],6.1)
draft["parts"].append(dict(id="bowl",kind="vase",on="table",size=[.1,.1,.2],p=[220,400,270,500]))
original = deepcopy((draft,features))
space = Space(draft,features)
assert Room(draft,features,space).fit_objects() is None
room = Room(dict(draft,_objectFit=True),features,space)
for part in draft["parts"]:
    room.asset(part,part["id"])
before = deepcopy(room.placed)
report = room.fit_objects()
assert report["adjusted"]==["a","b","side"],report
resolve_spacing(room,room.roots)
assert room.fit_objects()==report
assert (draft,features)==original and room.receipt["fromChains"]==dict(width="w",length="l")
assert room.placed["a"]["size"]==room.placed["b"]["size"]!=before["a"]["size"]
assert room.placed["side"]["facing"] in ("left","right")
for key in ("table","bowl"):
    assert room.placed[key]==before[key]
for key in report["adjusted"]:
    rec = room.placed[key]["objectFit"]
    score = iou(box(room.roots[key]),space.by_id[key]["box"])
    assert abs(rec["afterIoU"]-score)<.0001 and score>.90 and score>rec["beforeIoU"]+.20
    assert rec["originalSize"]==before[key]["size"] and all(.8<=n<=1.2 for n in rec["scale"])
data = dict(room=room.receipt,parts={k:k for k in room.placed})
physical = audit(scene,data,features)
assert physical["passed"],physical
print("OBJECT_FIT="+json.dumps(report,allow_nan=False))
`;

test("object fit preserves measured spans, repeated furniture and supported items while improving mesh projections", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const report = JSON.parse(run.stdout.match(/^OBJECT_FIT=(.+)$/m)[1]);
  assert.equal(report.considered, 3);
});
