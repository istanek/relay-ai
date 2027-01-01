import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const checks = `import sys, json, math
sys.path[:0] = sys.argv[1:]
import numpy as np
from photo_stereo import solve_pose
from photo_depth_pose import depth_pose

rng = np.random.default_rng(128)
primary = dict(fov=62,horizon=486,aspect=1.5)
aspect = 1.33
world = rng.uniform((-.5,3.5,-.65),(1.25,8.,.65),size=(92,3))
eye = np.array([.83,.34,.11])
def image(xyz,fov,aspect,horizon):
    focal = .5/math.tan(math.radians(fov)/2)
    x,y,z = xyz.T
    return np.column_stack((.5+focal*x/y,horizon/1000-aspect*focal*z/y))
pairs = np.column_stack((image(world,**primary),image(world-eye,56,aspect,500)))
relative = (1/world[:,1]-.07)/.30
hits = world*rng.uniform(.98,1.02,(len(world),1))
hits[:7] *= 1.45
hits[[9,22,61]] = np.nan
raw = solve_pose(pairs,hits,aspect)
def solve(depth,xyz=hits):
    rows = [list(row) if np.isfinite(row).all() else None for row in xyz]
    return depth_pose(pairs,rows,aspect,[[-2,-1,-1],[2,1,1]],depth,primary)

result = solve(relative)
json.dumps(result,allow_nan=False)
assert result["accepted"] and result["method"]=="relative-depth",result
assert result["train"]["indices"]==raw["train"]["indices"]
assert result["meshTest"]["indices"]==result["test"]["indices"]==raw["test"]["indices"]
assert result["meshTest"]["median"]<.01
assert abs(result["calibration"]["scale"]-.30)<.025
assert abs(result["calibration"]["shift"]-.07)<.01
assert abs(result["lensFov"]-56)<1.
np.testing.assert_allclose(np.array(result["matrixWorld"])[:3,3],eye,atol=.04)

# Perturb only held-out geometry. The calibrated cloud and its camera fit
# must be unchanged, but reprojection of the original mesh must now fail.
wrong = hits.copy()
wrong[result["test"]["indices"]] *= 3.
rejected = solve(relative,wrong)
assert not rejected["accepted"] and "matrixWorld" not in rejected
assert rejected["meshTest"]["median"]>.018
for key in ("calibration","train","test"):
    assert rejected[key]==result[key]
assert not solve(1-relative)["accepted"]
assert not solve(np.full(len(world),.5))["accepted"]
assert not solve(relative,np.full_like(hits,np.nan))["accepted"]
print("VERIFIED_DEPTH_POSE")
`;

test("monocular calibration shares held-out points and rejects disagreement with independent mesh hits", {
  skip: !process.env.RELAY_TEST_VISION || !process.env.RELAY_TEST_PYTHON,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_PYTHON, [
    "-I", "-B", "-c", checks, resolve("skills/relay-blender"), join(resolve(process.env.RELAY_TEST_VISION), "packages"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /VERIFIED_DEPTH_POSE/);
});
