import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

// Only synthetic contours. Run in Blender so the solver sees the shipped NumPy version.
const checks = `import json, sys, unittest
from copy import deepcopy
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[-1])
from photo_fit import fit
from photo_space import Space, joint_warnings

features = dict(width=640, height=480, objects=[])

def face(name, p, depth):
    return dict(id=name, kind="solid", p=p, depth=depth)

class DepthFit(unittest.TestCase):
    def test_zero_area_tail_and_actual_crossing(self):
        from photo_shapes import _plane, _area
        _, rim = _plane([(0,3,0),(1,3,0),(1,3,2),(4,3,2),(4,3,0)], "horizontal")
        self.assertEqual(len(rim), 4)
        self.assertAlmostEqual(abs(_area(rim)), 6., delta=1e-6)  # mathutils uses float32
        with self.assertRaisesRegex(ValueError, "Crossed"):
            _plane([(0,3,0),(4,3,3),(0,3,3),(2,3,0)], "horizontal")

    def test_curves_keep_their_vertices_within_the_solid_builders_limit(self):
        import math
        from photo_space import points
        from photo_shapes import build
        space = Space({}, features)
        for n in (19, 64, 65):
            rim = [[500+60*math.cos(i*math.tau/n), 500+200*math.sin(i*math.tau/n)] for i in range(n)]
            part = face("arc"+str(n), rim, 3.)
            if n>64:
                with self.assertRaises(ValueError):
                    points(part, None)
                continue
            self.assertEqual(len(points(part, None)), n)
            kind, corners, thick, color, opts = space.geometry(part)
            self.assertEqual(len(corners), n)
            meshes = build(kind,part["id"],corners,color,thick,opts)
            self.assertTrue(any(len(o.data.polygons) for o in meshes))

    def solve(self, *parts):
        source = dict(parts=list(parts))
        original = deepcopy(source)
        fitted, stats = fit(source, features)
        self.assertEqual(source, original)
        self.assertEqual(fit(source, features), (fitted, stats))
        json.dumps((fitted, stats), allow_nan=False)
        self.assertLessEqual(stats["afterRmsM"], stats["beforeRmsM"])
        self.assertLessEqual(stats["afterMaxM"], stats["beforeMaxM"])
        before, after = Space(source, features), Space(fitted, features)
        for raw, adjusted in zip(parts, fitted["parts"], strict=True):
            if raw["id"] in stats["adjusted"]:
                self.assertEqual(adjusted, dict(raw, depth=adjusted["depth"]))
            else:
                self.assertEqual(adjusted, raw)
            a, b = before.geometry(raw)[1], after.geometry(adjusted)[1]
            for p, q in zip(a, b, strict=True):
                self.assertTrue(.55 <= q[1]/p[1] <= 1.8)
                for axis in (0, 2):
                    self.assertAlmostEqual(p[axis]/p[1], q[axis]/q[1], places=10)
        return stats, after.planes

    def test_split_seam(self):
        # Two short pieces meet the long edge and each other at a T junction.
        stats, planes = self.solve(face("wall", [0,10,400,300], 9),
                                   face("left", [0,300,200,350], 5),
                                   face("right", [200,300,400,350], 6))
        self.assertEqual(stats["joints"], 3)
        self.assertEqual(stats["beforeMaxM"], 4)
        self.assertLess(stats["afterMaxM"], .01)
        for x, name in [(0,"left"), (200,"left"), (200,"right"), (400,"right")]:
            self.assertAlmostEqual(planes["wall"](x,300), planes[name](x,300), delta=.01)

    def test_overlapping_silhouettes_and_distant_occluders(self):
        for contour in ([50,50,450,450], [51,51,451,451], [[450,450],[450,50],[50,50],[50,450]]):
            stats, _ = self.solve(face("front", [50,50,450,450], 5), face("back", contour, 9))
            self.assertEqual(stats["joints"], 0)
            self.assertEqual(stats["adjusted"], [])
        stats, _ = self.solve(face("near", [0,0,200,200], 3), face("far", [200,0,600,200], 45))
        self.assertEqual(stats["skipped"], 1)
        self.assertEqual(stats["adjusted"], [])

    def test_ground_and_attached_parts(self):
        floor = face("floor", [0,700,400,850], "ground")
        wall = face("wall", [0,300,400,700], 7)
        glass = dict(id="glass", kind="window", p=[50,350,300,500], parent="wall", offset=.08)
        lamp = dict(id="lamp", kind="glow", p=[90,390,110,410], parent="glass", offset=.04)
        stats, planes = self.solve(floor, wall, glass, lamp)
        self.assertEqual(stats["adjusted"], ["wall"])
        for x in (0,400):
            self.assertAlmostEqual(planes["wall"](x,700), planes["floor"](x,700), delta=.01)
        self.assertAlmostEqual(planes["wall"](175,425) - planes["glass"](175,425), .08)
        self.assertAlmostEqual(planes["glass"](100,400) - planes["lamp"](100,400), .04)
        raw = joint_warnings(dict(parts=[floor,wall]), features, {"floor","wall"})
        self.assertEqual(len(raw), 1)
        self.assertAlmostEqual(raw[0]["depthDifferenceM"], stats["beforeMaxM"], delta=.001)

    def test_excessive_correction_is_damped(self):
        floor = face("ground", [0,700,400,850], "ground")
        wall = face("panel", [0,300,400,700], 3)
        stats, planes = self.solve(wall, floor)
        self.assertGreater(planes["ground"](100,700), 3*1.8)
        self.assertGreater(planes["panel"](100,700), 3)
        self.assertGreater(stats["afterMaxM"], 1)
        self.assertLess(stats["afterMaxM"], stats["beforeMaxM"])

suite = unittest.defaultTestLoader.loadTestsFromTestCase(DepthFit)
if not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful():
    raise RuntimeError("Photo depth regressions failed")
print("VERIFIED_PHOTO_FIT")
`;

test("Blender fits split seams, preserves depth layers and bounds parent and ground corrections", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /VERIFIED_PHOTO_FIT/);
});
