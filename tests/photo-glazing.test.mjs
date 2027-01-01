import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const checks = `import bpy,json,sys,math
sys.dont_write_bytecode=True
sys.path.insert(0,sys.argv[-1])
from mathutils import Vector
from photo_space import Space
from photo_glazing import build
from photo_shapes import build as standard

def fixture(name,opts,spec,depth,points=None):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    space=Space(dict(fov=49,horizon=425),dict(objects=[],width=1400,height=1000))
    poly=points or [[170,215],[754,164],[764,821],[186,785]]
    _,pts,t,c,opt=space.geometry(dict(id=name,kind="window",p=poly,color="#efeae3",depth=depth,**opts))
    objs=build(name,pts,c,t,opt,spec)
    bpy.context.view_layer.update()
    assert 4<len(objs)<=22
    assert all(o["relay_group"]==name and o["photo_kind"]=="window" for o in objs)
    assert all(o.type=="MESH" and o.data.uv_layers.active and not o.data.validate() for o in objs)
    assert all(p.area>0 and math.isfinite(p.area) for o in objs for p in o.data.polygons)
    verts=[o.matrix_world @ v.co for o in objs for v in o.data.vertices]
    assert all(p.y>0 for p in verts)
    uv=[(500+p.x/p.y/space.unit,space.h-p.z/p.y*space.aspect/space.unit) for p in verts]
    def bounds(p):
        x,y=zip(*p)
        return [min(x),min(y),max(x),max(y)]
    box=bounds(poly)
    err=max(abs(x-y) for x,y in zip(box,bounds(uv)))
    assert err<12 if spec.get("arched") else err<4,err
    return objs,err

def count(objs,part):
    return sum(o["photo_parts"] for o in objs if o.name.split(".")[1]==part)

def hit(objs,u,v):
    origin=Vector((0,0,0))
    normal=Vector(((u-.5)*2*math.tan(math.radians(49/2)),1,(.425-v)*2*math.tan(math.radians(49/2))/1.4))
    scene=bpy.context.scene
    return scene.ray_cast(bpy.context.evaluated_depsgraph_get(),origin,normal.normalized())[4]

errors=[]
for depth in (8,[10,18,0],[20,12,-2]):
    objs,error=fixture("Bank",dict(rows=4,cols=3),dict(grid=True),depth)
    assert count(objs,"Glass")==48
    assert count(objs,"Sill")==12 and count(objs,"Recess")==12
    assert count(objs,"Curtain")==0
    assert len({o.data.materials[0].name for o in objs if ".Glass" in o.name and o.data.materials[0].get("relay_glazing")})>1
    errors.append(error)

box=[[100,100],[900,100],[900,900],[100,900]]
objs,_=fixture("Pairs",dict(rows=2,cols=2),dict(grid=True),9,box)
assert hit(objs,.22,.22) and hit(objs,.78,.72)
assert not hit(objs,.50,.22) and not hit(objs,.72,.50)
assert len({round(v.co.z,6) for o in objs for v in o.data.vertices})>=8

objs,_=fixture("Arch",dict(rows=2,cols=2),dict(arched=True,curtains=True),9,box)
assert count(objs,"Glass")==4
assert count(objs,"Curtain")==24 and count(objs,"Casing")>=18
assert not hit(objs,.12,.12) and hit(objs,.50,.12)
assert hit(objs,.12,.70)
assert all(i.packed_file for i in bpy.data.images if i.source=="FILE" and i.filepath)
objs,_=fixture("Transom",dict(rows=1,cols=1),dict(arched=True,transom=True),9,box)
assert not hit(objs,.13,.24) and hit(objs,.46,.24)
assert count(objs,"Glass")==1

objs,_=fixture("Simple",dict(rows=3,cols=2),dict(grid=False),9,box)
assert count(objs,"Sill")==1 and count(objs,"Glass")==6
assert hit(objs,.50,.50)
assert all(o.data.materials[0].get("relay_glazing") for o in objs if o.name.startswith("Simple.Glass"))

pts=[(-1,5,0),(0,5,1),(1,5,0),(1,5,-1),(-1,5,-1)]
def signature(group):return [(len(o.data.vertices),o["photo_parts"]) for o in group]
assert signature(build("Custom",pts,"#aaaabb",.04,{},{}))==signature(standard("window","Old",pts,"#aaaabb",.04,{}))
before=len(bpy.data.objects)
for opts,flags in [({},dict(grid=1)),({},dict(overlay=True)),(dict(rows=64,cols=2),dict(grid=True)),
                   (dict(rows=0),{}),(dict(cols=1.5),{}),(dict(rows=24,cols=24),{}),(dict(count=True),{})]:
    try:build("Invalid",pts,"#ffffee",.085,opts,flags)
    except ValueError:pass
    else:raise AssertionError((opts,flags))
assert len(bpy.data.objects)==before
print("GLAZING="+json.dumps(errors))
`;

test("architectural glazing retains measured extent, clear masonry gaps, sash relief and arched heads", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const values = JSON.parse(run.stdout.match(/^GLAZING=(.+)$/m)[1]);
  assert.equal(values.length, 3);
  assert.ok(Math.max(...values)<4);
});
