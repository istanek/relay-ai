import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tempWorkspace } from "./helpers.mjs";

const model = {
  width: 10.4, depth: 6.09, levels: 2, height: 2.9,
  openings: [
    { id: "entrance", side: "south", kind: "door", offset: 5.85, width: 1.1 },
    { id: "first", side: "north", kind: "window", offset: 1.26, width: 1.11, sill: .8, height: 1.23 },
    { id: "upper", side: "east", level: 1, kind: "window", offset: 2.1, width: 1.11 },
    { id: "return", side: "west", kind: "window", offset: 1.53, width: 1.1 },
  ],
  partitions: [{ id: "hall", start: [7.9, 0], end: [7.9, 6.09], openings: [
    { id: "access", kind: "door", offset: .35, width: 1.05, open: true },
  ] }],
  stairs: { x: 8.94, y: .95, width: 1.04, run: 4.20 },
};

const preamble = `import bpy,json,sys
from pathlib import Path
sys.dont_write_bytecode=True
sys.path.insert(0,sys.argv[-1])
root=Path(__file__).parent
import architecture
from scene_kit import SceneKit

def rejects(run, expected):
    try:
        run()
    except ValueError as exc:
        assert expected in str(exc), exc
    else:
        raise AssertionError(expected)
`;

test("house validates, measures reopened openings, stair cutouts, floor heights and displaced geometry", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, t => {
  const temp = tempWorkspace();
  t.after(() => temp.cleanup());
  const path = name => join(temp.path, name);
  const helpers = resolve("skills/relay-blender");
  const run = (...args) => execFileSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    ...args, "--", helpers,
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  writeFileSync(path("house.json"), JSON.stringify(model));
  writeFileSync(path("build.py"), preamble + `
house=json.loads((root/'house.json').read_text('utf8'))
bpy.ops.wm.read_factory_settings(use_empty=True)
kit=SceneKit()
for m in ('door','roof','floor','glass','wall','metal','ceiling','frame'):
    kit.material(m,(.45,.35,.3))
window=house["openings"][1]
cases=[
    (dict(width=True),'width'), (dict(height=float("nan")),'height'), (dict(levels=2.5),'storeys'),
    (dict(roof='random'),'gable'), (dict(stairs=None),'require stairs'),
    (dict(beams=[dict(x=9.5)]),'Beam intersects'),
    (dict(beams=[dict(x=3),dict(x=3.1)]),'Beam overlap'),
    (dict(beams=[dict(x=3,drop=.65)]),'beam.drop'),
    (dict(stairs=dict(house["stairs"],run=1.5)),'stairs.run'),
    (dict(stairs=dict(house["stairs"],x=7.6)),'Blocked path'),
    (dict(openings=[window,dict(window,id='tooClose')]),'overlaps'),
    (dict(openings=[dict(window,offset=10)]),'exceeds'), (dict(openings=[window,window]),'unique'),
    (dict(openings=[dict(window,kind='door',level=1)]),'balcony'),
    (dict(partitions=[dict(id='diag',start=[2,2],end=[3,3])]),'one axis'),
    (dict(materials=dict(metal='missing')),'Missing house materials'),
]
for diff, text in cases:
    rejects(lambda:architecture.build(kit,dict(house,**diff)),text)
assert len(bpy.context.scene.objects)==0
report=architecture.build(kit,house)
rejects(lambda:architecture.build(kit,house),'namespace')
assert house==json.loads((root/'house.json').read_text('utf8'))
assert len(set(report['objects']))==len(report['objects'])
assert set(report['objects'])=={obj["relay_id"] for obj in bpy.context.scene.objects}
assert report['measurement']['passed']
assert bpy.context.scene.objects["House.L0.O.first.Glass"]["relay_collision"]
assert all(k["level"] in (0,1) and len(k["bounds"])==4 for k in report["keepouts"])
assert {k["kind"] for k in report["keepouts"]}=={'partition','door','stairs'}
import site_3d
site=site_3d.build(kit,report)
assert abs(site["path"]["x"]-6.40)<.001
assert site["trees"]==44
assert "Site.Chimney.Stack" in site["objects"] and "Site.Woods1" in site["objects"]
assert bpy.context.scene.objects["Site.Lawn"].data.uv_layers.active
assert any(n.type=="TEX_IMAGE" and n.image.packed_file for n in kit.materials["Site.Lawn"].node_tree.nodes)
assert bpy.context.scene.objects["Site.Paver0"]["relay_collision"]
assert all(o.type=="MESH" for o in bpy.context.scene.objects)
rejects(lambda:site_3d.build(kit,report),"namespace")
bpy.context.view_layer.update()
graph=bpy.context.evaluated_depsgraph_get()
triangles=sum(len(bpy.context.scene.objects[k].evaluated_get(graph).data.loop_triangles) for k in site["objects"])
assert 70000<triangles<108700,triangles
(root/'report.json').write_text(json.dumps(report))
bpy.ops.wm.save_as_mainfile(filepath=str(root/'house.blend'))
`);
  run("--python", path("build.py"));
  const report = JSON.parse(readFileSync(path("report.json")));
  assert.deepEqual(report.bounds, [0, 0, model.width, model.depth]);
  assert.equal(report.stairs.count, 16);
  assert.equal(report.walls.length, 9);
  assert.ok(report.measurement.checks.some(c => c.id === "first.left" && Math.abs(c.measured - 1.26) < .001));
  writeFileSync(path("check.py"), preamble + `
report=json.loads((root/'report.json').read_text('utf8'))
assert architecture.measure(report)['passed']
from scene_transfer import pbr
warnings=[]
lawn=pbr(bpy.data.materials["Site.Lawn"],root,warnings)
assert not warnings and (root/lawn["texture"]).stat().st_size>10000
graph=bpy.context.evaluated_depsgraph_get()
scene=bpy.context.scene
assert not scene.ray_cast(graph,(6.4,.74,1.3),(0,-1,0),distance=1.4)[0]
assert not scene.ray_cast(graph,(7.3,.96,1.3),(1,0,0),distance=1.15)[0]
# Probe the pane independently of its center mullion at x=1.815.
assert scene.ray_cast(graph,(1.8,5.6,1.35),(0,1,0),distance=1)[4].name.endswith('Mullion')
assert scene.ray_cast(graph,(1.6,5.6,1.35),(0,1,0),distance=1)[4].name.endswith('Glass')
assert scene.ray_cast(graph,(9.46,2,3.8),(0,0,-1),distance=4)[4].name.startswith('House.L0.Steps.Tread')
assert scene.ray_cast(graph,(9.46,5.5,3.8),(0,0,-1),distance=4)[4].name=='House.L1.Slab.Surface3'
scene.objects["House.L0.north"].location.x += .2
scene.objects["House.L0.Steps.Tread3"].location.z += .035
scene.objects["House.L0.O.entrance.Leaf"].location.x += .5
issues=architecture.measure(report)['issues']
assert 'first.left' in issues and 'House.L0.Steps.Tread3' in issues and 'entrance.obstructions' in issues
bpy.ops.wm.read_factory_settings(use_empty=True)
kit=SceneKit()
for m in ('door','roof','floor','glass','wall','metal','ceiling','frame'):
    kit.material(m,(.45,.35,.3))
report=architecture.build(kit,dict(width=4,depth=4,roof='flat',openings=[
    dict(id='shut',kind='door',width=1,offset=1,side='south',open=False)]))
assert 'House.Roof.CapN0' in report['objects']
# A closed leaf should block the route. Sample the center inset and the plain bottom rail.
ray=bpy.context.scene.ray_cast
graph=bpy.context.evaluated_depsgraph_get()
assert "Inset" in ray(graph,(1.5,.7,1),(0,-1,0),distance=1.5)[4].name
assert ray(graph,(1.5,.7,.045),(0,-1,0),distance=1.5)[4].name.endswith('Leaf')
print("VERIFIED_HOUSE")
`);
  assert.match(run(path("house.blend"), "--python", path("check.py")), /VERIFIED_HOUSE/);
});
