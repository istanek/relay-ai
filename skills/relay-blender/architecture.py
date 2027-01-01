"""Rectangular houses in metres. Call validate first, then build in a fresh SceneKit.
Call measure on the returned report after reopening the saved Blender file.
"""
import math
import re


_ROLES = ("wall", "floor", "ceiling", "frame", "glass", "door", "metal", "roof")
_SIDES = ("south", "north", "west", "east")


def _number(value, field, lo, hi):
    if type(value) not in (int, float) or not math.isfinite(value) or not lo <= value <= hi:
        raise ValueError(f"{field} must be between {lo} and {hi}")
    return value


def _items(data, field, limit):
    rows = data.get(field, [])
    if type(rows) is not list or len(rows) > limit or any(type(r) is not dict for r in rows):
        raise ValueError(f"Expected up to {limit} {field}")
    return rows


def _name(row, used):
    key = row.get("id")
    if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,25}", key) or key.lower() in used:
        raise ValueError(f"Use a unique short ASCII id for each opening or partition: {key}")
    used.add(key.lower())
    return key


def _level(row, levels):
    level = row.get("level", 0)
    if type(level) is not int or not 0 <= level < levels:
        raise ValueError("Invalid zero-based floor level")
    return level


def _point(wall, u, v, z):
    return [a + u*b + v*c + h for a, b, c, h in zip(wall["origin"], wall["axis"], wall["normal"], (0, 0, z))]


def _bounds(wall, u0, u1, v0, v1):
    a = _point(wall, u0, v0, 0)
    b = _point(wall, u1, v1, 0)
    return [min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1])]


def _overlap(a, b):
    return min(a[2], b[2]) > max(a[0], b[0]) + 1e-6 and min(a[3], b[3]) > max(a[1], b[1]) + 1e-6


def _reserve(plan, key, level, bounds, kind):
    plan["keepouts"].append(dict(id=key, level=level, bounds=bounds, kind=kind))


def _opening(plan, wall, row, used):
    key = _name(row, used)
    kind = row.get("kind")
    if kind not in ("window", "door"):
        raise ValueError(f"{key} needs a window or door kind")
    door = kind == "door"
    level, exterior, length = wall["level"], wall["exterior"], wall["length"]
    if door and level and exterior:
        raise ValueError("Upper exterior doors require a separate balcony design")
    offset = _number(row.get("offset"), key + ".offset", .065, length)
    width = _number(row.get("width"), key + ".width", .86 if door else .3, min(length, 2 if door else 5))
    sill = _number(row.get("sill", 0 if door else .85), key + ".sill", 0 if door else .1, 0 if door else 2.5)
    height = _number(row.get("height", 2.1 if door else 1.25), key + ".height", 1.94 if door else .3, 5)
    if offset + width > length - .065 or sill + height > plan["clearHeight"] - .065:
        raise ValueError(f"Opening {key} exceeds the wall or trim clearance")
    is_open = row.get("open", door)
    if type(is_open) is not bool or (is_open and not door):
        raise ValueError(f"{key}.open can only open a door")
    thickness = wall["thickness"]
    center = _point(wall, offset + width/2, thickness/2, sill + height/2)
    if door:
        # Exterior leaves open into the room. Interior leaves open toward the wall normal.
        front, back = (width, 0) if exterior else (.65, width)
        clear = _bounds(wall, offset, offset + width, -front, thickness + back)
        clear = [max(0, clear[0]), max(0, clear[1]), min(plan["width"], clear[2]), min(plan["depth"], clear[3])]
        if not exterior and is_open and (clear[2]-clear[0] if wall["axis"][1] else clear[3]-clear[1]) < front+back+thickness-.001:
            raise ValueError(f"Door {key} lacks room to open")
        _reserve(plan, key, level, clear, "door")
    gap = dict(id=key, wall=wall["id"], side=wall["side"], level=level, kind=kind, center=center,
               width=width, height=height, offset=offset, sill=sill, open=is_open)
    if door:
        gap["hinge"] = _point(wall, offset+.05, 0 if exterior else thickness, 0)
    plan["openings"].append(gap)
    wall["openings"].append(key)


