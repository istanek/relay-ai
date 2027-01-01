import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

// Generate independent boxes from Blender's camera. The two objects straddle the
// horizon differently, so the extremal top vertices lie on different faces.
const checks = `import sys, json, math
import bpy
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view
sys.dont_write_bytecode = True
sys.path.insert(0,sys.argv[-1])
import photo_furniture
from photo_room import Room
from photo_space import Space, iou
from photo_build import world

scene = bpy.context.scene
scene.render.resolution_x, scene.render.resolution_y = 1600, 1200
features = dict(type="interior",width=1600,height=1200,objects=[])
draft = dict(eye=1.42,fov=64,horizon=465,
             room=dict(width=7.2,length=8.5,distance=7.4,cameraX=3.6,floorKind="solid"))
space = Space(draft,features)
room = Room(draft,features,space)
world(scene,space,draft)

def vertices(objects):
    bpy.context.view_layer.update()
    return [obj.matrix_world @ v.co for obj in objects for v in obj.data.vertices]

def project(points):
    u,v,z = zip(*(world_to_camera_view(scene,scene.camera,p) for p in points))
    return [min(u),1-max(v),max(u),1-min(v)]

def place(key,kind,x,y,depth,size,face):
    dims = size if face=="toward" else [size[1],size[0],size[2]]
    target = Vector((x,y,-space.eye+dims[2]/2))
    truth = photo_furniture.build(kind,"truth."+key,target,dims,"#a46e42",dict(facing=face))
    box = project(vertices(truth))
    space.by_id[key] = dict(id=key,box=box,confidence=.93)
    spec = dict(id=key,kind=kind,ref=key,size=size,facing=face,depth=depth)
    room.asset(spec,key)
    points = vertices([o for o in scene.objects if o.type=="MESH" and o.name.startswith(key+".")])
    receipt = room.receipt["placements"][key]
    fit = receipt["groundFit"]
    low, high = (Vector(f(axis) for axis in zip(*points)) for f in (min,max))
    center = (low+high)/2
    assert (center-Vector(receipt["center"])).length < .0001
    assert (high-low-Vector(dims)).length < .0001 and abs(low.z+space.eye) < .0001
    assert low.x>=room.left and high.x<=room.right and low.y>=room.near and high.y<=room.y
    assert fit["depthBeforeM"]==depth and abs(fit["depthAfterM"]-center.y)<.0001
    assert abs(center.y-y)<.2 and abs(center.y-depth)<=min(.85,.25*depth)+.0001
    # Undo the translation to recover the original planner placement.
    initial_x = (500*(box[0]+box[2])-500)*space.unit*depth
    shift = Vector((initial_x,depth,center.z))-center
    before = iou(box,project([p+shift for p in points]))
    after = iou(box,project(points))
    assert abs(before-fit["beforeIoU"])<.0001 and abs(after-fit["afterIoU"])<.0001
    assert after>.90 and after>before+.2
    return spec,box

spec,box = place("seat","chair",.73,4.25,5.10,[.49,.53,.92],"toward")
place("storage","cabinet",-.82,4.15,5.18,[1.1,.47,1.92],"left")
for key,override in [("edge",dict(box=[0,*box[1:]])), ("uncertain",dict(confidence=.3)),
                     ("hidden",dict(occluded=True)), ("partial",dict(box=[*box[:3],.69]))]:
    space.by_id[key] = dict(space.by_id["seat"],**override)
    room.asset(dict(spec,id=key,ref=key),key)
    item = room.placed[key]
    assert "groundFit" not in item and item["center"][1]==spec["depth"]
room.asset(dict(spec,id="mounted",mount="back"),"mounted")
assert "groundFit" not in room.placed["mounted"]
room.asset(dict(id="vase",kind="vase",ref="seat",on="storage",size=[.1,.1,.3]),"vase")
vase = room.placed["vase"]
assert "groundFit" not in vase and math.isclose(vase["center"][2]-.15,1.92-space.eye)
print("GROUND_FIT="+json.dumps(room.receipt,allow_nan=False))
`;

test("grounded furniture refines depth without resizing or moving clipped and supported assets", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const { placements } = JSON.parse(run.stdout.match(/^GROUND_FIT=(.+)$/m)[1]);
  assert.deepEqual(Object.keys(placements).filter(key => placements[key].groundFit), ["seat", "storage"]);
});
