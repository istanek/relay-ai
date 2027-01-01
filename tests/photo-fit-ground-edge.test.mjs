import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const checks = `import sys
from copy import deepcopy
sys.dont_write_bytecode=True
sys.path.insert(0,sys.argv[-1])
from photo_fit import fit
from photo_space import Space

def face(name,points,depth):
    return dict(id=name,kind="solid",p=points,depth=depth)

def solve(parts,mode="exterior",width=1000):
    draft=dict(eye=1.5,fov=90,horizon=500,parts=parts)
    original=deepcopy(draft)
    features=dict(type=mode,width=width,height=1000,objects=[])
    out,report=fit(draft,features)
    assert draft==original and fit(draft,features)==(out,report)
    space=Space(out,features)
    for source,fitted in zip(parts,out["parts"]):
        assert fitted["p"]==source["p"]
        space.geometry(fitted)
    return report,space.planes

# The side may be shared in full or only while the background is visible.
# Reverse both contour winding and declaration order independently.
for w in (700,1000,1680):
    for x,start in ((520,610),(520,690),(495,650),(535,650)):
        a=[520,610]
        b=[x,935]
        edge=[a[0]+(x-a[0])*(start-a[1])/(b[1]-a[1]),start]
        upright=[[155,340],a,b,[155,935]]
        lawn=[edge,[930,start],[930,935],b]
        for wall_points in (upright,upright[::-1]):
            for floor_points in (lawn,lawn[::-1]):
                for order in (1,-1):
                    wall=face("upright",wall_points,[3.2*w/1000,3.0*w/1000,0])
                    floor=face("lawn",floor_points,"ground")
                    report,_=solve([wall,floor][::order],width=w)
                    assert report["skipped"]==1 and not report["joints"] and not report["adjusted"],report

# A real lower edge is still supported. Include a receding wall whose foot
# projects almost vertically but both endpoints agree up to a common scale.
for left,right in (([160,800],[750,800]),([160,740],[710,835]),([410,680],[433,880])):
    depth=[1.15*750/(p[1]-500) for p in (left,right)]
    wall=face("upright",[[left[0],250],[right[0],250],right,left],depth)
    floor=face("paving",[left,right,[right[0],975],[left[0],975]],"ground")
    for order in (1,-1):
        report,planes=solve([floor,wall][::order])
        assert report["joints"]==1 and report["adjusted"]==["upright"],report
        for x,y in (left,right):
            assert abs(planes["upright"](x,y)-planes["paving"](x,y))<.01
            assert abs(planes["upright"](x,y)-planes["upright"](x,250))<1e-8

# A contacting foot and an occluding side can occur on one grass contour.
floor=face("soil",[[620,650],[980,650],[980,975],[100,975],[100,800],[620,800]],"ground")
wall=face("wall",[100,325,620,800],3.05)
child=dict(id="child",kind="window",p=[250,430,530,680],parent="wall",offset=.07)
report,planes=solve([wall,floor,child])
assert (report["joints"],report["skipped"])==(1,1),report
assert abs(planes["wall"](350,800)-2.5)<.01
assert abs(planes["wall"](350,430)-planes["child"](350,430)-.07)<1e-8
assert solve([wall,floor],"interior")[0]["joints"]==2
assert solve([dict(wall,depth=[3,3,-.6]),floor])[0]["joints"]==2
assert solve([wall,dict(floor,depth=4.)])[0]["joints"]==2
print("GROUND_CONTACT_OK")
`;

test("exterior fitting separates vertical ground occlusions from true supported edges", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^GROUND_CONTACT_OK/m);
});