def _walls(plan, house):
    width, depth = plan["width"], plan["depth"]
    used = {*_SIDES, "stairs", "steps", "slab", "corners", "o"}
    exterior = _items(house, "openings", 96)
    for row in exterior:
        if row.get("side") not in _SIDES:
            raise ValueError("Unknown exterior wall")
        _level(row, plan["levels"])

    def add(side, level, xy, axis, normal, thickness, length, is_outer, cuts):
        key = f"House.L{level}.{side}"
        wall = dict(id=key, object=key, level=level, side=side, origin=[*xy, level*plan["height"]],
                    axis=axis, normal=normal, length=length, thickness=thickness, exterior=is_outer, openings=[])
        plan["walls"].append(wall)
        if not is_outer:
            _reserve(plan, side, level, _bounds(wall, 0, length, 0, thickness), "partition")
        for cut in cuts:
            _opening(plan, wall, cut, used)
        last = None
        for gap in sorted((g for g in plan["openings"] if g["wall"] == key), key=lambda g: g["offset"]):
            if last is not None and gap["offset"] < last + .09:
                raise ValueError(f"Opening {gap['id']} overlaps its neighbor or trim")
            last = gap["offset"] + gap["width"]

    for i in range(plan["levels"]):
        for side, xy, normal in (("south", [0, 0], [0, -1, 0]), ("north", [0, depth], [0, 1, 0]),
                                 ("west", [0, 0], [-1, 0, 0]), ("east", [width, 0], [1, 0, 0])):
            cuts = [o for o in exterior if o["side"] == side and o.get("level", 0) == i]
            add(side, i, xy, [1, 0, 0] if normal[1] else [0, 1, 0], normal, plan["wall"],
                width if normal[1] else depth, True, cuts)
    for row in _items(house, "partitions", 32):
        key = _name(row, used)
        level = _level(row, plan["levels"])
        t = _number(row.get("thickness", .12), key + ".thickness", .08, .5)
        for k in ("start", "end"):
            pair = row.get(k)
            if type(pair) is not list or len(pair) != 2:
                raise ValueError(f"{key}.{k} must be [x,y]")
            _number(pair[0], k + ".x", 0, width)
            _number(pair[1], k + ".y", 0, depth)
        x, y = row["start"]
        dx, dy = row["end"][0] - x, row["end"][1] - y
        cuts = _items(row, "openings", 12)
        if dx >= .3 and dy == 0 and t/2 < y < depth-t/2:
            add(key, level, [x, y-t/2], [1, 0, 0], [0, 1, 0], t, dx, False, cuts)
        elif dy >= .3 and dx == 0 and t/2 < x < width-t/2:
            add(key, level, [x+t/2, y], [0, 1, 0], [-1, 0, 0], t, dy, False, cuts)
        else:
            raise ValueError(f"{key} must increase on one axis and lie inside the house")
    if len(plan["openings"]) > 128:
        raise ValueError("Maximum 128 house openings")


def _stairs(plan, stair):
    if plan["levels"] == 1:
        if stair is not None:
            raise ValueError("Stairs need an upper level")
        return
    if type(stair) is not dict:
        raise ValueError("Multiple levels require stairs")
    width = _number(stair.get("width", 1.05), "stairs.width", .92, 3.5)
    count = math.ceil(plan["height"] / .19)
    run = _number(stair.get("run", .27*count), "stairs.run", .24*count, .42*count)
    x = _number(stair.get("x"), "stairs.x", .025, plan["width"]-width-.025)
    y = _number(stair.get("y"), "stairs.y", .8, plan["depth"]-run-.8)
    plan["stairs"] = dict(x=x, y=y, count=count, width=width, run=run, rise=plan["height"]/count, tread=run/count)
    for i in range(plan["levels"]):
        _reserve(plan, "stairs", i, [x-.025, y-.8, x+width+.025, y+run+.8], "stairs")


