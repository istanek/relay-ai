"""Local Depth Anything V2 inference and object-level relative inverse depth."""

import hashlib
import math
import os
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort


# V2 Small uses a ViT with 14-pixel patches. Cap the long side of dynamic
# inputs to bound attention memory for panoramic or unusually tall photos.
_PATCH, _SHORT, _MAX_SIDE = 14, 518, 1008
_MEAN = np.array([.485, .456, .406], dtype=np.float32)
_STD = np.array([.229, .224, .225], dtype=np.float32)


def _prepare(image, node):
    shape = node.shape
    if len(shape) != 4 or any(isinstance(v, int) and v != n for v, n in zip(shape[:2], (1, 3))):
        raise ValueError("Expected one NCHW image with three channels")
    if node.type not in ("tensor(float)", "tensor(float16)"):
        raise ValueError("Expected floating point model input")
    h, w = image.shape[:2]
    fixed_h, fixed_w = [v if isinstance(v, int) else None for v in shape[-2:]]
    if any(v is not None and not 1 <= v <= 2048 for v in (fixed_h, fixed_w)):
        raise ValueError("Invalid model image dimensions")
    if fixed_h or fixed_w:
        scale = min((fixed_h or _MAX_SIDE) / h, (fixed_w or _MAX_SIDE) / w)
    else:
        scale = min(_SHORT / min(h, w), _MAX_SIDE / max(h, w))

    def patches(length):
        return min(_MAX_SIDE, max(_PATCH, math.ceil(round(length * scale) / _PATCH) * _PATCH))

    rows, cols = fixed_h or patches(h), fixed_w or patches(w)
    rh, rw = min(rows, max(1, round(h * scale))), min(cols, max(1, round(w * scale)))
    top, left = (rows - rh) // 2, (cols - rw) // 2
    resized = cv2.resize(image, (rw, rh), interpolation=cv2.INTER_CUBIC)
    padded = cv2.copyMakeBorder(resized, top, rows-rh-top, left, cols-rw-left, cv2.BORDER_REPLICATE)
    rgb = cv2.cvtColor(padded, cv2.COLOR_BGR2RGB).astype(np.float32)
    rgb = (rgb / 255.0 - _MEAN) / _STD
    dtype = np.float16 if node.type == "tensor(float16)" else np.float32
    tensor = np.ascontiguousarray(rgb.transpose(2, 0, 1)[None], dtype=dtype)
    return tensor, (top, left, rh, rw)


def predict_depth(image, model_path):
    """Return a float32 map in photo coordinates and a JSON-compatible receipt.

    Values are relative to this frame. Higher values indicate nearer surfaces.
    Only the explicitly supplied ONNX bytes are used, with no external data files.
    """
    if (not isinstance(image, np.ndarray) or image.dtype != np.uint8 or image.ndim != 3 or
            image.shape[2] != 3 or not 1 <= image.shape[0] * image.shape[1] <= 40_000_000):
        raise ValueError("Expected a nonempty uint8 BGR photo up to 40 megapixels")
    path = Path(model_path)
    if not path.is_file() or not 0 < path.stat().st_size <= 512 * 1024**2:
        raise ValueError("Expected a local ONNX model up to 512 MiB")
    model = path.read_bytes()
    options = ort.SessionOptions()
    options.intra_op_num_threads = min(8, os.cpu_count() or 1)
    provider = "CPUExecutionProvider"
    session = ort.InferenceSession(model, sess_options=options, providers=[provider])
    nodes = session.get_inputs()
    if len(nodes) != 1 or "predicted_depth" not in {out.name for out in session.get_outputs()}:
        raise ValueError("Expected one image input and a predicted_depth output")
    tensor, (top, left, rh, rw) = _prepare(image, nodes[0])
    output, = session.run(["predicted_depth"], {nodes[0].name: tensor})
    model_hash, model_size = hashlib.sha256(model).hexdigest(), len(model)
    # Release the session before allocating and taking percentiles of the full photo.
    del session, model
    plane = np.asarray(output, dtype=np.float32)
    if (plane.ndim not in (2, 3, 4) or any(v != 1 for v in plane.shape[:-2]) or
            not plane.size or not np.isfinite(plane).all()):
        raise ValueError("Invalid predicted_depth output")
    plane = plane.reshape(plane.shape[-2:])
    if plane.shape != tensor.shape[-2:]:
        plane = cv2.resize(plane, tensor.shape[-2:][::-1], interpolation=cv2.INTER_LINEAR)
    h, w = image.shape[:2]
    depth = cv2.resize(plane[top:top+rh, left:left+rw], (w, h), interpolation=cv2.INTER_LINEAR)
    low, middle, high = map(float, np.percentile(depth, [2, 50, 98]))
    flat = high - low <= 1e-6 * max(abs(low), abs(high), 1.0)
    if flat:
        depth.fill(.5)
    else:
        depth -= low
        depth /= high - low
        np.clip(depth, 0, 1, out=depth)
    details = {
        "sha256": model_hash, "bytes": model_size, "provider": provider,
        "inputShape": list(tensor.shape), "outputShape": list(output.shape), "size": [w, h],
        "high": "near",
        "summary": {"rawP02": low, "rawP98": high, "flat": flat,
                    "median": .5 if flat else (middle - low) / (high - low)},
    }
    return depth, details


