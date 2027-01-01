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
from photo_space import Space, iou
from photo_room import Room
from photo_build import world
from photo_preflight import preflight

def move(room,key,x,y):
    pos = room.placed[key]["center"]
    for obj in room.roots[key]:
        obj.location += Vector((x-pos[0],y-pos[1],0))
    pos[0:2] = [x,y]

def camera_box(room,key):
    bpy.context.view_layer.update()
    scene = bpy.context.scene
    points = [obj.matrix_world @ v.co for obj in room.roots[key] for v in obj.data.vertices]
    u,v,z = zip(*(world_to_camera_view(scene,scene.camera,p) for p in points))
    return [min(1.,max(0.,q)) for q in (min(u),1-max(v),max(u),1-min(v))]

def fixture(target,initial,portrait=False):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    w,h = (900,1500) if portrait else (1600,1200)
    scene.render.resolution_x,scene.render.resolution_y = w,h
    features = dict(type="interior",width=w,height=h,objects=[dict(id="o",box=[.42,.55,.57,.88])])
    part = dict(id="seat",kind="chair",facing="left",ref="o",size=[.52,.47,.91],depth=3.5)
    draft = dict(eye=1.42,fov=64,horizon=465,_objectFit=True,
                 room=dict(width=7.5,length=8.7,distance=7.4,cameraX=3.6),parts=[part])
    space = Space(draft,features)
    world(scene,space,draft)
    room = Room(draft,features,space)
    room.asset(part,"seat")
    move(room,"seat",*target)
    box = camera_box(room,"seat")
    features["objects"][0]["box"] = box
    if 0 in box or 1 in box:
        features["objects"][0]["clipped"] = True
    move(room,"seat",*initial)
    return room,draft,features

scores = []
for target,initial,portrait in [
    ((.3,4.),(2.7,2.7),False),   # initially beyond the image
    ((-.2,3.8),(-.33,6.),True),   # wrong depth, portrait
    ((-1.6,2.65),(-.9,4.),False), # partial left/bottom crop
    ((1.6,2.65),(.9,4.),False),
    ((0.,2.15),(.1,4.),False),   # feet outside frame
]:
    room,draft,features = fixture(target,initial,portrait)
    evidence = deepcopy((draft,features))
    before = deepcopy(room.placed["seat"])
    report = preflight(room,draft["parts"])
    assert report["adjusted"]==["seat"],report
    rec = report["observations"]["seat"]
    final = room.placed["seat"]
    actual = iou(camera_box(room,"seat"),rec["target"])
    assert actual>.97 and abs(rec["after"]["iou"]-actual)<.0001,rec
    assert rec["after"]["hits"]>=4 and rec["before"]["iou"]<.65
    assert final["center"][2]==before["center"][2]
    assert all(before[k]==final[k] for k in ("size","facing","on"))
    assert not preflight(room)["adjusted"]
    assert (draft,features)==evidence
    scores.append(actual)

for flag in ("pinned","measured","occluded","locked","owner","platform","low","ambiguous","collision","hidden","occludes"):
    room,draft,features = fixture((0.,4.),(1.7,3.))
    if flag=="owner":
        room.payloads["seat"] = [dict(on="seat")]
    elif flag=="platform":
        bpy.ops.mesh.primitive_cube_add(size=1,location=(1.7,3,room.floor-.02))
        bpy.context.object.scale = (.7,.7,.04)
        room.register_support("platform",[bpy.context.object])
        room.placed["seat"]["on"] = "platform"
    elif flag=="low":
        features["objects"][0]["confidence"] = .1
    elif flag=="ambiguous":
        draft["parts"].append(dict(id="other",ref="o"))
    elif flag=="collision":
        room.placed["obstacle"] = dict(kind="cabinet",center=[0,4,-.7],size=[1,1,1.4])
    elif flag=="hidden":
        bpy.ops.mesh.primitive_cube_add(size=1,location=(0,2,-.4))
        bpy.context.object.scale = (1,.2,2)
    elif flag=="occludes":
        bpy.ops.mesh.primitive_cube_add(size=1,location=(0,5,-.87))
        obj = bpy.context.object
        obj.scale = (.5,.2,1.1)
        room.roots["other"] = [obj]
        room.placed["other"] = dict(kind="cabinet",center=list(obj.location),size=list(obj.scale))
        room.space.by_id["other"] = dict(box=camera_box(room,"other"),measured=True)
        draft["parts"].append(dict(id="other",ref="other"))
    else:
        features["objects"][0][flag] = True
    evidence = deepcopy((draft,features,room.placed))
    prior = [tuple(o.location) for o in room.roots["seat"]]
    report = preflight(room,draft["parts"])
    assert not report["adjusted"] and (draft,features,room.placed)==evidence,report
    assert prior==[tuple(o.location) for o in room.roots["seat"]]
    if flag in ("collision","hidden","occludes"):
        reason = {"collision":"collision","hidden":"occluded","occludes":"hides-target"}[flag]
        assert report["observations"]["seat"]["reason"]==reason,report
    json.dumps(report,allow_nan=False)
print("PREFLIGHT="+json.dumps(scores,allow_nan=False))
`;

test("preflight uses actual projected geometry and refuses ambiguous, blocked or protected moves", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const scores = JSON.parse(run.stdout.match(/^PREFLIGHT=(.+)$/m)[1]);
  assert.equal(scores.length, 5);
  assert.ok(Math.min(...scores) > .97);
});