def validate(house):
    """Check all geometry parameters before creating any Blender object. Inputs remain unchanged."""
    if type(house) is not dict:
        raise ValueError("Expected a house object")
    width = _number(house.get("width"), "house.width", 2, 60)
    depth = _number(house.get("depth"), "house.depth", 2, 60)
    height = _number(house.get("height", 2.9), "house.height", 2.3, 5)
    wall = _number(house.get("wall", .25), "house.wall", .1, .6)
    slab = _number(house.get("slab", .20), "house.slab", .10, .45)
    levels = house.get("levels", 1)
    if type(levels) is not int or not 1 <= levels <= 4 or height - slab < 2.16:
        raise ValueError("Use 1–4 storeys and at least 2.16 m clear height")
    roof = house.get("roof", "gable")
    if roof not in ("gable", "flat"):
        raise ValueError("Choose gable or flat roof")
    pitch = _number(house.get("pitch", 33), "house.pitch", 12, 57)
    palette = house.get("materials", {})
    if type(palette) is not dict or set(palette) - set(_ROLES) or any(type(v) is not str or not v for v in palette.values()):
        raise ValueError("Invalid architecture material aliases")
    plan = dict(width=width, depth=depth, bounds=[0, 0, width, depth], levels=levels, height=height, wall=wall, slab=slab,
                clearHeight=height-slab, roof=roof, pitch=pitch, materials={role: palette.get(role, role) for role in _ROLES},
                walls=[], openings=[], keepouts=[], stairs=None)
    _walls(plan, house)
    _stairs(plan, house.get("stairs"))
    plan["beams"] = []
    for row in _items(house, "beams", 32):
        if set(row) - {"level", "x", "width", "drop"}:
            raise ValueError("Unexpected beam parameter")
        level = _level(row, levels)
        size = _number(row.get("width", .18), "beam.width", .06, .48)
        drop = _number(row.get("drop", .23), "beam.drop", .05, min(.65, height-slab-2.1))
        x = _number(row.get("x"), "beam.x", size/2, width-size/2)
        span = [x-size/2,0,x+size/2,depth]
        if any(k["level"] == level and k["kind"] in ("stairs","partition") and _overlap(span,k["bounds"])
               for k in plan["keepouts"]):
            raise ValueError("Beam intersects stairs or partition")
        if any(b["level"] == level and _overlap(span,b["bounds"]) for b in plan["beams"]):
            raise ValueError("Beam overlap")
        plan["beams"].append(dict(level=level, x=x, width=size, drop=drop, bounds=span))
    doors = {g["id"]: g for g in plan["openings"] if g["kind"] == "door"}
    for i, a in enumerate(plan["keepouts"]):
        for b in plan["keepouts"][:i]:
            if a["level"] != b["level"] or not _overlap(a["bounds"], b["bounds"]):
                continue
            if a["kind"] == b["kind"] == "partition":
                # Perpendicular intersections are allowed. Parallel overlaps double up the wall.
                axis = {w["side"]:w["axis"] for w in plan["walls"] if not w["exterior"]}
                if axis[a["id"]] != axis[b["id"]]:
                    continue
                raise ValueError(f"Overlapping partitions {a['id']} and {b['id']}")
            if a["kind"] == b["kind"] == "door":
                # The rectangular approach areas may overlap when the actual leaf sweeps are disjoint.
                u, v = doors[a["id"]], doors[b["id"]]
                if math.dist(u["hinge"], v["hinge"]) > u["width"] + v["width"] - .19:
                    continue
            if any(k["kind"] == "door" and other["kind"] == "partition" and doors[k["id"]]["side"] == other["id"]
                   for k, other in ((a,b), (b,a))):
                continue
            raise ValueError(f"Blocked path or door swing between {a['id']} and {b['id']}")
    return plan


