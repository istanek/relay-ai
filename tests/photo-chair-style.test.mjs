import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const fixture = String.raw`
import bpy, bmesh, json, math, sys
sys.dont_write_bytecode = True
sys.path.insert(0,sys.argv[-1])
from mathutils import Vector
from photo_furniture import build

labels = {"spindles":"Splat","solid":"BackPanel","horizontal":"BackSlat"}
wood, cloth = "#976344","#405773"

def material(o):
    return json.loads(o.active_material["relay_pbr"])

def chair(index, facing, style=None, cushioned=False, count=None):
    key = "Sample%d" % index
    center = Vector((index*.82,1.,.46))
    size = (.455,.535,.92) if facing in ("toward","away") else (.535,.455,.92)
    opts = {"facing":facing}
    if style is not None: opts["backStyle"] = style
    if cushioned: opts["accent"] = cloth
    if count is not None: opts["count"] = count
    objects = build("chair",key,center,size,wood,opts)
    bpy.context.view_layer.update()
    assert all(o.name.startswith(key+".") and o["photo_kind"]=="chair" for o in objects)
    parts = {o.name[len(key)+1:]:o for o in objects}
    style = style or "spindles"
    label = labels[style]
    assert set(parts).intersection(labels.values()) == {label}
    back = parts[label]
    assert material(back)["preset"]=="oak" and material(back)["color"]==wood
    assert {k for k in parts if material(parts[k])["preset"]=="fabric"} == (
        {"SeatPad","SeatPadWelt"} if cushioned else set())
    if cushioned: assert material(parts["SeatPad"])["color"]==cloth
    graph = bpy.context.evaluated_depsgraph_get()
    for group in (objects, [o.evaluated_get(graph) for o in objects]):
        points = [o.matrix_world @ v.co for o in group for v in o.data.vertices]
        for axis, coords in enumerate(zip(*points)):
            assert abs(max(coords)-min(coords)-size[axis])<.0001, (key,axis,min(coords),max(coords))
            assert abs((max(coords)+min(coords))*.5-center[axis])<.0001, key
    assert back.data.uv_layers.active
    assert all(math.isfinite(x) for uv in back.data.uv_layers.active.uv for x in uv.vector)
    bm = bmesh.new()
    bm.from_mesh(back.data)
    assert all(edge.is_manifold for edge in bm.edges)
    assert bm.calc_volume(signed=True)>0
    bm.free()
    if style!="spindles":
        # Probe the actual evaluated mesh at mid-span. A panel must be
        # continuous and separate horizontal rails must expose real gaps.
        hits = [back.ray_cast((0,-1,z/1000),(0,1,0))[0] for z in range(0,461)]
        runs = sum(v and not hits[i-1] for i,v in enumerate(hits))
        expected = 1 if style=="solid" else min(count or 3,8)
        assert runs == back["photo_parts"] == expected, (key,runs)
        if style=="solid": assert sum(hits)>200
        # The middle of the back bows away from the sitter.
        points = [v.co for v in back.data.vertices]
        mid = [v.y for v in points if abs(v.x)<.001]
        ends = [v.y for v in points if abs(v.x)>.17]
        assert min(mid)>min(ends)+.01 and max(mid)>max(ends)+.01
    return parts

def geometry(parts):
    return {k:[tuple(v.co) for v in o.data.vertices] for k,o in parts.items()}

default = chair(0,"toward")
assert default["Splat"]["photo_parts"]==4
assert geometry(default)==geometry(chair(1,"toward","spindles"))
for j,facing in enumerate(("toward","away","left","right")):
    for k,style in enumerate(labels):
        for padded in (False,True):
            chair(2+j*6+k*2+int(padded),facing,style,padded)
chair(26,"left","horizontal",count=1)
chair(27,"right","horizontal",count=64)
for invalid in ("unknown",False,[],None):
    try:
        build("chair","Invalid",(0,0,0),(.46,.51,.89),wood,{"backStyle":invalid})
    except ValueError as error:
        assert "backStyle" in str(error)
    else:
        raise AssertionError("Invalid chair style accepted")
print("CHAIR_STYLES_OK")
`;

test("chair backs retain world dimensions, open slat gaps and seat-only upholstery", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", fixture, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^CHAIR_STYLES_OK/m);
});
