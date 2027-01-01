import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const checks=`import sys,bpy,json,time,math,hashlib
from mathutils import Vector
from mathutils.bvhtree import BVHTree
sys.dont_write_bytecode=True
sys.path.insert(0,sys.argv[-1])
import photo_context

bpy.ops.wm.read_factory_settings(use_empty=True)
results={}
def fixture(kind,key,size,**options):
    center=(1.75,4.35,-.65)
    start=time.monotonic()
    before=len(bpy.data.objects)
    obj=photo_context.build(kind,key,center,size,"#668546",options)
    bpy.context.view_layer.update()
    elapsed=time.monotonic()-start
    data=obj.data
    assert len(bpy.data.objects)==before+1 and obj.type=="MESH"
    assert (obj.location-Vector(center)).length<.00001
    assert (obj.dimensions-Vector(size)).length<.00001
    for axis,extent in enumerate(size):
        bounds=[v[axis] for v in obj.bound_box]
        assert abs(min(bounds)+extent/2)<.00001 and abs(max(bounds)-extent/2)<.00001
    assert len(data.vertices)<45000 and len(data.polygons)<35000
    assert not data.validate(verbose=False)
    assert all(0<=p.material_index<len(data.materials) for p in data.polygons)
    assert all(math.isfinite(v) for vert in data.vertices for v in vert.co)
    if kind!="tree" or options.get("leafy") is True:
        leaves=[m for m in data.materials if m.get("relay_foliage")=="Leaf"]
        assert len(leaves)>=5
        assert len(set(tuple(m.diffuse_color) for m in leaves))>=5
        for mat in leaves:
            nodes=mat.node_tree.nodes
            assert nodes["Principled BSDF"].inputs["Base Color"].is_linked
            assert not any(n.type=="TEX_IMAGE" for n in nodes)
    else:
        assert not any(m.get("relay_foliage") for m in data.materials)
    # Check actual surface coverage from both the front and a side, not just outer bounds.
    bvh=BVHTree.FromObject(obj,bpy.context.evaluated_depsgraph_get())
    coverage=[]
    for axis in (0,1):
        ray=Vector((0,0,0))
        ray[axis]=1
        hits=0
        for row in range(28):
            for col in range(28):
                origin=Vector((0,0,size[2]*((row+.5)/28-.5)))
                origin[axis]=-size[axis]
                origin[1-axis]=size[1-axis]*((col+.5)/28-.5)
                hits+=bvh.ray_cast(origin,ray)[0] is not None
        coverage.append(round(hits/(28*28),3))
    results[key]=dict(vertices=len(data.vertices),faces=len(data.polygons),seconds=round(elapsed,4),coverage=coverage)
    return obj

def signature(obj):
    return hashlib.sha256(repr([(tuple(v.co)) for v in obj.data.vertices]).encode()).hexdigest()

dims=(4.2,3.8,5.1)
bare=fixture("tree","Bare",dims)
full=fixture("tree","Summer",dims,leafy=True)
clipped=fixture("tree","Canopy",(7.,2.7,2.1),leafy=True,canopy=True)
repeat=fixture("tree","Summer",dims,leafy=True)
assert signature(full)==signature(repeat)
assert signature(full)!=signature(fixture("tree","Different",dims,leafy=True))
assert all(a>b+.18 for a,b in zip(results["Summer"]["coverage"],results["Bare"]["coverage"]))
assert min(results["Canopy"]["coverage"])>.24
spruce=fixture("spruce","Evergreen",(2.3,1.8,5.1))
assert min(results["Evergreen"]["coverage"])>.16
shrub=fixture("bush","Hedge",(1.8,.72,.83),count=1000000)
assert min(results["Hedge"]["coverage"])>.24
flowers=fixture("bush","Flowers",(1.8,.72,.83),count=24,flowering=True)
assert len(flowers.data.materials)>len(shrub.data.materials)
grass=fixture("lawn","Turf",(8.,7.,.128),count=1000000)
assert any(m.get("relay_foliage")=="Turf" for m in grass.data.materials)
assert min(results["Turf"]["coverage"])>.25
assert signature(bare)==signature(fixture("tree","Bare",dims,leafy="false"))
print("GARDEN="+json.dumps(results))
`;

test("outdoor plants preserve their metric bounds, repeatable geometry and canopy evidence",{
  skip:!process.env.RELAY_TEST_BLENDER,
},t=>{
  const run=spawnSync(process.env.RELAY_TEST_BLENDER,[
    "--background","--factory-startup","--disable-autoexec","--python-exit-code","1",
    "--python-expr",checks,"--",resolve("skills/relay-blender"),
  ],{encoding:"utf8",windowsHide:true,timeout:90000});
  if(run.error)throw run.error;
  assert.equal(run.status,0,run.stdout+run.stderr);
  const result=JSON.parse(run.stdout.match(/^GARDEN=(.+)$/m)[1]);
  t.diagnostic(JSON.stringify(result));
  assert.equal(Object.keys(result).length,8);
});
