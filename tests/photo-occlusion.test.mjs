import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const checks = `import sys,json
from copy import deepcopy
sys.dont_write_bytecode = True
sys.path.insert(0,sys.argv[-1])
from photo_fit import fit
from photo_occlusion import optimize
from photo_space import Space,joint_warnings

observation = dict(id="observed",box=[.52,.40,.65,.59],confidence=.91)
wall = dict(id="wall",kind="wood",p=[80,140,900,830],depth=9.)
window = dict(id="opening",kind="window",ref="observed",parent="wall",offset=.07)
front = dict(id="front",kind="stone",p=[450,300,770,670],depth=8.65)
trim = dict(id="trim",kind="metal",parent="front",offset=.032,p=[675,351,735,611])
seam = dict(id="neighbor",kind="tile",p=[770,300,830,670],depth=8.65)

def check(*parts,obs=observation,extra=None,expect=False):
    features = dict(type="exterior",width=1500,height=1000,objects=[obs]+(extra or []))
    draft,initial = fit(dict(parts=list(parts)),features)
    copy = deepcopy(draft)
    out,report = optimize(draft,features)
    assert copy==draft and optimize(draft,features)==(out,report)
    json.dumps([out,report],allow_nan=False)
    assert report["adjusted"]==(["front"] if expect else []),(parts,report)
    before,after = Space(draft,features),Space(out,features)
    for a,b in zip(draft["parts"],out["parts"]):
        assert a==b or (a["id"]=="front" and dict(a,depth=b["depth"])==b)
        p,q = before.geometry(a)[1],after.geometry(b)[1]
        for u,v in zip(p,q):
            assert .999999<=v[1]/u[1]<=1.180001
            assert all(abs(u[k]/u[1]-v[k]/v[1])<1e-8 for k in (0,2))
    assert not joint_warnings(out,features,after.planes)
    if expect:
        assert report["checks"][0]["after"]==1 and report["checks"][0]["before"]==0
        assert after.planes["front"](580,490)>after.planes["wall"](580,490)
        assert abs(after.planes["front"](705,481)-after.planes["trim"](705,481)-.032)<1e-6
    return after.planes,report

_,flat = check(wall,window,front,trim,expect=True)
planes,pivot = check(wall,dict(window,kind="door"),front,trim,seam,expect=True)
for y in (300,477,670):
    assert abs(planes["front"](770,y)-planes["neighbor"](770,y))<1e-6
for flag in ("measured","locked","fixed"):
    check(wall,window,dict(front,**{flag:True}))
    check(wall,window,front,dict(trim,**{flag:True}))
for obs in (dict(observation,confidence=.62),dict(observation,box=[0,.4,.65,.59]),
            dict(observation,truncated=True),dict(observation,occluded=True)):
    check(wall,window,front,obs=obs)
check(wall,window,dict(front,depth=4.5))
check(wall,window,dict(front,depth=9.8))
check(wall,window,front,dict(front,id="second",depth=8.47))
check(wall,window,front,seam,dict(seam,id="cap",p=[450,220,770,300]))
check(wall,window,dict(front,ref="other"),extra=[dict(id="other",box=[.45,.30,.77,.67])])
print("OCCLUSION="+json.dumps([flat,pivot]))
`;

test("exterior visibility recovers observed openings without changing seams, fixed geometry or other observed faces", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^OCCLUSION=/m);
});