def _frame(geo, wall, gap):
    group = f"House.L{gap['level']}.O.{gap['id']}"
    a, w, h, z = (gap[key] for key in ("offset", "width", "height", "sill"))
    t, c, mid = wall["thickness"], a + w/2, z + h/2

    def piece(name, u, v, dz, su, sv, sz, role="frame", solid=False, bevel=.002):
        size = (su, sv, sz) if wall["axis"][0] else (sv, su, sz)
        geo.box(group, name, _point(wall, u, v, dz), size, role, solid, bevel)

    for i, sign in enumerate((-1, 1)):
        piece("Jamb"+str(i), c+sign*(w/2-.022), t/2, mid, .044, t+.014, h, solid=True)
        for j, v in enumerate((-.012, t+.012)):
            piece(f"Trim{i}.{j}", c+sign*(w/2+.011), v, mid, .067, .021, h, bevel=.003)
        piece("Header"+str(i), c, (-.012, t+.012)[i], z+h+.014, w+.094, .021, .073)
    piece("Lintel", c, t/2, z+h-.023, w-.088, t+.014, .046, solid=True)
    if gap["kind"] == "window":
        piece("Sill", c, t/2-.028, z-.016, w+.113, t+.17, .032, solid=True)
        piece("Bottom", c, t/2, z+.028, w-.088, .09, .056)
        piece("Glass", c, t/2, mid, w-.088, .009, h-.093, "glass", True, 0)
        if w >= .8:
            piece("Mullion", c, t/2, mid, .05, .084, h-.092)
        if h >= .85:
            piece("Transom", c, t/2, z+h*.68, w-.088, .071, .036)
        return
    if wall["exterior"]:
        piece("Landing", c, t+.6, -.09, w+.42, 1.24, .18, "floor", True, .007)
    # Anchor open leaves against the jamb, leaving the center of the doorway clear.
    side = -1 if wall["exterior"] else 1
    hinge, length = a+.05, w-.10
    v = 0 if side < 0 else t

    def leaf(name, u, d, zc, su, sd, sz, role="door", solid=False):
        if gap["open"]:
            piece(name, hinge+d, v+side*u, zc, sd, su, sz, role, solid)
        else:
            piece(name, hinge+u, v-side*.025+d, zc, su, sd, sz, role, solid)

    leaf("Leaf", length/2, 0, (h-.033)/2, length, .044, h-.065, solid=True)
    for i, sign in enumerate((-1, 1)):
        for j in range(3):
            leaf(f"Inset{i}.{j}", length/2, sign*.024, (j+.5)*(h-.04)/3,
                 length-.17, .01, (h-.04)/3-.115)
        leaf("Latch"+str(i), length-.058, sign*.047, 1.005, .029, .054, .029, "metal")
        leaf("Handle"+str(i), length-.107, sign*.075, 1.005, .126, .022, .021, "metal")


def _make_wall(geo, p, wall):
    key, t = wall["id"], wall["thickness"]
    cuts = sorted((g for g in p["openings"] if g["wall"] == key), key=lambda g: g["offset"])
    spec = dict(length=wall["length"], height=p["clearHeight"], depth=t, revision=1, openings=[
        dict(id=g["id"], offsetMm=g["offset"]*1000, widthMm=g["width"]*1000,
             sillMm=g["sill"]*1000, heightMm=g["height"]*1000) for g in cuts])
    vertical = wall["axis"][1] == 1
    obj = geo.kit.wall(key, spec, p["materials"]["wall"], wall["origin"], 90 if vertical else 0)
    if wall["normal"][0] == 1 or wall["normal"][1] == -1:
        obj.scale.y = -1
    geo.record(obj)
    # Wall geometry from SceneKit has no UVs until the plan establishes its axes.
    uv = obj.data.uv_layers.new(name="UVMap")
    for poly in obj.data.polygons:
        axes = [i for i in range(3) if abs(poly.normal[i]) < .5]
        for j in poly.loop_indices:
            vertex = obj.data.vertices[obj.data.loops[j].vertex_index]
            uv.data[j].uv = tuple(vertex.co[i]/2 for i in axes)
    last = 0
    intervals = []
    for gap in cuts:
        _frame(geo, wall, gap)
        if gap["kind"] == "door":
            intervals.append((last, gap["offset"]-.041))
            last = gap["offset"]+gap["width"]+.041
    intervals.append((last, wall["length"]))
    for i, (start, end) in enumerate(intervals):
        size = (.017, end-start, .079) if vertical else (end-start, .017, .079)
        for j, v in enumerate([-.0085] if wall["exterior"] else [-.0085, t+.0085]):
            geo.box(key + ".Trim", f"Base{i}.{j}", _point(wall, (start+end)/2, v, .04), size, "frame")


