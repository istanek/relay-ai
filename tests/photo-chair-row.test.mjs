import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

// Three nominally 460 mm seats. The proposed row overlaps by 12 mm and 15 mm.
const proposed = [[-.448, 2.600], [0, 2.606], [.445, 2.594]];
const size = [.46, .49, .9];
const eye = 1.48;

const fixture = `import bpy, json, sys
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[-2])
from photo_room import Room
from photo_space import Space
from photo_room_audit import audit

proposed, size, eye = json.loads(sys.argv[-1])
inputs = dict(chains=[dict(id="across", segmentsMm=[2000,2500], totalMm=4500),
                      dict(id="along", segmentsMm=[5600], totalMm=5600)])
features = dict(type="interior", width=1280, height=960, objects=[], inputs=inputs)
draft = dict(eye=eye, fov=55, room=dict(width="across", length="along", floorKind="solid"))
space = Space(draft, features)
room = Room(draft, features, space)
parts = {}
for i,(x,y) in enumerate(proposed):
    u = 500 + x/(space.unit*y)
    key = "chair"+str(i)
    parts[key] = "P%03d." % (i+1)
    chair = dict(id=key, kind="chair", facing="toward", depth=y, size=size, p=[u-70,450,u+70,880])
    room.asset(chair, parts[key]+key)

bpy.context.view_layer.update()
scene = bpy.context.scene
rows = []
for key, prefix in parts.items():
    vertices = [obj.matrix_world @ v.co for obj in scene.objects
                if obj.type=="MESH" and obj.name.startswith(prefix) for v in obj.data.vertices]
    low = [min(axis) for axis in zip(*vertices)]
    high = [max(axis) for axis in zip(*vertices)]
    rows.append(dict(low=low, high=high, receipt=room.receipt["placements"][key]["center"]))
physical = audit(scene, dict(parts=parts,room=room.receipt), features)
# Place a wide tabletop through the backposts. Testing only same-kind pairs misses this.
parts["desk"]="P009."
room.asset(dict(id="desk",kind="dining_table",depth=2.6,size=[1.6,.9,.72],
                occluded=True,p=[150,420,850,900]),"P009.desk")
bpy.context.view_layer.update()
blocked = audit(scene, dict(parts=parts,room=room.receipt),features)
print("CHAIR_ROW="+json.dumps(dict(rows=rows, physical=physical, blocked=blocked),allow_nan=False))
`;

test("a measured room separates a slightly overlapping chair row without reordering or resizing it", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", fixture, "--", resolve("skills/relay-blender"), JSON.stringify([proposed,size,eye]),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const { rows, physical, blocked } = JSON.parse(run.stdout.match(/^CHAIR_ROW=(.+)$/m)[1]);
  assert.ok(blocked.issues.some(message=>message.includes("chair")&&message.includes("desk")));
  assert.equal(physical.measurements.width.expectedMm, 4500);
  assert.equal(physical.measurements.length.expectedMm, 5600);
  assert.equal(rows.length, proposed.length);
  for (const [i, { low, high, receipt }] of rows.entries()) {
    const center = low.map((x, axis) => (x + high[axis]) / 2);
    for (const [axis, extent] of size.entries()) {
      assert.ok(Math.abs(high[axis] - low[axis] - extent) < .0001, "original chair dimensions");
      assert.ok(Math.abs(center[axis] - receipt[axis]) < .0001, "placement matches the meshes");
    }
    assert.ok(Math.abs(low[2] + eye) < .0001, "chair on floor");
    // Sequential correction needs 27 mm plus clearance at both joins at most.
    assert.ok(Math.hypot(center[0] - proposed[i][0], center[1] - proposed[i][1]) <= .05, "small local correction");
    if (i) assert.ok(rows[i-1].high[0] <= low[0] + .00001, "ordered, nonintersecting chair meshes");
  }
  assert.deepEqual(physical.issues, []);
});
