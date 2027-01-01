"""Metric geometry from registered drawing marks and photographs. No file or network access."""
import math
import re
from copy import deepcopy
import numpy as np


def point(row, n, unit=False):
    a = np.asarray(row, dtype=float)
    if a.shape != (n,) or not np.isfinite(a).all() or (unit and (np.min(a) < 0 or np.max(a) > 1)):
        raise ValueError("Invalid landmark or normalized image coordinate")
    return a


def feature(source, name):
    found = [o for o in source.get("objects", []) if o["id"] == name]
    if len(found) != 1 or not .5 <= found[0]["confidence"] <= 1:
        raise ValueError("Missing, ambiguous or low-confidence feature " + name)
    return found[0]


def uv(mark, source):
    if "uv" in mark:
        return point(mark["uv"], 2, True)
    obj = feature(source, mark["feature"])
    anchor = mark.get("anchor", "center")
    if anchor == "floor":
        return point(obj.get("floor"), 2, True)
    left, top, right, bottom = point(obj["box"], 4, True)
    if left >= right or top >= bottom:
        raise ValueError("Empty feature bounds")
    corners = {"tl": (left, top), "tr": (right, top), "bl": (left, bottom), "br": (right, bottom),
               "center": ((left + right) / 2, (top + bottom) / 2)}
    return point(corners[anchor], 2, True)


def get_image(record, expected):
    src = record["source"]
    allowed = (expected,) if isinstance(expected, str) else expected
    if src.get("type") not in allowed or not re.fullmatch("[0-9a-f]{64}", src["sha256"]):
        raise ValueError("Expected a hashed image evidence record")
    if src["type"] != "plan" and src.get("dimensions"):
        raise ValueError("Photographs cannot provide metric dimensions")
    if not all(type(src[k]) is int and 8 <= src[k] <= 65536 for k in ("width", "height")):
        raise ValueError("Invalid image dimensions")
    if len(src.get("objects", [])) > 128 or len(record.get("controls", [])) > 256:
        raise ValueError("Split large evidence sets")
    return src


def drawing(plan):
    """Fit pixel-to-floor homography. Separate check points are excluded from fitting."""
    source = get_image(plan, "plan")
    rows, values = [], []
    for mark in plan["controls"]:
        if mark.get("check"):
            continue
        u, v = uv(mark, source)
        x, y = point(mark["xy"], 2)
        rows.extend([[u,v,1,0,0,0,-x*u,-x*v], [0,0,0,u,v,1,-y*u,-y*v]])
        values.extend([x, y])
    if len(rows) < 8:
        raise ValueError("Provide at least four plan correspondences")
    coef, _, rank, _ = np.linalg.lstsq(rows, values, rcond=None)
    h = np.append(coef, 1).reshape(3, 3)
    if rank != 8 or np.linalg.cond(h) > 1e7:
        raise ValueError("Degenerate plan markers")

    def project(mark):
        p = h @ np.append(uv(mark, source), 1)
        if abs(p[2]) < 1e-8:
            raise ValueError("Point on the drawing horizon")
        return p[:2] / p[2]

    errors = [float(np.linalg.norm(project(m) - point(m["xy"], 2))) for m in plan["controls"]]
    tol = plan.get("toleranceM", .02)
    if not .0001 <= tol <= .5 or max(errors) > tol:
        raise ValueError("Plan registration exceeds tolerance")
    report = {"source": source["sha256"], "maxErrorM": max(errors), "heldOut": sum(bool(m.get("check")) for m in plan["controls"])}
    return project, report


def basis(params):
    heading, pitch = params[3:5]
    forward = np.array([math.cos(heading) * math.cos(pitch), math.sin(heading) * math.cos(pitch), math.sin(pitch)])
    right = np.array([math.sin(heading), -math.cos(heading), 0])
    return np.stack((right, np.cross(right, forward), forward))


