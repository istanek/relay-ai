"""Small, deterministic repairs to untrusted layout proposals. No file or editor access."""
import math
import furniture


_TOPS = {"table", "coffee_table", "desk", "nightstand", "dresser", "kitchen", "island",
         "wardrobe", "bookshelf"}
_CONTACT = .001 + 1e-8


def overlap(a, b):
    return min(a[2], b[2]) > max(a[0], b[0]) + 1e-6 and min(a[3], b[3]) > max(a[1], b[1]) + 1e-6


def rect(item):
    low, high = furniture.bounds(item)
    return low[:2] + high[:2]


def _number(value, lo, hi):
    return type(value) in (float, int) and lo <= value <= hi and math.isfinite(value)


def _point(value):
    return isinstance(value, (tuple, list)) and len(value) == 3 and all(_number(v, -1000, 1000) for v in value)


def _crosses(origin, delta, low, high, radius=0):
    """Segment vs expanded slabs in 2D (swept player footprint) or 3D (near-camera ray)."""
    enter, leave = 0., 1.
    for a, d, lo, hi in zip(origin, delta, low, high):
        lo, hi = lo-radius+1e-8, hi+radius-1e-8
        if abs(d) < 1e-12:
            if not lo < a < hi:
                return False
            continue
        t0, t1 = (lo-a)/d, (hi-a)/d
        enter, leave = max(enter, min(t0, t1)), min(leave, max(t0, t1))
        if enter >= leave:
            return False
    return True


def _player_path(player, plan):
    if (not isinstance(player, dict) or not _point(player.get("at"))
            or not _number(player.get("yaw"), -360, 360)):
        raise ValueError("Invalid PlayerStart pose")
    x, y, z = player["at"]
    if not .88 <= z <= .98:
        raise ValueError("Start at capsule centre 0.88 to 0.98 m above the ground floor")
    heading = math.radians(player["yaw"])
    start = x, y
    motion = .7*math.cos(heading), .7*math.sin(heading)
    for a, d, extent in zip(start, motion, (plan["width"], plan["depth"])):
        if min(a, a+d) < .32-1e-8 or max(a, a+d) > extent-.32+1e-8:
            raise ValueError("Blocked PlayerStart or forward probe")
    for zone in plan["keepouts"]:
        b = zone["bounds"]
        if zone["level"] == 0 and _crosses(start, motion, b[:2], b[2:], .32):
            raise ValueError("Blocked PlayerStart or forward probe")
    return start, motion, z+.88


def _camera_paths(cameras):
    if not isinstance(cameras, list) or len(cameras) > 12:
        raise ValueError("Invalid list of cameras")
    for camera in cameras:
        if (not isinstance(camera, dict) or not _point(camera.get("location"))
                or not _point(camera.get("target")) or not _number(camera.get("fov"), 10, 145)):
            raise ValueError("Invalid camera pose")
        start = camera["location"]
        direction = [b-a for a, b in zip(start, camera["target"])]
        length = math.hypot(*direction)
        if length < .05:
            raise ValueError("Camera target is too close")
        # Match the Director's near-obstruction check without clearing the entire sight line.
        yield str(camera.get("id", "camera")), start, [v*.23/length for v in direction]


def _on_wall(item, plan, level):
    """The back of the frame must touch a solid wall face, including either side of a partition."""
    angle = math.radians(item["yaw"])
    nx, ny = -math.sin(angle), math.cos(angle)
    x, y, z = item["at"]
    w, depth, h = item["size"]
    for wall in plan["walls"]:
        if wall["level"] != level:
            continue
        u, v, _ = wall["normal"]
        dot = u*nx + v*ny
        if abs(dot-1) < 1e-10:
            face = 0
        elif not wall["exterior"] and abs(dot+1) < 1e-10:
            face = wall["thickness"]
        else:
            continue
        ox, oy, oz = wall["origin"]
        dx, dy = x-ox + nx*depth/2, y-oy + ny*depth/2
        if abs(dx*u+dy*v-face) > _CONTACT:
            continue
        along = dx*wall["axis"][0] + dy*wall["axis"][1]
        if along-w/2 < -1e-6 or along+w/2 > wall["length"]+1e-6:
            continue
        frame = [along-w/2, z-oz, along+w/2, z-oz+h]
        for gap in plan["openings"]:
            a, b = gap["offset"], gap["sill"]
            if gap["wall"] == wall["id"] and overlap(frame, [a-.045, b-.045, a+gap["width"]+.045, b+gap["height"]+.045]):
                break
        else:
            return True
    return False