def _deck(geo, p, level):
    w, d, t = p["width"], p["depth"], p["wall"]
    st, top = p["stairs"], p["levels"]
    h, slab = level*p["height"], p["slab"]
    group = f"House.L{level}.Slab"
    spans = [(-t, -t, w+t, d+t)]
    if 0 < level < top:
        x, y = st["x"], st["y"]
        u, v = x + st["width"], y + st["run"]
        spans = [(-t, -t, x, d+t), (u, -t, w+t, d+t), (x, -t, u, y), (x, v, u, d+t)]
    for i, (x0, y0, x1, y1) in enumerate(spans):
        x, y, dx, dy = (x0+x1)/2, (y0+y1)/2, x1-x0, y1-y0
        geo.box(group, f"Core{i}", (x, y, h-(slab+.018)/2), (dx, dy, slab-.018), "ceiling", True, 0)
        geo.box(group, f"Surface{i}", (x, y, h-.009), (dx, dy, .018), "floor" if level < top else "roof", True, 0)
    if level < top:
        for i, (x, y) in enumerate(((-t/2, -t/2), (w+t/2, -t/2), (-t/2, d+t/2), (w+t/2, d+t/2))):
            geo.box(f"House.L{level}.Corners", str(i), (x, y, h+p["clearHeight"]/2),
                    (t, t, p["clearHeight"]), "wall", True, 0)


def _stairwell(geo, p, level):
    x, y, w, run, n, rise, tread = (p["stairs"][k] for k in ("x", "y", "width", "run", "count", "rise", "tread"))
    h, z = p["height"], level*p["height"]
    group = f"House.L{level}.Steps"
    for j in range(n):
        ty, tz = y+j*tread, z+(j+1)*rise
        geo.box(group, f"Tread{j}", (x+w/2, ty+tread/2, tz-.021), (w, tread, .042), "floor", True, .002)
        geo.box(group, f"Riser{j}", (x+w/2, ty+.018, tz-(rise+.042)/2), (w, .028, rise-.042), "door", True, .001)
    for i, u in enumerate((x+.036, x+w-.036)):
        start, end = (u, y, z), (u, y+run, z+h)
        for j in range(n+1):
            geo.rail(group, f"Baluster{i}.{j}", (u, y+j*tread, z+j*rise), (u, y+j*tread, z+j*rise+1.02), .016, "metal")
        for j, (dz, r, mat) in enumerate(((0, .052, "door"), (.48, .013, "metal"), (1.02, .033, "frame"))):
            geo.rail(group, f"Rail{i}.{j}", (u, start[1], start[2]+dz), (u, end[1], end[2]+dz), r, mat)
    if level < p["levels"]-2:
        return
    # Guard the two long sides and the downward-facing end. The exit landing stays open.
    for i, (u, v, a, b) in enumerate(((x,y,x,y+run), (x+w,y,x+w,y+run), (x,y,x+w,y))):
        count = math.ceil(math.hypot(a-u,b-v)/.21)
        for j in range(count+1):
            cx, cy = u+(a-u)*j/count, v+(b-v)*j/count
            geo.rail(group, f"Guard{i}.{j}", (cx, cy, z+h), (cx, cy, z+h+1.02), .013, "metal")
        geo.rail(group, f"Guard{i}.Cap", (u, v, z+h+1.02), (a, b, z+h+1.02), .033, "frame")


