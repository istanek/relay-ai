import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const checks=`import sys,json,bpy,bmesh
sys.dont_write_bytecode=True
sys.path.insert(0,sys.argv[-1])
import photo_envelope as envelope
from mathutils import Vector
bpy.ops.wm.read_factory_settings(use_empty=True)
def xyz(x,z):
    return (x,8+x*.07+z*.15,z)
points=[xyz(x,z) for x,z in [(0,2),(4,2),(4,0),(2.6,0),(2.6,1),(1.4,1),(1.4,0),(0,0)]]
def sample(k,pts=points):
    obj,=envelope.build("P001.surface",pts,"#ab805b",.12,{},{"finish":k})
    assert obj["relay_group"]=="P001.surface"
    assert len(obj.data.vertices)<=14000
    assert not obj.data.validate(verbose=True)
    m=bmesh.new()
    m.from_mesh(obj.data)
    assert all(e.is_manifold and e.is_contiguous for e in m.edges)
    assert all(f.calc_area()>0 for f in m.faces)
    assert m.calc_volume(signed=True)>0
    m.free()
    assert all(-.12001<=v.co.z<=.00001 for v in obj.data.vertices)
    assert not any(n.type=="TEX_IMAGE" for n in obj.data.materials[0].node_tree.nodes)
    return obj

stats={}
for k in ["brick","stone","thatch","cobble"]:
    a,b=sample(k),sample(k)
    assert a["photo_parts"]>100
    mat=a.data.materials[0]
    assert mat==b.data.materials[0]
    assert [v.co[:] for v in a.data.vertices]==[v.co[:] for v in b.data.vertices]
    colors=lambda o:[v.color[:] for v in o.data.color_attributes["EnvelopeTint"].data]
    assert colors(a)==colors(b) and len(set(colors(a)))>80
    for v in a.data.vertices:
        # Project the face details back onto the given plane to check the notch.
        p=a.matrix_world@Vector((v.co.x,v.co.y,0))
        assert -.0001<p.x<4.0001 and -.0001<p.z<2.0001,p
        assert not 1.4001<p.x<2.5999 or p.z>.9999,p
    stats[k]=a["photo_parts"]
assert stats["brick"]>stats["stone"]
path=sample("cobble",[(-1,12,-1),(1,12,-1),(1,7,-1),(-1,7,-1)])
assert path["photo_parts"]>280
tops=[v.co.z for v in path.data.vertices[8:]]
assert min(tops)>-.012 and max(tops)<0 and len(set(tops))>200
assert len({len(p.vertices) for p in path.data.polygons})>=5
huge=[xyz(0,40),xyz(70,40),xyz(70,0),xyz(0,0)]
for k in stats:
    o=sample(k,huge)
    if k=="brick":
        assert o["photo_kind"]=="brick-field"
        assert any(n.type=="TEX_BRICK" for n in o.data.materials[0].node_tree.nodes)
before=len(bpy.data.objects)
for k in ["other",{},None]:
    try:sample(k)
    except ValueError:pass
    else:raise AssertionError(k)
assert before==len(bpy.data.objects)
print("ENVELOPE="+json.dumps(stats))
`;

test("weathered wall courses and thatch keep concave openings, solid depth and bounded geometry",{
  skip:!process.env.RELAY_TEST_BLENDER,
},()=>{
  const run=spawnSync(process.env.RELAY_TEST_BLENDER,[
    "--background","--factory-startup","--disable-autoexec","--python-exit-code","1",
    "--python-expr",checks,"--",resolve("skills/relay-blender"),
  ],{encoding:"utf8",windowsHide:true,timeout:90000});
  if(run.error)throw run.error;
  assert.equal(run.status,0,run.stdout+run.stderr);
  const counts=JSON.parse(run.stdout.match(/^ENVELOPE=(.+)$/m)[1]);
  assert.ok(counts.thatch>500);
});
