import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const checks = `import sys, math, json, itertools
from copy import deepcopy
sys.dont_write_bytecode = True
sys.path.insert(0,sys.argv[-1])
import photo_space as ps
from photo_room_fit import calibrate

# Independent pinhole projections of a measured room and four pieces of furniture.
aspect = 4/3
def corner(draft):
    s = 2*math.tan(math.radians(draft["fov"])/2)
    room = draft["room"]
    k = 1/(s*room["distance"])
    return (.5-room["cameraX"]*k,.5+(4.8-room["cameraX"])*k,
            draft["horizon"]/1000-(2.8-draft["eye"])*aspect*k)

true = dict(fov=64,horizon=500,eye=1.4,room=dict(cameraX=2.25,distance=5.8))
l,r,t = corner(true)
objects = [dict(id="L",box=[0,0,l,1]),dict(id="R",box=[r,0,1,1]),dict(id="C",box=[0,0,1,t])]
parts = []
for key,kind,x,y,w,d,h in [("a","chair",-.93,4.2,.48,.48,.9),("b","chair",-.25,3.55,.48,.48,.9),
                         ("c","cabinet",1.1,5.35,.75,.45,1.9),("d","chair",.46,4.6,.48,.48,.9)]:
    scale = 2*math.tan(math.radians(true["fov"])/2)
    corners = itertools.product((x-w/2,x+w/2),(y-d/2,y+d/2),(-1.4,h-1.4))
    box = ps.bounds([(.5+u/(scale*z),.5-aspect*v/(scale*z)) for u,z,v in corners])
    objects.append(dict(id=key,box=list(box)))
    parts.append(dict(id=key,kind=kind,ref=key,size=[w,d,h],depth=y))
chains = [dict(id="cross",segmentsMm=[3000,1800],totalMm=4800),dict(id="run",segmentsMm=[7600],totalMm=7600)]
features = dict(type="interior",width=1200,height=900,objects=objects,inputs=dict(chains=chains))
seed = dict(fov=50,horizon=550,eye=1.63,parts=parts,room=dict(width="cross",length="run",
            height=2.8,cameraX=1.85,distance=5.2,leftRef="L",rightRef="R",ceilingRef="C"))
evidence = dict(lines=[[l,t,r,t]],segments=[])
original = deepcopy((seed,features,evidence))
fitted,report = calibrate(seed,features,evidence)
assert report["accepted"] and report["finalCost"]<report["initialCost"]
assert math.dist(corner(fitted),(l,r,t))<math.dist(corner(seed),(l,r,t))
assert all(fitted["room"][key]==seed["room"][key] for key in ("width","length","height"))
assert fitted["parts"]==parts and original==(seed,features,evidence)
for draft,data in [(seed,dict(lines=[],segments=[])),(dict(seed,parts=parts[:2]),evidence)]:
    unchanged,stats = calibrate(draft,features,data)
    assert unchanged==draft and not (stats and stats["accepted"])

assert ps.points({"p":[1,2,7,9]},None)==[(1,2),(7,2),(7,9),(1,9)]
for n in (3,4,64):
    polygon = [(500+200*math.cos(math.tau*i/n),500+200*math.sin(math.tau*i/n)) for i in range(n)]
    flat = [v for coord in polygon for v in coord]
    assert ps.points({"p":flat},None)==polygon
for bad in (flat+[90,0],flat[:-1],[1,2,3,4,5,1500]):
    try: ps.points({"p":bad},None)
    except (ValueError,TypeError): continue
    raise AssertionError("Invalid contour accepted")
print("ROOM_FIT="+json.dumps(report,allow_nan=False))
`;

test("room calibration preserves dimension chains and requires evidence, flat contours obey point limits", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const report = JSON.parse(run.stdout.match(/^ROOM_FIT=(.+)$/m)[1]);
  assert.equal(report.observations, 4);
  assert.equal(report.sides, 2);
});