def _roof(geo, p):
    w, d, t = p["width"], p["depth"], p["wall"]
    z = p["height"] * p["levels"]
    group = "House.Roof"
    if p["roof"] == "flat":
        for i, b in enumerate((-t, d+t)):
            geo.box(group, f"CapN{i}", (w/2, b, z+.07), (w+2*t+.1, .10, .14), "metal", True)
        for i, a in enumerate((-t, w+t)):
            geo.box(group, f"CapW{i}", (a, d/2, z+.07), (.10, d+2*t, .14), "metal", True)
        return
    theta = math.radians(p["pitch"])
    ridge = z+(w/2+t)*math.tan(theta)
    for i, b in enumerate((-t, d)):
        verts = [(x, y, h) for y in (b, b+t) for x,h in ((-t,z), (w+t,z), (w/2,ridge))]
        faces = [(0,1,2), (5,4,3), (0,3,4,1), (2,1,4,5), (0,2,5,3)]
        obj = geo.kit.mesh(group, f"{group}.Gable{i}", verts, faces, p["materials"]["wall"], collision=True, uv_scale=2)
        geo.record(obj)
    width, length = w/2+t+.36, d+2*t+.72
    for i, sign in enumerate((-1,1)):
        x, h = w/2+sign*width/2, ridge-width*math.tan(theta)/2
        panel = geo.box(group, f"Plane{i}", (x, d/2, h+.062/math.cos(theta)),
                        (width/math.cos(theta)+.13, length, .125), "roof", True, .003)
        panel.rotation_euler.y = sign*theta
        for j, y in enumerate((d/2-length/2, d/2+length/2)):
            bar = geo.box(group, f"Fascia{i}.{j}", (x, y, h+.015),
                          (width/math.cos(theta)+.08, .045, .18), "frame", False, .004)
            bar.rotation_euler.y = sign*theta
        eave = w/2+sign*width
        low = ridge-width*math.tan(theta)
        geo.box(group, f"Gutter{i}", (eave, d/2, low-.021), (.12, length, .11), "metal")
    geo.rail(group, "Ridge", (w/2, d/2-length/2, ridge+.09), (w/2, d/2+length/2, ridge+.09), .095, "roof")


class _Geometry:
    def __init__(self, kit, plan):
        self.kit, self.plan = kit, plan
        self.objects = []

    def record(self, obj):
        self.objects.append(obj.name)
        return obj

    def box(self, group, key, center, size, role, solid=False, bevel=.002):
        return self.record(self.kit.box(group, group+"."+key, center, size, self.plan["materials"][role],
                                        collision=solid, bevel=bevel, uv_scale=2))

    def rail(self, group, key, a, b, radius, role):
        return self.record(self.kit.bar(group, group+"."+key, a, b, radius, self.plan["materials"][role],
                                        sides=12, collision=True))


def build(kit, house):
    """Build only in an empty House namespace. Keeps unrelated objects and settings untouched."""
    import bpy
    plan = validate(house)
    if any(obj.name.startswith("House.") for obj in bpy.data.objects) or any(k.startswith("House.") for k in kit.groups):
        raise ValueError("House namespace in use, create a new working copy")
    if abs(bpy.context.scene.unit_settings.scale_length - 1) > 1e-6:
        raise ValueError("Use one Blender unit per metre")
    missing = set(plan["materials"].values()) - set(kit.materials)
    if missing:
        raise ValueError("Missing house materials: " + ", ".join(sorted(missing)))
    geo = _Geometry(kit, plan)
    for wall in plan["walls"]:
        _make_wall(geo, plan, wall)
    for level in range(plan["levels"]+1):
        _deck(geo, plan, level)
        if level < plan["levels"]-1:
            _stairwell(geo, plan, level)
    for i, beam in enumerate(plan["beams"]):
        z = beam["level"] * plan["height"] + plan["clearHeight"] - beam["drop"]/2
        geo.box("House.Beams", f"Timber{i}", (beam["x"], plan["depth"]/2, z),
                (beam["width"], plan["depth"], beam["drop"]), "door", True, .005)
    _roof(geo, plan)
    plan["objects"] = geo.objects
    plan["measurement"] = measure(plan)
    if not plan["measurement"]["passed"]:
        raise ValueError("Architecture readback failed: " + str(plan["measurement"]["issues"][:4]))
    return plan