def _normalized(values, shape):
    try:
        coords = np.asarray(values, dtype=np.float64)
    except (TypeError, ValueError, OverflowError):
        return None
    if coords.shape == shape and np.all((coords >= 0) & (coords <= 1)):
        return coords
    return None


def _mask_samples(depth, contour):
    if not isinstance(contour, (list, tuple, np.ndarray)) or not 3 <= len(contour) <= 8192:
        return None
    points = _normalized(contour, (len(contour), 2))
    if points is None:
        return None
    h, w = depth.shape
    points = points * (w, h)
    if cv2.contourArea(points.astype(np.float32)) < 1:
        return None
    x, y = np.floor(points.min(axis=0)).astype(int)
    right, bottom = np.ceil(points.max(axis=0)).astype(int)
    crop = depth[y:bottom, x:right]
    mask = np.zeros(crop.shape, np.uint8)
    # Pixel centers, with four fractional bits for thin parts of the silhouette.
    local = np.rint((points - (x, y) - .5) * 16).astype(np.int32)
    cv2.fillPoly(mask, [local], 1, shift=4)
    inner = cv2.erode(mask, None, borderType=cv2.BORDER_CONSTANT, borderValue=0)
    if cv2.countNonZero(inner) >= 16:
        mask = inner
    return crop[mask != 0]


def _center_samples(depth, box):
    bounds = _normalized(box, (4,))
    if bounds is None:
        return None
    left, top, right, bottom = bounds
    if left >= right or top >= bottom:
        return None
    # Use the middle 40% of each dimension to reduce background contamination.
    h, w = depth.shape
    dx, dy = .3 * (right - left), .3 * (bottom - top)
    return depth[math.floor((top+dy)*h):math.ceil((bottom-dy)*h),
                 math.floor((left+dx)*w):math.ceil((right-dx)*w)]


def summarize_depth(depth, segments, objects):
    """Median and interquartile range per observation, preserving object order."""
    if depth is not None and (not isinstance(depth, np.ndarray) or depth.ndim != 2 or not depth.size):
        raise ValueError("Expected a 2D depth map")
    masks = {s["id"]: s for s in segments if s.get("accepted") is True and "id" in s}
    rows = []
    for obj in objects:
        key = obj["id"]
        row = dict(id=key, inverse=None, spread=None, samples=0, method=None)
        rows.append(row)
        if depth is None:
            continue
        segment = masks.get(key, {})
        for method in ("mask", "center"):
            values = (_mask_samples(depth, segment.get("contour")) if method == "mask" else
                      _center_samples(depth, obj.get("box", segment.get("box"))))
            if values is None:
                continue
            values = values[(values >= 0) & (values <= 1)]
            if values.size:
                q1, median, q3 = np.percentile(values, [25, 50, 75])
                row.update(inverse=float(median), spread=float(q3 - q1),
                           samples=int(values.size), method=method)
                break
    return rows
