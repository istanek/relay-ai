import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const checks = `import sys, json, math, unittest
sys.path[:0] = sys.argv[1:]
import numpy as np
import cv2
from photo_stereo import match_pair, verify_matches, solve_pose

class Stereo(unittest.TestCase):
    def test_texture_matches(self):
        rng = np.random.default_rng(16)
        first = np.zeros((480,720,3),np.uint8)
        second = np.zeros_like(first)
        # A rectified pair of cameras observing surfaces at six depths.
        shifts = [12,47,19,31,9,36]
        for i,dx in enumerate(shifts):
            x,y = 56+240*(i%3), 24+240*(i//3)
            patch = rng.integers(0,256,(175,160,3),dtype=np.uint8)
            patch = cv2.GaussianBlur(patch,(3,3),.65)
            first[y:y+175,x:x+160] = patch
            second[y:y+175,x-dx:x+160-dx] = patch
        result = match_pair(first,second)
        json.dumps(result,allow_nan=False)
        self.assertTrue(result["accepted"],result["reason"])
        pairs = np.asarray(result["pairs"])
        self.assertGreater(len(pairs),30)
        self.assertTrue(np.all((pairs>=0)&(pairs<=1)))
        self.assertLess(np.median(abs(pairs[:,1]-pairs[:,3]))*480,.5)
        shift = np.rint((pairs[:,0]-pairs[:,2])*720)
        self.assertGreater(np.isin(shift,shifts).mean(),.93)
        planar = match_pair(first,np.roll(first,10,axis=1))
        self.assertEqual(planar["status"],"planar")
        self.assertFalse(planar["accepted"])
        blank = np.zeros_like(first)
        self.assertFalse(match_pair(blank,blank)["accepted"])
        self.assertFalse(verify_matches([pairs[0]]*50,first.shape,second.shape)["accepted"])
        noise = rng.random((600,4))
        self.assertFalse(verify_matches(noise,(950,1280),(950,1280))["accepted"])

    def test_pose(self):
        rng = np.random.default_rng(12)
        aspect,angle = 1.5, 64.
        focal = .5/math.tan(math.radians(angle)/2)
        world = rng.uniform((-1.4,3.8,.4),(1.4,8.,2.8),size=(80,3))
        eye = np.array([.56,-.44,1.53])
        def image(pos):
            x,y,z = (world-pos).T
            return np.column_stack((.5+focal*x/y,.5-aspect*focal*z/y))
        pairs = np.column_stack((image(np.array([0.,0.,1.5])),image(eye)))
        pairs[:,2:] += rng.normal(0,.0005,(80,2))
        pairs[:11,2:] = rng.uniform(.1,.9,(11,2))
        verified = verify_matches(pairs,(800,1200),(800,1200))
        self.assertTrue(verified["accepted"],verified["reason"])
        self.assertGreater(len(verified["pairs"]),40)
        hits = world.copy()
        hits[13:17] = np.nan
        result = solve_pose(pairs,hits,aspect)
        json.dumps(result,allow_nan=False)
        self.assertTrue(result["accepted"],result)
        self.assertEqual(result["hitCount"],76)
        self.assertAlmostEqual(result["lensFov"],angle,delta=.7)
        matrix = np.asarray(result["matrixWorld"])
        np.testing.assert_allclose(matrix[:3,3],eye,atol=.04)
        np.testing.assert_allclose(matrix[:3,:3],[[1,0,0],[0,0,-1],[0,1,0]],atol=.01)
        self.assertLess(result["test"]["median"],.002)
        held = result["test"]["indices"]
        self.assertFalse(set(held)&set(result["train"]["indices"]))
        # A nearby wall admits a slightly different pose. A distant room does
        # not, so retain the unconstrained result and explicitly flag it.
        open_room = solve_pose(pairs,hits,aspect,[[-2,-1,.3],[2,1,2.4]])
        self.assertFalse(open_room["cameraOutside"])
        self.assertEqual(open_room["matrixWorld"],result["matrixWorld"])
        bounds = np.array([[-2,-1,.3],[.49,1,2.4]])
        inside = solve_pose(pairs,hits,aspect,bounds)
        self.assertTrue(inside["accepted"],inside)
        self.assertFalse(inside["cameraOutside"])
        self.assertTrue(inside["constrained"])
        center = np.asarray(inside["matrixWorld"])[:3,3]
        self.assertTrue(np.all((bounds[0]<=center)&(center<=bounds[1])))
        self.assertEqual(inside["test"]["indices"],held)
        self.assertLess(inside["test"]["median"],.018)
        outside = solve_pose(pairs,hits,aspect,[[8,-1,.3],[10,1,2.4]])
        self.assertTrue(outside["cameraOutside"])
        self.assertEqual(outside["matrixWorld"],result["matrixWorld"])
        self.assertFalse(outside["boundedAttempt"]["accepted"])
        self.assertEqual(outside["boundedAttempt"]["test"]["indices"],held)
        with self.assertRaises(ValueError):
            solve_pose(pairs,hits,aspect,[[0,0,1],[1,1,0]])
        # Destroy only held-out correspondences. The train set stays the same.
        wrong = pairs.copy()
        wrong[held,2:] = rng.uniform(.05,.95,(len(held),2))
        rejected = solve_pose(wrong,hits,aspect)
        self.assertFalse(rejected["accepted"])
        self.assertEqual(rejected["train"],result["train"])
        self.assertNotIn("matrixWorld",rejected)
        planar = hits.copy()
        planar[:,1] = 4.
        self.assertFalse(solve_pose(pairs,planar,aspect)["accepted"])
        self.assertFalse(solve_pose(pairs[:5],world[:5],aspect)["accepted"])
        self.assertFalse(solve_pose(pairs,np.full_like(world,np.nan),aspect)["accepted"])

if not unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Stereo)).wasSuccessful():
    raise SystemExit(1)
print("VERIFIED_STEREO")
`;

test("two-view geometry rejects planar ambiguity and validates the second Blender camera on unseen hits", {
  skip: !process.env.RELAY_TEST_VISION || !process.env.RELAY_TEST_PYTHON,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_PYTHON, [
    "-I", "-B", "-c", checks, resolve("skills/relay-blender"), join(resolve(process.env.RELAY_TEST_VISION), "packages"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /VERIFIED_STEREO/);
});
