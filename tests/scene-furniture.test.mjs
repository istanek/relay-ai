import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { tempWorkspace } from "./helpers.mjs";
import { sceneSkill } from "../lib/tools/sceneSkills.ts";

test("Relay serves the furniture catalogue with the Blender guide", () => {
  const served = sceneSkill("relay-blender", "furniture.py");
  assert.equal(served.helperPath, resolve("skills/relay-blender/furniture.py"));
  assert.equal(served.content, readFileSync(served.helperPath, "utf8").replaceAll("\r", "").trimEnd());
  assert.throws(() => sceneSkill("relay-unreal", "furniture.py"), /Unknown/);
});

const script = String.raw`import bpy,json,sys,math
from pathlib import Path
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).parent))
from scene_kit import SceneKit
import furniture as f

def reject(action):
    try:
        action()
    except ValueError:
        return
    raise AssertionError("Invalid input accepted")

base=dict(id="Sofa", kind="sofa", at=[0,0,0])
spec,=f.validate([base])
assert spec["size"]==[2.2,.9,.88] and "size" not in base
assert len(f.DEFAULTS)>=26 and not f.conflicts([])
for patch in [dict(at=[0,0,float("nan")]), dict(kind="foo"), dict(watts=43), dict(id="../cabinet"),
              dict(yaw=True), dict(size=[2,2,-1]), dict(at=[0,1]), dict(materials={"wood":"oak"}),
              dict(materials={"linen":42}), dict(__import__="os"), dict(kind="floor_lamp", watts=-2)]:
    reject(lambda:f.validate([dict(base, **patch)]))
reject(lambda:f.validate([base,dict(base,id="sofa")]))
reject(lambda:f.conflicts([base], -1))
reject(lambda:f.validate([base]*257))
lo,hi=f.bounds(dict(base,yaw=90))
assert math.isclose(hi[0],.45) and math.isclose(lo[1],-1.10)
assert f.conflicts([base, dict(base,id="Second")])==[["Sofa","Second"]]
assert not f.conflicts([base, dict(base,id="Next",at=[2.2,0,0])])
assert f.conflicts([base, dict(base,id="Next",at=[2.2,0,0])],.1)
assert not f.conflicts([base, dict(base,id="Under",kind="rug")])
assert not f.conflicts([base, dict(base,id="Above",at=[0,0,.88])])
table=dict(base,kind="table",yaw=45)
vase=dict(base,id="Flower",kind="vase",at=[0,0,.75])
assert f.supports(table,vase)
assert not f.supports(table,dict(vase,at=[0,0,.82]))
assert not f.supports(table,dict(vase,at=[.56,-.56,.75]))
a=dict(base,yaw=45)
b=dict(a,id="B",at=[0,1.3,0])
assert f.bounds(a)[1][1] > f.bounds(b)[0][1] and not f.conflicts([a,b])
assert f.conflicts([a,dict(b,yaw=-45)])

bpy.ops.wm.read_factory_settings(use_empty=True)
kit=SceneKit()
reject(lambda:f.build(kit,[base,dict(base,id="collision")]))
reject(lambda:f.build(kit,[dict(base,materials={"seat":"absent"})]))
assert not kit.groups and not kit.materials and not bpy.data.objects
kit.material("plum", (.17,.03,.13))
items=[dict(id="part"+str(i),kind=k,at=[4*(i%6),4*(i//6),1],yaw=(i%3)*45)
       for i,k in enumerate(f.DEFAULTS)]
items[0].update(materials={"seat":"plum"},size=[2.04,.81,.74])
items.append(dict(id="reading",kind="floor_lamp",watts=0,at=[-5,0,0]))
items.append(dict(id="bar",kind="pendant",watts=16,size=[1.23,.12,.96],at=[-5,5,1.74],yaw=31))
items.append(dict(id="off",kind="pendant",watts=0,size=[.5,.2,.96],at=[-5,8,1.74],yaw=90))
report=f.build(kit,items)
json.dumps(report,allow_nan=False)
assert len(report)==len(items)
assert len([o for o in bpy.data.objects if o.type=="LIGHT"])==6
bar = kit.groups["F.bar"].objects
off = kit.groups["F.off"].objects
round_lamp = kit.groups[next(i["group"] for i in report if i["kind"]=="pendant")].objects
assert sum(".cord." in o.name for o in round_lamp)==1 and any(".shade." in o.name for o in round_lamp)
for fixture,material in ((bar,"diffuser"),(off,"ceramic")):
    assert sum(".cord." in o.name for o in fixture)==2
    assert next(o.active_material.name for o in fixture if ".diffuser." in o.name)==material
    assert any(o.type=="MESH" and o.active_material.name=="oak" for o in fixture)
lights = [o for o in bar if o.type=="LIGHT"]
assert len(lights)==3 and not any(o.type=="LIGHT" for o in off)
assert math.isclose(sum(o.data.energy for o in lights),16,rel_tol=1e-6)
assert math.isclose(sum(o["relay_lumens"] for o in lights),16*38,rel_tol=1e-6)
assert math.isclose(next(i["bounds"][1][2] for i in report if i["id"]=="bar"),2.7)
assert any(o.type=="MESH" and o.active_material.name=="plum" for o in kit.groups["F.part0"].objects)
assert not any(o.get("relay_collision") for o in kit.groups[next(i["group"] for i in report if i["kind"]=="rug")].objects)
count = len(bpy.data.objects)
reject(lambda:f.build(kit,[dict(base,id="PART0")]))
assert count==len(bpy.data.objects)
graph=bpy.context.evaluated_depsgraph_get()
for row in report:
    group = row["group"]
    parts = [o for o in kit.groups[group].objects if o.type=="MESH"]
    assert row["parts"]==len(kit.groups[group].objects)-1 and len(parts)>=1
    assert group=="F."+row["id"]
    lo, hi = row["bounds"]
    for part in parts:
        assert part.parent.name==group and part["relay_id"]==part.name
        assert part["relay_group"]==group and part.data.uv_layers.active and part.active_material
        ev=part.evaluated_get(graph)
        for v in ev.data.vertices:
            p=ev.matrix_world @ v.co
            assert all(lo[i]-.00005<=p[i]<=hi[i]+.00005 for i in range(3)),(row,part.name,tuple(p))
print("RELAY_FURNITURE_OK",len(report))
`;

test("Blender validates placements and measures evaluated geometry for every furniture kind", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, t => {
  const temp = tempWorkspace();
  t.after(() => temp.cleanup());
  for (const file of ["scene_kit.py", "furniture.py"]) writeFileSync(join(temp.path, file), sceneSkill("relay-blender", file).content);
  const input = join(temp.path, "measure.py");
  writeFileSync(input, script);
  const output = execFileSync(process.env.RELAY_TEST_BLENDER,
    ["--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1", "--python", input],
    { encoding: "utf8", windowsHide: true, timeout: 90000 });
  assert.match(output, /RELAY_FURNITURE_OK/);
});