def _supports(rows, plan, pinned):
    """Only flat floor-standing tops support accessories. Contact tolerance is one millimetre."""
    children, linked, tops, elevated = {}, set(), [], []
    story = plan["height"]
    for item in rows:
        z = item["at"][2]
        floor = round(z/story)*story
        if item["kind"] == "pendant":
            top = z + item["size"][2]
            ceiling = round((top-plan["clearHeight"])/story)*story + plan["clearHeight"]
            if abs(top-ceiling) > _CONTACT:
                raise ValueError(item["id"] + " must hang from the ceiling")
        elif item["kind"] != "picture":
            if abs(z-floor) > _CONTACT:
                elevated.append(item)
            elif item["kind"] in _TOPS:
                tops.append(item)
    for item in elevated:
        parents = [p for p in tops if furniture.supports(p, item)]
        if len(parents) != 1:
            raise ValueError(item["id"] + " has no unique supporting surface or would overhang it")
        parent = parents[0]
        children.setdefault(parent["id"], []).append(item)
        linked.add(item["id"])
        if item["id"] in pinned:
            pinned.add(parent["id"])
    return children, linked


def fit(spec, plan):
    rows = furniture.validate(spec.get("items", []))
    opt = spec.get("repair", {})
    if not isinstance(opt, dict) or set(opt)-{"step", "maxMove", "locked"}:
        raise ValueError("Invalid repair fields")
    step, limit = opt.get("step", .08), opt.get("maxMove", .8)
    if not _number(step, .025, .5) or not _number(limit, 0, 2.5) or limit/step > 28+1e-8:
        raise ValueError("Invalid repair radius or step")
    locked = opt.get("locked", [])
    if not isinstance(locked, list) or len(locked) > len(rows) or not all(isinstance(s, str) for s in locked):
        raise ValueError("Expected locked to be a list of item IDs")
    pinned = set(locked)
    if len(pinned) != len(locked) or pinned - {r["id"] for r in rows}:
        raise ValueError("Unknown or duplicate locked item")
    story = plan["height"]
    start, motion, head = _player_path(spec.get("player"), plan)
    cameras = list(_camera_paths(spec.get("cameras", [])))
    children, linked = _supports(rows, plan, pinned)
    n = math.floor(limit/step + 1e-8)
    offsets = [(i*step, j*step) for i in range(-n, n+1) for j in range(-n, n+1)
               if 0 < math.hypot(i, j)*step <= limit+1e-8]
    offsets.sort(key=lambda d: (math.hypot(*d), abs(d[1]), d))
    placed, edits = [], []

    def issue(group):
        for item in group:
            low, high = furniture.bounds(item)
            box = low[:2] + high[:2]
            z = low[2]
            level = math.floor((z+_CONTACT)/story)
            if (min(box[:2]) < -1e-6 or box[2] > plan["width"]+1e-6 or box[3] > plan["depth"]+1e-6 or
                    level < 0 or level >= plan["levels"] or high[2] > level*story+plan["clearHeight"]+_CONTACT):
                return "building envelope"
            if item["kind"] == "picture" and not _on_wall(item, plan, level):
                return "solid wall support"
            for b in plan.get("beams", []):
                if (b["level"] == level and high[2] > level*story+plan["clearHeight"]-b["drop"]+_CONTACT
                        and overlap(box, b["bounds"])):
                    return "ceiling beam"
            for k in plan["keepouts"]:
                if k["level"] == level and overlap(box, k["bounds"]):
                    return k["id"]
            if item["kind"] != "rug" and z < head and _crosses(start, motion, low[:2], high[:2], .32):
                return "PlayerStart"
            for name, origin, ray in cameras:
                if _crosses(origin, ray, low, high):
                    return "camera " + name
            for other, b in placed:
                if overlap(box, b) and furniture.conflicts([other, item]):
                    return other["id"]
        return None

    for item in sorted((i for i in rows if i["id"] not in linked), key=lambda x: x["id"] not in pinned):
        group = [item, *children.get(item["id"], [])]
        originals = [i["at"][:] for i in group]
        # A sub-millimetre penetration of a tabletop would still fail mesh collision checks.
        # Correct it explicitly, preserving a locked accessory's exact pose.
        top = item["at"][2] + item["size"][2]
        for child in group[1:]:
            if child["at"][2] < top-1e-8 and child["id"] not in pinned:
                child["at"][2] = top
        reason = issue(group)
        if reason:
            for dx, dy in ([] if item["id"] in pinned else offsets):
                for child, (px, py, _) in zip(group, originals):
                    child["at"] = [px+dx, py+dy, child["at"][2]]
                if not issue(group):
                    break
            else:
                raise ValueError(f'{item["id"]} conflicts with {reason}. Replan it or move a nearby unlocked object.')
        edits.extend(dict(id=c["id"], reason=reason or "support contact", before=a, after=c["at"])
                     for c, a in zip(group, originals) if a != c["at"])
        placed.extend((i, rect(i)) for i in group)
    conflicts = furniture.conflicts(rows)
    if conflicts:
        raise ValueError("Unresolved overlaps: "+str(conflicts[:4]))
    return rows, edits