def fit_camera(record):
    """Refine a level-roll calibrated pinhole camera from a seed, with an independent error gate."""
    src = get_image(record, ("interior", "exterior", "photo"))
    size = np.array([src["width"], src["height"]])
    seed = record["seed"]
    pos = point(seed["location"], 3)
    f = point(seed["target"], 3) - pos
    if not 10 <= seed["fov"] <= 150 or np.linalg.norm(f[:2]) < .001:
        raise ValueError("Invalid camera seed")
    params = np.array([*pos, math.atan2(f[1], f[0]), math.atan2(f[2], np.linalg.norm(f[:2]))])
    focal = size[0] / (2 * math.tan(math.radians(seed["fov"]) / 2))
    marks = record.get("controls", [])
    fit = np.array([not m.get("check") for m in marks], dtype=bool)
    xyz = np.array([point(m["xyz"], 3) for m in marks])
    pixels = np.array([uv(m, src) * size for m in marks])
    if sum(fit) < 4 or np.linalg.matrix_rank(xyz[fit] - xyz[fit].mean(axis=0)) < 2:
        raise ValueError("Four non-collinear photo markers required")

    def residual(p):
        loc = (xyz - p[:3]) @ basis(p).T
        if np.min(loc[:, 2]) < .02:
            raise ValueError("Landmark behind camera")
        return loc[:, :2] * [focal, -focal] / loc[:, 2:] + size / 2 - pixels

    loss = lambda p: residual(p)[fit].ravel()
    damping = .001
    for _ in range(45):
        r = loss(params)
        jac = np.stack([(loss(params + v) - r) / 1e-6 for v in np.eye(5) * 1e-6], axis=1)
        if np.linalg.cond(jac) > 1e7:
            raise ValueError("Poorly constrained camera")
        # Damped, robust least squares limits the influence of a misplaced observation.
        weights = 1 / np.maximum(1, abs(r) / 8.)
        normal = jac.T @ (weights[:, None] * jac)
        dp = np.linalg.solve(normal + damping * np.diag(np.diag(normal)), -jac.T @ (weights * r))
        if np.linalg.norm(dp) < 1e-8:
            break
        try:
            better = np.linalg.norm(loss(params + dp)) < np.linalg.norm(r)
        except ValueError:
            better = False
        if better:
            params += dp
            damping *= .5
        else:
            damping *= 5
    errs = np.linalg.norm(residual(params), axis=1)
    if not 0 < record.get("maxErrorPx", 8) <= 128 or max(errs) > record.get("maxErrorPx", 8):
        raise ValueError("Reprojection exceeds tolerance at a photo marker (%.2f px)" % max(errs))
    rotation = basis(params)
    location = params[:3]

    def ray(mark):
        a,b = (uv(mark, src) - .5) * size / focal
        d = rotation.T @ [a, -b, 1.]
        return location, d / np.linalg.norm(d)

    camera = dict(id=record["id"], location=location.tolist(), target=(location + rotation[2]).tolist(), fov=seed["fov"])
    return ray, camera, dict(source=src["sha256"], maxErrorPx=float(max(errs)), heldOut=int(sum(~fit)),
                              rmsPx=float(np.sqrt(np.mean(errs**2))))


def intersect(rays, z=None, tolerance=.05):
    if z is not None:
        if len(rays) != 1 or not math.isfinite(z):
            raise ValueError("A known plane needs one ray")
        o, d = rays[0]
        if abs(d[2]) < 1e-4:
            raise ValueError("Ray parallel to floor")
        result = o + d * ((z - o[2]) / d[2])
    else:
        if len(rays) < 2:
            raise ValueError("Triangulation needs two views or a known plane")
        projection = [np.eye(3) - np.outer(d, d) for o,d in rays]
        if np.linalg.cond(sum(projection)) > 1500:
            raise ValueError("Insufficient camera baseline")
        result = np.linalg.solve(sum(projection), sum(p @ pair[0] for p, pair in zip(projection, rays)))
    error = max(float(np.linalg.norm(np.cross(result - o, d))) for o,d in rays)
    if not 0 < tolerance <= .5 or error > tolerance or any(d @ (result-o) < .02 for o,d in rays):
        raise ValueError("Inconsistent views or intersection behind camera")
    return result, error


def reconstruct(spec):
    """Resolve explicit bindings only. Keep proposals separate from independent measurement requirements."""
    out = deepcopy(spec)
    vision = out.get("vision", {})
    report = {"views": {}, "points": {}, "estimates": []}
    vertices = {}
    if vision.get("plan"):
        plan = vision["plan"]
        xy, report["plan"] = drawing(plan)
        if plan.get("outline"):
            a,b = [xy(p) for p in plan["outline"]]
            if np.linalg.norm(a) > .02 or np.min(b) <= 0:
                raise ValueError("Use plan origin then the opposite corner")
            for name, value in zip(("width", "depth"), b):
                if name in out["house"] and abs(out["house"][name] - value) > plan.get("toleranceM", .02):
                    raise ValueError("Plan conflicts with house " + name)
                out["house"].setdefault(name, round(float(value), 4))
        for key, mark in plan.get("points", {}).items():
            vertices[key] = np.append(xy(mark), mark.get("z", 0))
    views = {}
    for view in vision.get("views", []):
        name = view["id"]
        if name in views:
            raise ValueError("Duplicate view")
        views[name], camera, report["views"][name] = fit_camera(view)
        if view.get("render", True):
            out.setdefault("cameras", []).append(camera)
    for name, track in vision.get("tracks", {}).items():
        if name in vertices:
            raise ValueError("Ambiguous landmark")
        rays = [views[k](mark) for k,mark in track["views"].items()]
        loc, err = intersect(rays, track.get("planeZ"), track.get("toleranceM", .05))
        vertices[name] = loc
        report["estimates"].append(dict(id=name, rayErrorM=err))
    report["points"] = {key:point(v, 3).round(5).tolist() for key,v in vertices.items()}
    for item in out.get("items", []):
        if "landmark" in item:
            if "at" in item:
                raise ValueError("Choose a landmark or explicit position")
            item["at"] = report["points"][item.pop("landmark")]
        if "span" in item:
            a,b = item.pop("span")
            delta = vertices[b] - vertices[a]
            if abs(delta[2]) > .05 or np.linalg.norm(delta[:2]) < .01:
                raise ValueError("Expected a horizontal width")
            item["size"][0] = round(float(np.linalg.norm(delta[:2])), 4)
            item["yaw"] = math.degrees(math.atan2(delta[1], delta[0]))
    return out, report
