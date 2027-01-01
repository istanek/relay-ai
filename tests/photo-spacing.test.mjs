import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const checks = `import bpy, json, math, sys
from mathutils import Vector
sys.dont_write_bytecode = True
sys.path.insert(0,sys.argv[-1])
from photo_space import Space
from photo_room import Room
from photo_spacing import resolve_spacing
from photo_room_audit import audit

draft = dict(eye=1.45,fov=60,room=dict(width=5,length=7,distance=6,floorKind="solid"))
features = dict(width=1280,height=960,objects=[])
space = Space(draft,features)
room = Room(draft,features,space)

def place(name,x,y,kind="chair",size=(.46,.49,.9),on=None):
    u = 500+x/(space.unit*y)
    p = dict(id=name,kind=kind,facing="toward",size=list(size),depth=y,on=on,p=[u-40,300,u+40,999])
    room.asset(p,name)

# Sequential clearance pushes the second and third seats, but moving only
# the last would require 164 mm, over a quarter of its original width.
keys = ["seat0","seat1","seat2","seat3"]
for key,x in zip(keys,(0,.42,.84,1.24)):
    place(key,x,2.4)
before = [room.placed[k]["center"][0] for k in keys]
assert before[-2]+.468-before[-1] > .25*.46

# An actual platform mesh serves as independent evidence for the room audit.
bpy.ops.mesh.primitive_cube_add(size=1,location=(-.7,4.2,-.8))
platform = bpy.context.object
platform.name = "stage"
platform.dimensions = (1.8,1.25,.1)
room.platforms["stage"] = dict(center=[-.7,4.2,-.8],size=[1.8,1.25,.1])
place("raised",-.7,4.2,on="stage")
place("lamp",-.85,4.2,"floor_lamp",(.36,.36,1.64),on="stage")

# A chair with a dependent must remain anchored. Its neighbour can move.
place("fixed",.5,3.35)
place("next",.8,3.35)
place("decor",.5,3.35,"vase",(.1,.1,.24),on="fixed")
roots = room.roots
bpy.context.view_layer.update()
lamp = roots["lamp"][0]
light = lamp.children[0]
before_light = light.matrix_world.translation.copy()
data = dict(parts={k:k for k in [*room.placed,"stage"]},room=room.receipt)
assert audit(bpy.context.scene,data,features)["issueCount"] >= 3
count = resolve_spacing(room,roots)
bpy.context.view_layer.update()
assert count==6
for key,old,x in zip(keys,before,(-.041,.427,.895,1.363)):
    item = room.placed[key]
    assert math.isclose(item["spacing"]["originalCenter"][0],old)
    assert math.isclose(item["center"][0],x,abs_tol=1e-6)
    assert all(abs(o.matrix_world.translation.x-x)<1e-5 for o in roots[key])
assert "spacing" not in room.placed["fixed"] and "spacing" not in room.placed["decor"]
assert math.isclose(room.placed["next"]["center"][0],.968)
item = room.placed["lamp"]
shift = Vector(item["center"])-Vector(item["spacing"]["originalCenter"])
assert light.parent==lamp and 0<shift.length<=.85
assert (light.matrix_world.translation-before_light-shift).length<1e-5
assert all(abs(item["center"][i]-platform.location[i])+.18<=platform.dimensions[i]/2+1e-5 for i in (0,1))
assert resolve_spacing(room,roots)==0
report = audit(bpy.context.scene,data,features)
assert report["passed"], report["issues"]
print("SPACING="+json.dumps(report,allow_nan=False))
`;

test("room spacing distributes row corrections, protects supports and moves a lamp with its light", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const report = JSON.parse(run.stdout.match(/^SPACING=(.+)$/m)[1]);
  assert.deepEqual(report.issues, []);
});
