"""Read-only geometric checks of a reopened Relay indoor scene, in millimetres."""
import math
import numpy as np
from mathutils.bvhtree import BVHTree

SEATS = {"chair", "banquette", "lounge"}
FLOOR = SEATS | {"cabinet", "dining_table", "floor_lamp", "vase", "rug"}
WALLS = ("left", "right", "front", "back")
TOLERANCE = 5


def _world(obj):
    """Use original vertices and actual transforms, independent of placement claims."""
    local = np.empty(3*len(obj.data.vertices), dtype=np.float32)
    obj.data.vertices.foreach_get("co", local)
    matrix = np.asarray(obj.matrix_world, dtype=float)
    return 1000 * (local.reshape(-1,3) @ matrix[:3,:3].T + matrix[:3,3])


def _bounds(meshes):
    return (np.minimum.reduce([xyz.min(axis=0) for _,xyz in meshes]),
            np.maximum.reduce([xyz.max(axis=0) for _,xyz in meshes]))


def _tree(meshes):
    vertices, faces = [], []
    for obj,xyz in meshes:
        start = len(vertices)
        vertices.extend(xyz.tolist())
        faces.extend(tuple(start+i for i in p.vertices) for p in obj.data.polygons)
    return BVHTree.FromPolygons(vertices,faces)


def _stem_gap(meshes):
    """A missing stem leaves a vertical interval crossed by no physical edge."""
    spans = []
    for obj,xyz in meshes:
        edges = np.empty(len(obj.data.edges)*2, dtype=np.int32)
        obj.data.edges.foreach_get("vertices",edges)
        spans.extend(np.sort(xyz[edges,2].reshape(-1,2), axis=1).tolist())
    if not spans:
        return None
    spans.sort()
    high, gap = spans[0][1], 0.
    for a,b in spans:
        gap = max(gap,a-high)
        high = max(high,b)
    return gap


def audit(scene, geometry, features):
    """Compare visible shell faces against independent totals and test mesh support."""
    room = geometry.get("room")
    if not room:
        return None
    issues, uncertainty = [], [
        "Original meshes only. Modifiers, individual feet and load-bearing strength are not verified.",
        "Seat contacts are surface intersections. Lamp checks use vertical edge coverage.",
    ]
    measured = {}
    chains = {c["id"]:c["totalMm"] for c in features.get("inputs",{}).get("chains",[])}
    placements = room.get("placements",{})
    parts = geometry.get("parts",{})
    layer = scene.view_layers[0]
    objects = [o for o in layer.objects if o.type == "MESH" and len(o.data.polygons)
               and o.visible_camera and not o.hide_render and o.visible_get(view_layer=layer)
               and any(not c.hide_render for c in o.users_collection)]

    def meshes(prefix):
        root = prefix.rstrip(".")
        return [(o,_world(o)) for o in objects if o.name == root or o.name.startswith(root+".")]

    # The faces pointing into the room are opposite extrema on each pair.
    faces, walls = {}, {}
    for key,axis,side in (("left",0,1), ("right",0,0), ("front",1,1),
                          ("back",1,0), ("floor",2,1), ("ceiling",2,0)):
        group = meshes("Room."+key+".")
        if not group:
            issues.append("Missing visible room "+key)
            continue
        bounds = _bounds(group)
        faces[key] = float(bounds[side][axis])
        if key in WALLS:
            walls[key] = bounds

    for axis,a,b in (("width","left","right"), ("length","front","back"), ("height","floor","ceiling")):
        chain = room.get("fromChains",{}).get(axis)
        if chain is None:
            uncertainty.append(axis+" checked against declared size only")
        expected = chains.get(chain) if chain is not None else room[axis]*1000
        actual = faces[b]-faces[a] if a in faces and b in faces else None
        error = actual-expected if actual is not None and expected is not None else None
        passed = error is not None and math.isfinite(error) and abs(error) <= TOLERANCE+.001
        measured[axis] = dict(actualMm=actual, expectedMm=expected, errorMm=error, chain=chain, passed=passed)
        if expected is None:
            issues.append("Missing source chain for "+axis)
        elif error is not None and not passed:
            issues.append(f"{axis} differs by {error:+.1f} mm")

    for label,i in (("floor",0),("ceiling",1)):
        if label in faces:
            for name,bounds in walls.items():
                gap = faces[label]-bounds[i][2]
                if abs(gap) > TOLERANCE+.001:
                    issues.append(f"{label} vs {name} wall elevation {gap:+.1f} mm")

    seats, unknown = [], []
    checked = 0
    for name,p in placements.items():
        prefix = parts.get(name)
        group = meshes(prefix) if prefix else []
        if not group:
            issues.append(name+" has no visible mesh")
            continue
        kind = p.get("kind") or group[0][0].get("photo_kind")
        if kind is None:
            unknown.append(name)
            continue
        lo,hi = _bounds(group)
        if p.get("on"):
            support=parts.get(p["on"])
            below=meshes(support) if support else []
            if not below:
                issues.append(name+" has no visible support")
            else:
                a,b=_bounds(below)
                gap=lo[2]-b[2]
                if abs(gap)>TOLERANCE+.001:
                    issues.append(f"{name} support gap {gap:+.1f} mm")
                if np.any(np.minimum(hi,b)[:2]<=np.maximum(lo,a)[:2]):
                    issues.append(name+" misses the supporting footprint")
        if kind in FLOOR and not p.get("on") and "floor" in faces:
            gap = lo[2]-faces["floor"]
            if gap > TOLERANCE+.001:
                issues.append(f"{name} floats {gap:.1f} mm above floor")
            elif gap < -TOLERANCE-.001:
                issues.append(f"{name} sinks {-gap:.1f} mm into floor")
        if kind == "pendant" and "ceiling" in faces:
            gap = faces["ceiling"]-hi[2]
            if abs(gap) > TOLERANCE+.001:
                issues.append(f"{name} ceiling gap {gap:+.1f} mm")
        if kind in ("floor_lamp","pendant"):
            gap = _stem_gap(group)
            if gap is None or gap > TOLERANCE+.001:
                issues.append(name+" may have a missing lamp stem")
        if kind in SEATS | {"dining_table","cabinet","floor_lamp"}:
            seats.append((kind,name,lo,hi,group))
        checked += 1

    trees = {}
    for i,(kind,name,lo,hi,group) in enumerate(seats):
        for other,label,a,b,components in seats[:i]:
            if np.min(np.minimum(hi,b)-np.maximum(lo,a)) <= TOLERANCE:
                continue
            for key,items in ((name,group),(label,components)):
                if key not in trees:
                    trees[key] = _tree(items)
            if trees[name].overlap(trees[label]):
                issues.append(f"{label} and {name} may intersect")
    if unknown:
        uncertainty.append(f"{len(unknown)} placement kinds unknown")
    return dict(passed=not issues, issues=issues[:25], issueCount=len(issues), uncertainty=uncertainty,
                measurements=measured, toleranceMm=TOLERANCE, floorMm=faces.get("floor"),
                ceilingMm=faces.get("ceiling"), checkedPlacements=checked)
