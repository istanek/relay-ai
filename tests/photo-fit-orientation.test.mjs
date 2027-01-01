import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const checks = `import bpy,json,sys
from copy import deepcopy
from bpy_extras.object_utils import world_to_camera_view
sys.dont_write_bytecode = True
sys.path.insert(0,sys.argv[-1])
from photo_build import world
from photo_furniture import build
from photo_room import Room
from photo_space import Space

scene = bpy.context.scene
scene.render.resolution_x,scene.render.resolution_y = 1500,1000
features = dict(width=1500,height=1000,objects=[])
draft = dict(eye=1.35,fov=64,horizon=455,_objectFit=True,
             room=dict(width=7,length=9,distance=7.6,floorKind="solid"))
space = Space(draft,features)
world(scene,space,draft)

def observation(kind,side):
    # Derive a coarse synthetic foreground contour independently of the fit.
    truth = build(kind,"truth",(.26,5,-.9),[.82,1.98,.9],"#673621",dict(facing=side))
    bpy.context.view_layer.update()
    pts = sorted(set((round(x,4),round(1-y,4)) for o in truth for p in o.data.vertices
                     for x,y,z in [world_to_camera_view(scene,scene.camera,o.matrix_world @ p.co)]))
    def half(seq):
        hull = []
        for p in seq:
            while len(hull)>1:
                a,b=hull[-2:]
                if (b[0]-a[0])*(p[1]-a[1])>(p[0]-a[0])*(b[1]-a[1]):
                    break
                hull.pop()
            hull.append(p)
        return hull[:-1]
    contour = [list(p) for p in half(pts)+half(reversed(pts))]
    assert 5<=len(contour)<=32,len(contour)
    x,y = zip(*pts)
    return dict(id="object",accepted=True,confidence=.95,contour=contour,
                box=[min(x),min(y),max(x),max(y)])

def fit(kind,seg,**flags):
    features["objects"]=[dict(id="object",box=seg["box"])]
    p = dict(id="f",ref="object",kind=kind,depth=5.34,size=[1.93,.89,.83],facing="toward",**flags)
    plan = dict(draft,parts=[p],_fitSegments=[seg])
    original = deepcopy(plan)
    room = Room(plan,features,Space(plan,features))
    room.asset(p,"proposal")
    before = deepcopy(room.placed["f"])
    report = room.fit_objects()
    assert plan==original
    result = room.placed["f"]
    if flags:
        assert report["considered"]==0 and before==result and "groundFit" not in before
        assert ("f" in room.fixed_items)==bool(p.get("locked") or p.get("measured"))
        return
    assert report["adjusted"]==["f"],report
    return result["facing"],result["objectFit"]

scores = []
for side in ("left","right"):
    segment = observation("lounge",side)
    face,receipt = fit("lounge",segment)
    assert face==side and receipt["orientationAmbiguous"] is False,(side,face,receipt)
    proof = receipt["orientationEvidence"]
    assert proof["method"]=="mask-profile" and proof["error"][side]==min(proof["error"].values())
    scores.append(proof["error"])
baseline = fit("lounge",dict(segment,accepted=False))
assert baseline[1]["orientationAmbiguous"] is True
for bad in (dict(segment,confidence=.45),dict(segment,contour=[[0.,0.]]*33),
            dict(segment,contour=[[None,0.]]*8),dict(segment,clipped=True)):
    assert fit("lounge",bad)==baseline
for flag in ("locked","measured","occluded"):
    fit("lounge",segment,**{flag:True})
sym = observation("dining_table","right")
face,receipt = fit("dining_table",sym)
assert receipt["orientationAmbiguous"] is True and face==fit("dining_table",dict(sym,accepted=False))[0]
# A conflict between two fixed seats must remain visible for the physical audit.
room = Room(draft,features,space)
for i,flag in enumerate(("locked","measured")):
    u = 500 + i*.43/(space.unit*3)
    room.asset(dict(id=flag,kind="chair",depth=3,size=[.45,.52,.9],
                    p=[u-50,440,u+50,880],**{flag:True}),flag)
    assert abs(room.placed[flag]["center"][0]-i*.43)<1e-6
assert room.fixed_items=={"locked","measured"}
print("ORIENTATION="+json.dumps(scores,allow_nan=False))
`;

test("a reliable asymmetric contour resolves a forced turn while ambiguous and protected items retain prior behavior", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, t => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const scores = JSON.parse(run.stdout.match(/^ORIENTATION=(.+)$/m)[1]);
  assert.equal(scores.length, 2);
  t.diagnostic(JSON.stringify(scores));
});
