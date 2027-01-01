import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

// All pixels, boxes and depth samples are constructed here. The interpreter is isolated
// from Python startup files and imports only the externally installed vision packages.
const fixture = String.raw`
import sys, json, copy, math
sys.path.insert(0,sys.argv[1])
sys.path.insert(0,sys.argv[2])
import cv2 as cv
import numpy as np
from photo_segments import analyze_image

flat = np.full((300,400,3),80,np.uint8)
hint = dict(id="sample",box=[.28,.13,.78,.85])
ellipse = flat.copy()
cv.ellipse(ellipse,(212,145),(84,91),0,0,360,(25,50,189),-1)
original, observed = ellipse.copy(), copy.deepcopy(hint)

def segment(image, obj=hint, depth=None):
    row = analyze_image(image,[obj],depth)["segments"][0]
    assert row["id"] == obj["id"]
    assert 0 <= row["confidence"] <= 1
    if row["accepted"]:
        l,t,r,b = row["box"]
        assert 0 <= l < r <= 1 and 0 <= t < b <= 1
        assert 3 <= len(row["contour"]) <= 32
        assert all(l<=x<=r and t<=y<=b for x,y in row["contour"])
    else:
        assert row["box"] == obj["box"] and not row["contour"] and row["reason"]
    return row

# Recover the silhouette without the target color, and keep it when the hint is wrong.
for obj in (hint,dict(hint,color="#bd3219"),dict(hint,color="#00ff00")):
    row = segment(ellipse,obj)
    assert row["accepted"] and row["edgeSupport"]>.8, row
    assert np.allclose(row["box"],[128/400,54/300,297/400,237/300],atol=.015)
    area = cv.contourArea(np.array(row["contour"],np.float32))
    assert abs(area-math.pi*84*91/(400*300))<.016
assert hint==observed and np.array_equal(ellipse,original)

# A nearer object with no color contrast can still be resolved against a flat wall.
depth = np.full(flat.shape[:2],.07,np.float32)
cv.circle(depth,(205,145),86,.68,-1)
near = segment(flat,depth=depth)
assert near["accepted"] and np.allclose(near["box"],[.2975,.1967,.73,.7733],atol=.016)
assert not segment(flat,depth=np.full_like(depth,.82))["accepted"]
gradient = np.broadcast_to(np.linspace(.05,.95,400,dtype=np.float32),flat.shape[:2])
assert not segment(flat,depth=gradient)["accepted"]
assert not segment(flat,dict(hint,color="#505050"))["accepted"]
assert not segment(ellipse,dict(hint,box=[0,.18,.74,.65]))["accepted"]
assert not segment(ellipse,dict(hint,box=[.24,.23,.25,.24]))["accepted"]
noise = np.random.default_rng(42).integers(0,255,flat.shape,dtype=np.uint8)
assert not segment(noise)["accepted"]

# A true convergence needs more than parallel lines or one corner.
converging = flat.copy()
for end in [(15,15),(325,10),(390,95),(263,288),(10,240),(94,286)]:
    cv.line(converging,(206,151),end,(240,242,249),2)
structure = analyze_image(converging,[])
assert 4<=len(structure["lines"])<=48
assert all(len(line)==4 and all(0<=v<=1 for v in line) for line in structure["lines"])
assert np.allclose(structure["perspective"]["vanishingPoint"],[206/400,151/300],atol=.022)
assert structure["perspective"]["support"]>=4
grid = flat.copy()
for y in range(20,300,32): cv.line(grid,(12,y),(390,y),(255,255,255),2)
for x in range(10,400,40): cv.line(grid,(x,8),(x,290),(255,255,255),2)
assert not analyze_image(grid,[]).get("perspective")
assert analyze_image(flat,[])=={"segments":[],"lines":[]}

# Independent objects spanning the whole frame. Keep the ordering and the IDs.
scene = np.full((960,1280,3),60,np.uint8)
objects = []
for i in range(48):
    x,y = 80+(i%8)*160,80+(i//8)*160
    cv.rectangle(scene,(x-44,y-48),(x+44,y+48),(220,164,45),-1)
    objects.append(dict(id=str(i),box=[(x-56)/1280,(y-54)/960,(x+56)/1280,(y+54)/960]))
result = analyze_image(scene,objects)
assert [s["id"] for s in result["segments"]]==[o["id"] for o in objects]
assert all(s["accepted"] for s in result["segments"])
assert len(result["lines"])<=48
json.dumps(result,allow_nan=False)
for args in ((flat,objects+[hint]), (flat[:,:,0],[]), (flat.astype(np.float32),[]),
             (np.zeros((2,1281,3),np.uint8),[]), (flat,[dict(hint,box=[.2,.3,.2,.4])]),
             (flat,[dict(hint,box=[.2,.3,.9,float("nan")])]), (flat,[],depth[:7]),
             (flat,[],depth*4), (flat,[],np.full_like(depth,np.nan))):
    try:
        analyze_image(*args)
        raise AssertionError("Invalid input accepted")
    except ValueError:
        pass
print("SYNTHETIC_SEGMENTS_OK")
`;

test("photo segmentation distinguishes depth, shape and perspective from weak or cropped evidence", {
  skip: !process.env.RELAY_TEST_VISION || !process.env.RELAY_TEST_PYTHON,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_PYTHON, [
    "-I","-B","-c",fixture,resolve(process.env.RELAY_TEST_VISION,"packages"),resolve("skills/relay-blender"),
  ], { encoding:"utf8", windowsHide:true, timeout:60000 });
  if (run.error) throw run.error;
  assert.equal(run.status,0,run.stdout+run.stderr);
  assert.match(run.stdout,/^SYNTHETIC_SEGMENTS_OK/m);
});
