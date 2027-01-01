import test from "node:test";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const exercise = String.raw`
import bpy, sys
from math import cos, sin, radians
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[-1])
from scene_kit import SceneKit
import architecture, furniture, materials, styling
bpy.ops.wm.read_factory_settings(use_empty=True)
windows = [dict(id="W"+str(i+1), kind="window", side=side, offset=1.26,
                width=1.11, sill=.80, height=1.23)
           for i,side in enumerate(("north", "east", "south", "west"))]
plan = architecture.validate(dict(width=6, depth=6, openings=windows))
items = furniture.validate([dict(id="Dining", kind="table", at=[2,2,0], size=[2.05,.86,.75]),
                            dict(id="Small", kind="coffee_table", at=[4,4,.02], yaw=37)])
kit = SceneKit()
materials.install(kit, {k:dict(preset=p, resolution=128) for k,p in
                  dict(linen="fabric", ceramic="ceramic", brass="brass", steel="steel", oak="oak",
                       door="walnut",sage="paint",diffuser="light").items()})
for bad in (None, {"curtains":"W1"}, {"curtains":["W1","W1"]}, {"settings":["W1"]},
            {"curtains":["W1"],"settings":["Missing"]}, {"cushions":[]},
            {"sconces":[dict(side="north",offset=.2,z=8)]}, {"wreaths":[dict(side="none",offset=1,z=1)]}):
    try:
        styling.build(kit, plan, items, bad)
    except ValueError:
        pass
    else:
        raise AssertionError(bad)
assert not kit.groups
style = dict(curtains=[w["id"] for w in windows], settings=["Dining","Small"])
report = styling.build(kit, plan, items, style)
assert report == dict(style, panels=8, places=8)
assert materials.finalize(kit)["kept"] == 8
tris = 0
for group, col in kit.groups.items():
    for obj in col.objects:
        assert not obj["relay_collision"] and not obj.data.validate(), obj.name
        assert all(t.area>1e-11 for t in obj.data.loop_triangles)
        tris += len(obj.data.loop_triangles)
        for vertex in obj.data.vertices:
            x,y,z = obj.matrix_world @ vertex.co
            if group.startswith("Curtains."):
                u,v = {"W1":(x,6-y), "W2":(y,6-x), "W3":(x,y), "W4":(y,x)}[group.split(".")[1]]
                assert 1.06 <= u <= 2.57 and 0 <= v <= .20 and .8 < z < 2.2, obj.name
            else:
                item = next(i for i in items if group == "Settings."+i["id"])
                x0,y0,z0 = item["at"]
                w,d,h = item["size"]
                a = radians(item["yaw"])
                x,y = x-x0,y-y0
                u,v = x*cos(a)+y*sin(a), y*cos(a)-x*sin(a)
                assert abs(u)<w/2 and abs(v)<d/2 and z0+h-.00001 <= z <= z0+h+.09, obj.name
                if item["id"] == "Dining":
                    assert (u+.28)**2+(v-.10)**2 > .09**2, obj.name
assert 10000 < tris < 45000, tris
fixtures = dict(sconces=[dict(side="north",offset=.65,z=1.9),dict(side="north",offset=2.99,z=1.9),
                         dict(side="west",offset=5.35,z=1.9)],
                wreaths=[dict(side="west",offset=5.35,z=1.52)])
detail = styling.build(kit,plan,items,fixtures)
assert detail["sconces"] == 3 and detail["wreaths"] == 1
materials.finalize(kit)
assert len(bpy.data.lights) == 3
for name,col in kit.groups.items():
    if name.startswith(("sconces.","wreaths.")):
        for obj in col.objects:
            if obj.type == "LIGHT":
                assert obj.data.type == "SPOT" and abs(obj.data.energy-3.2)<.00001
            else:
                assert not obj.data.validate(),obj.name
                assert all(t.area>1e-11 for t in obj.data.loop_triangles)
`;

test("pleated curtains face into all four walls and both table sizes fit after rotation", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  execFileSync(process.env.RELAY_TEST_BLENDER, ["-b", "--factory-startup", "--disable-autoexec",
    "--python-exit-code", "1", "--python-expr", exercise, "--", resolve("skills/relay-blender")],
    { encoding: "utf8", windowsHide: true, timeout: 60000 });
});
