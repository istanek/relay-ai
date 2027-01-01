import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync} from "node:fs";
import {join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const vision = process.env.RELAY_TEST_VISION;
const python = process.env.RELAY_TEST_PYTHON;
const skip = !vision || !python ? "Set RELAY_TEST_VISION and RELAY_TEST_PYTHON for the local vision stack" : false;
const modulePath = fileURLToPath(new URL("../skills/relay-blender/", import.meta.url));

function run(checks) {
  const script = `import sys, json, time, hashlib
from pathlib import Path
from types import SimpleNamespace
sys.dont_write_bytecode = True
vision = Path(sys.argv[1])
sys.path.insert(0, sys.argv[2])
sys.path.insert(0, str(vision / "packages"))
import cv2
import numpy as np
from photo_depth import predict_depth, summarize_depth, _prepare
` + checks;
  const result = spawnSync(python, ["-I", "-B", "-c", script, resolve(vision), modulePath],
    {encoding:"utf8", windowsHide:true, timeout:120000});
  assert.equal(result.status, 0, String(result.error || result.stderr || result.stdout));
  return JSON.parse(result.stdout);
}

test("Depth Anything preprocesses oriented BGR as RGB NCHW and preserves aspect", {skip}, () => {
  const result = run(`
bgr = np.full((24, 48, 3), (10, 100, 230), dtype=np.uint8)
static = SimpleNamespace(type="tensor(float)", shape=[1,3,84,84])
tensor, roi = _prepare(bgr, static)
assert tensor.dtype == np.float32 and tensor.flags.c_contiguous
assert list(tensor.shape) == [1,3,84,84] and roi == (21,0,42,84)
np.testing.assert_allclose(tensor[0,:,42,42], ([230,100,10]/np.array([255.]*3) - [.485,.456,.406])/[.229,.224,.225], atol=1e-6)
dynamic = SimpleNamespace(type="tensor(float)", shape=["batch",3,"height","width"])
for image in [bgr, bgr.transpose(1,0,2), bgr[:1]]:
    t, (_, _, h, w) = _prepare(image, dynamic)
    assert max(t.shape) <= 1008 and not (t.shape[2] % 14 or t.shape[3] % 14)
    assert abs(w/h - image.shape[1]/image.shape[0]) < .01
for invalid in [None, bgr[:,:,0], bgr.astype(np.float32), bgr[:0]]:
    try:
        predict_depth(invalid, "missing.onnx")
    except ValueError as exc:
        assert "BGR" in str(exc)
    else:
        raise AssertionError("Invalid input accepted")
print(json.dumps(True))
`);
  assert.equal(result,true);
});

test("static output discards letterboxing, preserves near polarity and handles flat or invalid depth", {skip}, () => {
  const result = run(`
import photo_depth as module
from unittest.mock import patch
image = np.zeros((42,84,3), np.uint8)
node = SimpleNamespace(type="tensor(float)", shape=[1,3,84,84], name="pixel_values")
output = np.full((1,1,84,84), -1000., dtype=np.float32)
output[0,0,21:63] = np.arange(42)[:,None]
with patch.object(module.ort, "InferenceSession") as factory:
    session = factory.return_value
    session.get_inputs.return_value = [node]
    session.get_outputs.return_value = [SimpleNamespace(name="predicted_depth")]
    session.run.return_value = [output]
    depth, receipt = predict_depth(image, module.__file__)
    assert receipt["summary"]["rawP02"] == 0 and receipt["summary"]["rawP98"] == 41
    assert depth[0,0] == 0 and depth[-1,0] == 1
    output.fill(2)
    depth, receipt = predict_depth(image, module.__file__)
    assert receipt["summary"]["flat"] and (depth == .5).all()
    output.fill(np.nan)
    try:
        predict_depth(image, module.__file__)
    except ValueError as exc:
        assert "predicted_depth" in str(exc)
    else:
        raise AssertionError("Invalid prediction accepted")
print(json.dumps(True))
`);
  assert.equal(result,true);
});

test("depth summaries prefer masks, fall back to box centers and preserve unavailable rows", {skip}, () => {
  const rows = run(`
depth = np.full((80,120), .15, dtype=np.float32)
depth[20:60, 12:36] = .87
depth[39,24] = .0
depth[24:56, 42:78] = .45
depth[0:10] = np.nan
box = [.0,.0,1.,1.]
mask = [[.1,.25],[.3,.25],[.3,.75],[.1,.75]]
segments = [dict(id="near", accepted=True, contour=mask, box=box),
            dict(id="rejected", accepted=False, contour=mask, box=box),
            dict(id="invalid", accepted=True, contour=[[.2,.2],[3,4],[.4,.5]], box=box)]
objects = [dict(id=key,box=box) for key in ["rejected","near","invalid","missing"]]
objects += [dict(id="outside", box=[-.3,0,.1,.3]),dict(id="nan", box=[0,0,1,.1])]
rows = summarize_depth(depth, segments, objects)
assert [r["id"] for r in rows] == [obj["id"] for obj in objects]
assert all(r["inverse"] is None for r in summarize_depth(None,segments,objects))
print(json.dumps(rows,allow_nan=False))
`);
  assert.equal(rows[1].method,"mask");
  assert.ok(Math.abs(rows[1].inverse-.87)<1e-5 && rows[1].spread===0 && rows[1].samples>500);
  for(const i of [0,2,3]) {
    assert.equal(rows[i].method,"center");
    assert.ok(Math.abs(rows[i].inverse-.45)<1e-5);
  }
  for(const row of rows.slice(4)) {
    assert.deepEqual(row,{id:row.id,inverse:null,spread:null,samples:0,method:null});
  }
});

test("real local ONNX runs a synthetic 1280 × 854 frame and reports its identity", {
  skip: skip || (!existsSync(join(vision, "depth.onnx")) && "Local depth.onnx unavailable"),
}, t => {
  const receipt = run(`
image = np.empty((854,1280,3), np.uint8)
image[:420] = (195,155,105)
image[420:] = (142,150,158)
cv2.fillConvexPoly(image, np.array([[525,420],[755,420],[1210,853],[70,853]],np.int32), (101,106,108))
for i in [3,2,1,0]:
    x, y = 145 + 113*i, 780 - 98*i
    width = 228 - 54*i
    cv2.rectangle(image, (x-width//2,y-width), (x+width//2,y), (45,75,171), -1)
    cv2.circle(image, (1280-x, y-width//2), width//2, (80,136,68), -1)
path = vision / "depth.onnx"
start = time.perf_counter()
depth, receipt = predict_depth(image, path)
latency = time.perf_counter() - start
assert depth.shape == image.shape[:2] and depth.dtype == np.float32
assert np.isfinite(depth).all() and depth.min() == 0 and depth.max() == 1
assert receipt["sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
assert receipt["bytes"] == path.stat().st_size
assert receipt["high"] == "near" and not receipt["summary"]["flat"]
assert abs(receipt["summary"]["median"] - float(np.median(depth))) < 1e-5
print(json.dumps(dict(receipt, seconds=latency), allow_nan=False))
`);
  assert.deepEqual(receipt.size,[1280,854]);
  assert.deepEqual(receipt.inputShape.slice(0,2),[1,3]);
  t.diagnostic(JSON.stringify(receipt));
});
