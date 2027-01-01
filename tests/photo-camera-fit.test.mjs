import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

// Generate independent reference boxes with Blender's camera, without rendering.
const checks = `import itertools, json, math, sys, unittest
from copy import deepcopy
import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[-1])
from photo_fit import fit_boxes

scene = bpy.context.scene
scene.render.resolution_x, scene.render.resolution_y = 1440, 900
aspect = scene.render.resolution_x / scene.render.resolution_y
camera = bpy.data.objects.new("Camera test", bpy.data.cameras.new("Lens"))
scene.collection.objects.link(camera)
camera.data.sensor_fit = "HORIZONTAL"
camera.data.lens = 18/math.tan(math.radians(57)/2)
camera.location = (.35,-4.75,2.1)
direction = Vector((.12,2.1,1.3)) - camera.location
camera.rotation_euler = direction.to_track_quat("-Z","Y").to_euler()
bpy.context.view_layer.update()

def observation(index, center):
    offsets = itertools.product((-.27,.27), (-.28,.28), (-.4,.4))
    points = [Vector(center)+Vector(v) for v in offsets]
    u,v,z = zip(*(world_to_camera_view(scene,camera,p) for p in points))
    box = [min(u), 1-max(v), max(u), 1-min(v)]
    return dict(id=str(index), points=[list(p) for p in points], box=box)

centers = [(-1.75,1,1.5), (-1,4,2.25), (.2,2,.8), (.2,1.6,2.1),
           (2,2,.65), (2.2,4,1.5), (-1.9,3,.65)]
anchors = [observation(i,c) for i,c in enumerate(centers)]
seed = dict(location=[.7,-5.22,2.44], target=[-.15,1.7,1.82], fov=62)

class CameraFit(unittest.TestCase):
    def test_refinement_rejects_false_correspondence(self):
        wrong = dict(anchors[-1], id="wrong", box=[.74,.81,.9,.96])
        rows = anchors+[wrong]
        original = deepcopy((rows,seed))
        fitted, stats = fit_boxes(rows,seed,aspect)
        json.dumps((fitted,stats), allow_nan=False)
        self.assertEqual((rows,seed), original)
        self.assertTrue(stats["accepted"], stats["reason"])
        self.assertEqual(stats["outliers"], ["wrong"])
        self.assertGreater(stats["after"], stats["before"]+.5)
        self.assertAlmostEqual(stats["after"], sum(r["after"] for r in stats["rows"])/len(rows))
        for box, row in zip(anchors,stats["rows"][:-1],strict=True):
            self.assertEqual(box["id"], row["id"])
            self.assertGreater(row["after"], .95)
            for expected, actual in zip(box["box"],row["projected"],strict=True):
                self.assertAlmostEqual(actual, expected, delta=.002)
        eye = Vector(fitted["location"])
        self.assertLess((eye-camera.location).length, .03)
        self.assertLess((Vector(fitted["target"])-eye).angle(direction), .005)
        self.assertAlmostEqual(fitted["fov"], 57, delta=.2)
        self.assertAlmostEqual(math.dist(fitted["location"],fitted["target"]),
                               math.dist(seed["location"],seed["target"]))

    def test_underconstrained_geometry_preserves_seed(self):
        repeated = [dict(anchors[0],id=str(i)) for i in range(5)]
        hidden = dict(anchors[2], points=[[0,-9,1],[1,-10,2]])
        for rows in ([], anchors[:2], repeated, anchors[:2]+[hidden]):
            fitted, stats = fit_boxes(rows,seed,aspect)
            self.assertEqual(fitted,seed)
            self.assertFalse(stats["accepted"])
            self.assertTrue(stats["reason"])
            self.assertEqual(stats["before"],stats["after"])

    def test_invalid_inputs(self):
        for bad in (dict(anchors[0],box=[0,.4,.1,.4]),
                    dict(anchors[0],points=[[math.nan,0,0],[1,1,1]])):
            with self.assertRaises(ValueError):
                fit_boxes([bad]+anchors[1:],seed,aspect)
        with self.assertRaises(ValueError):
            fit_boxes(anchors,dict(seed,target=seed["location"]),aspect)

suite = unittest.defaultTestLoader.loadTestsFromTestCase(CameraFit)
if not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful():
    raise RuntimeError("Camera fit regressions failed")
print("VERIFIED_CAMERA_FIT")
`;

test("Blender recovers a perspective camera from object boxes and rejects unreliable anchors", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, () => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /VERIFIED_CAMERA_FIT/);
});
