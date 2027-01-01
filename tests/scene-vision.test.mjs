import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tempWorkspace } from "./helpers.mjs";

// Exercise the bundled NumPy and Blender's actual pinhole projection together, with no external images.
const regressions = `import json, math, sys, unittest
from copy import deepcopy
import bpy
import numpy as np
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[-1])
import vision
from scene_kit import SceneKit

scene = bpy.context.scene
width, height = scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
kit = SceneKit()
target = (4.6, 4.1, 1.3)
measured = [(2, 2, 0), (6, 2.5, 0), (5, 5, 2.55), (3, 5, .82), (6, 4, 1.21),
            (4.5, 3.2, 2), (2.1, 3, 1.5)]
foot, top = [4, 2.5, 0], [4.1, 2.8, 1.14]

def camera(name, pos, digest):
    obj = kit.camera(name, pos, target, 83)
    bpy.context.view_layer.update()
    def observe(xyz):
        u, v, depth = world_to_camera_view(scene, obj, Vector(xyz))
        assert depth > 0 and 0 < u < 1 and 0 < v < 1, (name, xyz, u, v, depth)
        return dict(uv=[u, 1-v])

    marks = [dict(observe(p), xyz=p) for p in measured]
    # The independent check is deliberately inaccurate. Including it in fitting would bias the pose.
    marks[-1]['check'] = True
    marks[-1]['uv'][0] += 1.25/width
    source = dict(type="interior", sha256=digest*64, width=width, height=height, objects=[
        dict(id="table", confidence=.91, floor=observe(foot)["uv"]),
    ])
    seed = dict(location=[pos[0]+.12, pos[1]-.08, pos[2]+.075], target=[4.5, 4.3, 1.38], fov=83)
    return dict(id=name, source=source, controls=marks, seed=seed, maxErrorPx=2), observe

left, first = camera("left", (2, -3, 1.7), "a")
right, second = camera("right", (10, 0, 1.9), "b")
right["render"] = False
tracks = dict(foot=dict(views=dict(left=dict(feature="table", anchor="floor")), planeZ=0),
              top=dict(views=dict(left=first(top), right=second(top))))

def drawing_mark(x, y):
    # Synthetic perspective-distorted floor plan. These coefficients map metres to normalized pixels.
    d = 1+.016*x+.013*y
    return dict(uv=[(.09+.085*x+.015*y)/d, (.93-.008*x-.121*y)/d])

controls = [dict(drawing_mark(x,y), xy=[x,y]) for x,y in [(0,0), (1,5), (5,0), (8,5.25), (9,2.4)]]
controls.append(dict(drawing_mark(6,3), xy=[6.013,3], check=True))
plan = dict(source=dict(type="plan", width=2048, height=1536, sha256="d"*64), controls=controls,
            outline=[drawing_mark(0,0), drawing_mark(10.4,6.09)],
            points=dict(edge=drawing_mark(5.2,4.1), shelf=dict(drawing_mark(2,3), z=.9)))
spec = dict(house={}, vision=dict(plan=plan, views=[left, right], tracks=tracks),
            items=[dict(id="bench", landmark="foot", span=["foot", "edge"], size=[1, .6, .9])])

class Vision(unittest.TestCase):
    def test_photographic_modes_preserve_camera_registration(self):
        for mode in ("interior", "exterior", "photo"):
            src = dict(left["source"], type=mode, dimensions=[])
            view = dict(left, source=src)
            _, camera, stats = vision.fit_camera(view)
            np.testing.assert_allclose(camera["location"], (2,-3,1.7), atol=2e-5)
            self.assertEqual(stats["source"], src["sha256"])
            with self.assertRaisesRegex(ValueError, "hashed"):
                vision.drawing(dict(plan, source=src))
            with self.assertRaisesRegex(ValueError, "metric"):
                vision.fit_camera(dict(view, source=dict(src, dimensions=[dict(mm=100)])))
        with self.assertRaisesRegex(ValueError, "hashed"):
            vision.fit_camera(dict(left, source=dict(left["source"], type="video")))

    def test_blender_pose_and_held_out_error(self):
        for view, origin in [(left, (2,-3,1.7)), (right, (10,0,1.9))]:
            ray, result, stats = vision.fit_camera(view)
            np.testing.assert_allclose(result["location"], origin, atol=2e-5)
            forward = (Vector(target)-Vector(origin)).normalized()
            np.testing.assert_allclose(np.subtract(result["target"], result["location"]), forward, atol=4e-6)
            self.assertEqual(stats["source"], view["source"]["sha256"])
            self.assertEqual(stats["heldOut"], 1)
            self.assertAlmostEqual(stats["maxErrorPx"], 1.25, delta=.002)
            self.assertAlmostEqual(stats["rmsPx"], 1.25/math.sqrt(len(measured)), delta=.002)
            np.testing.assert_allclose(ray({"uv":[.5,.5]})[1], forward, atol=4e-6)
            with self.assertRaisesRegex(ValueError, "Reprojection"):
                vision.fit_camera(dict(view, maxErrorPx=1))

    def test_metric_plan_and_held_out_error(self):
        project, stats = vision.drawing(plan)
        self.assertEqual(stats["source"], "d"*64)
        self.assertEqual(stats["heldOut"], 1)
        self.assertAlmostEqual(stats["maxErrorM"], .013)
        np.testing.assert_allclose(project(drawing_mark(10.4,6.09)), [10.4,6.09], atol=1e-8)
        with self.assertRaisesRegex(ValueError, "tolerance"):
            vision.drawing(dict(plan, toleranceM=.01))
        with self.assertRaisesRegex(ValueError, "conflicts"):
            vision.reconstruct(dict(spec, house=dict(width=10.6)))
        swapped = dict(plan, outline=list(reversed(plan["outline"])))
        with self.assertRaisesRegex(ValueError, "origin"):
            vision.reconstruct(dict(spec, vision=dict(plan=swapped)))

    def test_plane_triangulation_and_item_binding(self):
        before = deepcopy(spec)
        out, report = vision.reconstruct(spec)
        self.assertEqual(spec, before)
        json.dumps((out, report), allow_nan=False)
        self.assertEqual(out["house"], dict(width=10.4, depth=6.09))
        self.assertEqual([c["id"] for c in out["cameras"]], ["left"])
        self.assertEqual(set(report["views"]), {"left","right"})
        for key, xyz in dict(foot=foot, top=top, edge=[5.2,4.1,0], shelf=[2,3,.9]).items():
            np.testing.assert_allclose(report["points"][key], xyz, atol=2e-5)
        self.assertEqual({e["id"] for e in report["estimates"]}, {"foot", "top"})
        self.assertLess(max(e["rayErrorM"] for e in report["estimates"]), 1e-5)
        bench, = out["items"]
        self.assertNotIn("landmark", bench)
        self.assertNotIn("span", bench)
        np.testing.assert_allclose(bench["at"], foot, atol=2e-5)
        self.assertEqual(bench["size"], [2, .6, .9])
        self.assertAlmostEqual(bench["yaw"], math.degrees(math.atan2(1.6,1.2)), delta=.001)

    def test_invalid_correspondences(self):
        for rows, reason in [
            (controls[:3]+controls[-1:], "four"),
            ([dict(uv=[x/10, .4], xy=[x,0]) for x in range(5)], "Degenerate"),
        ]:
            with self.assertRaisesRegex(ValueError, reason):
                vision.drawing(dict(plan, controls=rows))
        bad_views = [
            (dict(seed=dict(left["seed"], fov=175)), "seed"),
            (dict(seed=dict(left["seed"], target=left["seed"]["location"])), "seed"),
            (dict(controls=left["controls"][:3]+left["controls"][-1:]), "non-collinear"),
            (dict(controls=[dict(uv=[.5,.5], xyz=[x,2,0]) for x in range(6)]), "non-collinear"),
            (dict(controls=left["controls"]+[dict(uv=[.5,.5], xyz=[2,-6,1])]), "behind"),
            (dict(source=dict(left["source"], width=0)), "dimensions"),
            (dict(source=dict(left["source"], sha256="x"*64)), "hashed"),
            (dict(source=plan["source"]), "hashed"),
        ]
        for change, reason in bad_views:
            with self.assertRaisesRegex(ValueError, reason):
                vision.fit_camera(dict(left, **change))

    def test_feature_evidence(self):
        obj = dict(id="door", confidence=.9, box=[.1,.2,.3,.8])
        for anchor, xy in [("center",[.2,.5]), ("bl",[.1,.8]), ("tr",[.3,.2])]:
            np.testing.assert_allclose(vision.uv(dict(feature="door",anchor=anchor), dict(objects=[obj])), xy)
        for objects in [[], [obj,obj], [dict(obj, confidence=.49)], [dict(obj, box=[.1,.3,.1,.4])]]:
            with self.assertRaises(ValueError):
                vision.uv(dict(feature="door"), dict(objects=objects))
        for xy in [[1.1,.5], [.5,-.001], [math.nan,.5], [.5]]:
            with self.assertRaises(ValueError):
                vision.uv(dict(uv=xy), {})

    def test_degenerate_sight_lines_and_bindings(self):
        for track, reason in [
            (dict(views=dict(left=first(foot))), "two views"),
            (dict(tracks["top"], planeZ=1), "one ray"),
            (dict(tracks["foot"], planeZ=3), "behind"),
            (dict(views=dict(left=first(top), right=second(foot))), "Inconsistent"),
        ]:
            with self.assertRaisesRegex(ValueError, reason):
                vision.reconstruct(dict(vision=dict(views=[left,right], tracks=dict(target=track))))
        horizontal = (np.array([0.,0.,1.]), np.array([1.,0.,0.]))
        with self.assertRaisesRegex(ValueError, "parallel"):
            vision.intersect([horizontal], 0)
        with self.assertRaisesRegex(ValueError, "baseline"):
            vision.intersect([horizontal, horizontal])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            vision.reconstruct(dict(vision=dict(views=[left,left])))
        with self.assertRaisesRegex(ValueError, "Ambiguous"):
            vision.reconstruct(dict(spec, vision=dict(spec["vision"], tracks=dict(edge=tracks["foot"]))))
        for item, reason in [(dict(landmark="foot",at=foot), "explicit"), (dict(span=["foot","top"]), "horizontal")]:
            with self.assertRaisesRegex(ValueError, reason):
                vision.reconstruct(dict(spec, items=[item]))

suite = unittest.defaultTestLoader.loadTestsFromTestCase(Vision)
if not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful():
    raise RuntimeError("Blender vision regressions failed")
print("VERIFIED_VISION")
`;

test("Blender registers synthetic plan and camera observations and rejects degenerate evidence", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, t => {
  const temp = tempWorkspace();
  t.after(() => temp.cleanup());
  const script = join(temp.path, "vision_regressions.py");
  writeFileSync(script, regressions);
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python", script, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /VERIFIED_VISION/);
});
