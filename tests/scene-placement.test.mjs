import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { tempWorkspace } from "./helpers.mjs";
import { sceneSkill } from "../lib/tools/sceneSkills.ts";

test("Relay serves the placement helper with the Blender guide", () => {
  const served = sceneSkill("relay-blender", "placement.py");
  assert.equal(served.helperPath, resolve("skills/relay-blender/placement.py"));
  assert.equal(served.content, readFileSync(served.helperPath, "utf8").replaceAll("\r", "").trimEnd());
  assert.throws(() => sceneSkill("relay-unreal", "placement.py"), /Unknown/);
});

const script = String.raw`import bpy,sys,math
from pathlib import Path
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).parent))
from scene_kit import SceneKit
import furniture as f
import architecture, placement
from copy import deepcopy

def reject(action):
    try:
        action()
    except ValueError:
        return
    raise AssertionError("Invalid input accepted")

house=dict(width=10.4, depth=6.09, levels=2, height=2.9, slab=.20,
           stairs=dict(x=8.94,y=.95,width=1.04,run=4.20),
           openings=[dict(id="Window1",side="north",kind="window",offset=1.26,width=1.11,sill=.8,height=1.23)],
           partitions=[dict(id="Hall",start=[7.9,0],end=[7.9,6.09])])
plan=architecture.validate(house)
player=dict(at=[1.,1.,.91],yaw=45)
def fit(rows, **kwargs):
    return placement.fit(dict({"player":player,"items":rows},**kwargs),plan)

for invalid in [None,True,{},dict(at=[1,1,.9],yaw=True),dict(at=[True,1,.9],yaw=45),
                dict(at=[1,1,.9],yaw=math.nan),dict(at=[1,1,1],yaw=45),dict(at=[.31,1,.9],yaw=45)]:
    reject(lambda: fit([],player=invalid))
chair=dict(id="S",kind="chair",at=[3,3,0])
for invalid in [None,True,[],dict(step=True),dict(maxMove=False),dict(maxMove=math.nan),dict(step=.025,maxMove=2),
                dict(locked="S"),dict(locked=[[]]),dict(locked=["unknown"]),dict(locked=["S","S"]),dict(lock=["S"])]:
    reject(lambda: fit([chair],repair=invalid))
# A tiny diagonal intrusion between the old t=0 and t=.35 samples.
block=dict(id="Corner",kind="vase",at=[1.48,.77,0])
reject(lambda:fit([block],repair=dict(maxMove=0)))
_, moves=fit([block])
assert moves[0]["reason"]=="PlayerStart"
assert not fit([dict(id="Mat",kind="rug",at=[1.5,1.3,0])])[1]
camera=dict(id="View",location=[2,2,1.2],target=[7,2,1.2],fov=70)
cabinet=dict(id="Bookcase",kind="bookshelf",at=[2.7,2,0])
assert fit([cabinet],cameras=[camera])[1][0]["reason"]=="camera View"
assert not fit([cabinet],cameras=[dict(camera,location=[2,2,2.4],target=[7,2,2.4])])[1]
reject(lambda:fit([],cameras=[dict(camera,target=[math.nan,0,0])]))

table=dict(id="Table",kind="table",at=[.72,4,0],yaw=45)
vase=dict(id="Vase",kind="vase",at=[.8,4,.75],yaw=-15)
pinned=dict(locked=["Vase"])
reject(lambda:fit([table,vase],repair=pinned))
reject(lambda:fit([table,dict(vase,at=[1.36,3.36,.75])]))
reject(lambda:fit([chair,dict(vase,at=[3,3,.90])]))
reject(lambda:fit([table,vase,dict(vase,id="Copy")]))
pendant=dict(id="Light",kind="pendant",at=[1.59,5.04,1.71],size=[.48,.48,.99])
reject(lambda:fit([dict(pendant,at=[1.59,5.04,1.5])]))
picture=dict(id="Print",kind="picture",at=[.68,6.05,1.22],size=[.48,.08,.6])
for pos in [[1.75,6.05,1.22],[2.,4.,1.22]]:
    reject(lambda:fit([dict(picture,at=pos)],repair=dict(maxMove=0)))
assert not fit([dict(picture,at=[7.80,3.,1.22],yaw=-90)])[1]
assert not fit([dict(picture,at=[8.0,3.,1.22],yaw=90)])[1]
assert not fit([dict(table,at=[5,3,2.8995]),dict(vase,at=[5,3,3.65])])[1]
snapped, fixes=fit([dict(table,at=[5,3,0]),dict(vase,at=[5,3,.7495])])
assert snapped[1]["at"][2]==.75 and fixes[0]["reason"]=="support contact"
assert not f.conflicts(snapped)

items=[vase,table,pendant,picture,cabinet]
before=deepcopy(items)
rows,edits=fit(items,cameras=[camera])
assert before==items and (rows,edits)==fit(items,cameras=[camera])
assert not f.conflicts(rows) and f.supports(rows[1], rows[0])
assert [edit["id"] for edit in edits]==["Table","Vase","Bookcase"]
assert math.isclose(rows[0]["at"][0]-rows[1]["at"][0],.08)
assert not fit(rows,cameras=[camera])[1]
bpy.ops.wm.read_factory_settings(use_empty=True)
kit=SceneKit()
for role in plan["materials"].values():
    kit.material(role,(.7,.7,.7))
architecture.build(kit,house)
report=f.build(kit,rows)
bpy.context.view_layer.update()
for row in rows:
    root=bpy.data.objects["F."+row["id"]]
    assert math.dist(root.matrix_world.translation,row["at"]) < .00001
print("RELAY_PLACEMENT_OK",len(report))
`;

test("Blender builds a repaired layout with supported groups and unobstructed paths", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, t => {
  const temp = tempWorkspace();
  t.after(() => temp.cleanup());
  for (const file of ["scene_kit.py", "architecture.py", "furniture.py", "placement.py"]) writeFileSync(join(temp.path, file), sceneSkill("relay-blender", file).content);
  const input = join(temp.path, "measure.py");
  writeFileSync(input, script);
  const output = execFileSync(process.env.RELAY_TEST_BLENDER,
    ["--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1", "--python", input],
    { encoding: "utf8", windowsHide: true, timeout: 90000 });
  assert.match(output, /RELAY_PLACEMENT_OK/);
});