def measure(report):
    """Measure evaluated wall faces, opening edges, floors and stairs against the supplied plan."""
    import bpy
    from mathutils.bvhtree import BVHTree
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    scene = bpy.context.scene
    checks, issues = [], []
    missing = [k for k in report.get("objects", []) if k not in scene.objects or scene.objects[k].hide_render]
    if missing:
        issues.append("Missing or hidden: " + ", ".join(missing[:8]))

    def check(key, expected, actual):
        delta = None if actual is None else round(actual - expected, 6)
        checks.append(dict(id=key, expected=expected, measured=None if actual is None else round(actual, 6), delta=delta))
        if delta is None or abs(delta) > .001:
            issues.append(key)

    def mesh(name):
        obj = scene.objects.get(name)
        if not obj or obj.type != "MESH" or obj.hide_render:
            return None
        obj = obj.evaluated_get(graph)
        vertices = [obj.matrix_world @ v.co for v in obj.data.vertices]
        return BVHTree.FromPolygons(vertices, [p.vertices[:] for p in obj.data.polygons]) if vertices else None

    check("metres", 1, scene.unit_settings.scale_length)
    for wall in report["walls"]:
        tree = mesh(wall["object"])
        if not tree:
            issues.append(wall["id"])
            continue
        def depth(u, z):
            return tree.ray_cast(_point(wall, u, -.20, z), wall["normal"], wall["thickness"]+.35)[3]
        for j, u in enumerate((.025, wall["length"]-.025)):
            check(wall["id"]+".face"+str(j), .20, depth(u, 1))
        for gap in (g for g in report["openings"] if g["wall"] == wall["id"]):
            a, w, z, h = (gap[k] for k in ("offset", "width", "sill", "height"))
            if depth(a+w/2, z+h/2) is not None:
                issues.append(gap["id"]+".blocked")
            if gap["kind"] == "door":
                # Check through the complete scene, including the leaf and its approach.
                # These samples complement the separate functional capsule test in UE.
                hits = 0
                for lateral in (-.27, 0, .27):
                    for height in (.1, .9, 1.7):
                        start = _point(wall, a+w/2+lateral, -.42, height)
                        hit = scene.ray_cast(graph, start, wall["normal"], distance=wall["thickness"]+.84)
                        hits += int(hit[0])
                check(gap["id"]+".obstructions", 0 if gap["open"] else 9, hits)
            for label, edge, sign, horizontal in (("left",a,1,True), ("right",a+w,-1,True),
                                                   ("head",z+h,-1,False), ("sill",z,1,False)):
                if not horizontal and edge == 0:
                    if depth(a+w/2, .002) is not None:
                        issues.append(gap["id"]+".threshold")
                    continue
                # Bracket each expected transition with a known solid side and an empty side.
                solid, empty = edge-sign*.035, edge+sign*.035
                def hit(x):
                    return (depth(x,z+h/2) if horizontal else depth(a+w/2,x)) is not None
                if not hit(solid) or hit(empty):
                    check(gap["id"]+"."+label, edge, None)
                    continue
                for _ in range(13):
                    mid = (solid+empty)/2
                    if hit(mid):
                        solid = mid
                    else:
                        empty = mid
                check(gap["id"]+"."+label, edge, (solid+empty)/2)
    st = report["stairs"]
    for level in range(report["levels"]+1):
        z, prefix = level*report["height"], f"House.L{level}."
        cut = 0 < level < report["levels"]
        for i in range(4 if cut else 1):
            name = prefix+f"Slab.Surface{i}"
            tree = mesh(name)
            if tree:
                center = scene.objects[name].matrix_world.translation
                point = tree.ray_cast((center.x,center.y,z+.5),(0,0,-1),1)[0]
                check(name, z, point.z if point else None)
            else:
                issues.append(name)
        if level < report["levels"]-1:
            x = st["x"]+st["width"]/2
            for j in range(st["count"]):
                name = prefix+f"Steps.Tread{j}"
                tree = mesh(name)
                y = st["y"]+(j+.5)*st["tread"]
                top = z+(j+1)*st["rise"]
                point = tree.ray_cast((x,y,top+.5),(0,0,-1),1)[0] if tree else None
                check(name, top, point.z if point else None)
                # Probe overhead clearance including the floor cutout.
                if scene.ray_cast(graph, (x, y, top+.01), (0,0,1), distance=1.84)[0]:
                    issues.append(name+".headroom")
    return dict(passed=not issues, checks=checks, issues=issues)
