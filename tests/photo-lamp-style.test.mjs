import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const fixture = `
import sys, bpy
sys.dont_write_bytecode = True
sys.path.insert(0,sys.argv[-1])
from mathutils import Vector
from photo_decor import build
for kind,style,dims in [("floor_lamp","arc",(.76,.38,1.67)),("sconce","box",(.22,.14,.27))]:
    for j,facing in enumerate(("toward","away","left","right")):
        size = dims if j<2 else (dims[1],dims[0],dims[2])
        for watts in (0,22):
            name = style+facing+str(watts)
            obj = build(kind,name,(0,0,1),size,"#72563e",dict(facing=facing,lampStyle=style,watts=watts))
            bpy.context.view_layer.update()
            assert (obj.dimensions-Vector(size)).length < .0001
            assert not obj.data.validate()
            assert all(p.area>0 for p in obj.data.polygons)
            lamps = list(obj.children)
            assert all(o.name.startswith(name) for o in lamps)
            assert sum(o.data.energy for o in lamps)==watts
            if watts and style=="box":
                assert len(lamps)==2 and all(o.data.type=="SPOT" for o in lamps)
                for light in lamps:
                    axis = light.matrix_world.to_quaternion() @ Vector((0,0,-1))
                    assert axis.z*light.location.z>0
            elif watts:
                assert len(lamps)==1 and lamps[0].data.type=="POINT"
                assert lamps[0].location.z>0
            emissive = [m for m in obj.data.materials if m.node_tree.nodes.get("Principled BSDF").inputs["Emission Strength"].default_value>0]
            assert bool(emissive)==bool(watts)
    original = build(kind,"Original"+kind,(0,0,0),dims,"#735641")
    assert len(original.children)==1 and original.children[0].data.type=="POINT"
print("LIGHTS_OK")
`;

test("arc and box fixtures keep world bounds, dim fully and direct the wall beams up and down", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background","--factory-startup","--disable-autoexec","--python-exit-code","1",
    "--python-expr",fixture,"--",resolve("skills/relay-blender"),
  ], { encoding:"utf8", windowsHide:true, timeout:90000 });
  if (run.error) throw run.error;
  assert.equal(run.status,0,run.stdout+run.stderr);
  assert.match(run.stdout,/^LIGHTS_OK/m);
});
