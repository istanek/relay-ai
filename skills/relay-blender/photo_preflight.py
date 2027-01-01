"""Check the assembled room against source observations before rendering a trial."""
from collections import Counter
import math

import bpy
import numpy as np
from mathutils import Vector

from photo_object_fit import KINDS, _cloud
from photo_space import iou
from photo_spacing import _bounds, FURNITURE


def _vertices(roots):
    chunks = []
    for obj in roots:
        matrix = np.asarray(obj.matrix_world)
        chunks.append(_cloud([obj]) @ matrix[:3,:3].T + matrix[:3,3])
    return np.concatenate(chunks)


def _project(space, points, dx=0., dy=0.):
    """Project actual vertices, retaining the extent beyond the image borders."""
    x,y,z = points.T
    distance = y+dy
    if distance.min() <= .025:
        return None
    scale = 1/(1000*space.unit*distance)
    u = .5+(x+dx)*scale
    v = space.h/1000-z*space.aspect*scale
    return [float(t) for t in (u.min(),v.min(),u.max(),v.max())]


def _snapshot(space, points, center, box, dx=0., dy=0.):
    bounds = _project(space,points,dx,dy)
    visible = [min(1.,max(0.,v)) for v in bounds] if bounds else None
    score = iou(visible,box)
    return dict(center=[center[0]+dx,center[1]+dy,center[2]],
                bounds=bounds,visible=visible,iou=score)


def _solve(room,item,points,box):
    """Search depth, solving horizontal translation analytically at each depth.

    For a left edge a, all vertices must satisfy
    x + dx >= (a - .5) * focal_width * (y + dy), with one equality.
    A cropped side gives no equality. Use the other side instead.
    """
    space = room.space
    x,y,_ = points.T
    cx,cy,_ = item["center"]
    (left,right),(near,far) = _bounds(room,item)
    low = max(near-cy,.04-y.min())
    high = far-cy
    if low>high or left>right:
        return None
    a,_,c,_ = box
    constraints = []
    if a>.006:
        slope = (a-.5)*1000*space.unit
        constraints.append(((slope*y-x).max(),slope))
    if c<.994:
        slope = (c-.5)*1000*space.unit
        constraints.append(((slope*y-x).min(),slope))
    base,slope = np.mean(constraints,axis=0)
    best = None
    lo,hi = low,high
    for steps in (40,10,10):
        for dy in np.linspace(lo,hi,steps+1):
            dy = float(dy)
            dx = float(min(right-cx,max(left-cx,base+slope*dy)))
            trial = _snapshot(space,points,item["center"],box,dx,dy)
            # Favor the smaller change where clipped silhouettes are ambiguous.
            score = trial["iou"]-.012*math.hypot(dx,dy)/max(cy,1.)
            if best is None or score>best[0]:
                best = score,dy,trial
        step = (hi-lo)/steps
        lo,hi = max(low,best[1]-step),min(high,best[1]+step)
    return best[2]


def _blocked(room,key,pos,points):
    # This optional correction is conservative even for interlocking furniture.
    # Preserve the existing layout if clearance cannot be established.
    item = room.placed[key]
    shift = np.subtract(pos,item["center"])
    lo,hi = points.min(axis=0)+shift,points.max(axis=0)+shift
    floor = room.floor
    if item.get("on"):
        support = room.platforms[item["on"]]
        center = np.array(support["center"])
        half = np.array(support["size"])/2
        floor = center[2]+half[2]
        if np.any(lo[:2]<(center-half)[:2]-.001) or np.any(hi[:2]>(center+half)[:2]+.001):
            return True
    if (abs(lo[2]-floor)>.005 or lo[0]<room.left or hi[0]>room.right
            or lo[1]<room.near or hi[1]>room.y or hi[2]>room.top):
        return True
    for other,obj in {**room.placed,**room.platforms}.items():
        if other in (key,item.get("on")) or obj.get("kind") not in FURNITURE|{None}:
            continue
        center = np.array(obj["center"])
        half = np.array(obj["size"])/2
        if np.all(np.minimum(hi,center+half)-np.maximum(lo,center-half)>.001):
            return True
    return False


def _hits(space,box,owners):
    """First-hit samples include architecture and unlabelled occluders."""
    scene = bpy.context.scene
    depsgraph = bpy.context.evaluated_depsgraph_get()
    a,b,c,d = box
    hits = Counter()
    for i in range(9):
        u = a+(c-a)*(i+.5)/9
        for j in range(9):
            v = b+(d-b)*(j+.5)/9
            ray = Vector(space.at(u*1000,v*1000,1.))
            result = scene.ray_cast(depsgraph,ray*.025,ray)
            if result[0]:
                hits[owners.get(result[4].name)] += 1
    return hits


def _try_move(room,key,boxes,owners,record,trial):
    """Revert the entire pose if the proposed view hides this or another target."""
    roots = room.roots[key]
    old = [obj.location.copy() for obj in roots]
    shift = Vector(trial["center"])-Vector(record["before"]["center"])
    check = {k:b for k,b in boxes.items() if k!=key and iou(b,trial["visible"])>0}
    visible = {k:_hits(room.space,b,owners)[k] for k,b in check.items()}
    accepted = False
    try:
        for obj in roots:
            obj.location += shift
        bpy.context.view_layer.update()
        hits = _hits(room.space,boxes[key],owners)[key]
        if hits<max(4,record["before"]["hits"]*.8):
            return "occluded"
        for k,b in check.items():
            if visible[k]>=3 and _hits(room.space,b,owners)[k] < .8*visible[k]:
                return "hides-target"
        trial["hits"] = hits
        room.placed[key]["center"] = trial["center"].copy()
        record["after"] = trial
        accepted = True
        return "adjusted"
    finally:
        if not accepted:
            for obj,loc in zip(roots,old):
                obj.location = loc
            bpy.context.view_layer.update()


def preflight(room,parts=None):
    """Return a JSON receipt. Only translate unambiguous, poorly matched floor assets."""
    if parts is None:
        parts = getattr(room,"_fit_parts",None) or {}
    rows = parts if isinstance(parts,list) else parts.values()
    rows = [p for p in rows if isinstance(p,dict) and isinstance(p.get("id"),str)
            and isinstance(p.get("ref"),str)]
    counts = Counter(p["ref"] for p in rows)
    parts = {p["id"]:p for p in rows}
    owners = {obj.name:k for k,roots in room.roots.items() for obj in roots}
    boxes = {}
    for key,p in parts.items():
        obs = room.space.by_id.get(p.get("ref"),{})
        box = obs.get("box")
        if (key in room.placed and isinstance(box,(list,tuple)) and len(box)==4 and
                all(type(t) in (float,int) and 0<=t<=1 for t in box) and
                box[0]<box[2] and box[1]<box[3]):
            boxes[key] = list(box)
    report = dict(considered=0,adjusted=[],observations={},method="mesh-projection-raycast")
    bpy.context.view_layer.update()
    for key,box in boxes.items():
        p,item,roots = parts[key],room.placed[key],room.roots.get(key)
        if item["kind"] not in KINDS or not roots or any(o.parent or o.type!="MESH" for o in roots):
            continue
        obs = room.space.by_id[p["ref"]]
        points = _vertices(roots)
        before = _snapshot(room.space,points,item["center"],box)
        before["hits"] = _hits(room.space,box,owners)[key]
        record = dict(target=box,before=before,after=before)
        report["observations"][key] = record
        a,b,c,d = box
        confidence = obs.get("confidence",1)
        if (key in room.fixed_items or key in room.payloads or p.get("parent")
                or p.get("mount") not in (None,"floor")
                or (item.get("on") and item["on"] not in room.platforms)
                or any(row.get(k) for row in (p,obs) for k in ("locked","measured","pinned","occluded"))):
            record["reason"] = "protected"
        elif (counts[p["ref"]]!=1 or type(confidence) not in (int,float) or not .55<=confidence<=1
              or min(c-a,d-b)<.022 or (a<=.006 and c>=.994) or (b<=.006 and d>=.994)
              or (min(a,b,1-c,1-d)>.006 and any(row.get(k) for row in (p,obs)
                                               for k in ("clipped","truncated")))):
            record["reason"] = "ambiguous"
        elif before["iou"]>=.65:
            record["reason"] = "matched" if before["hits"]>=4 else "occluded"
        else:
            report["considered"] += 1
            trial = _solve(room,item,points,box)
            if not trial or trial["iou"]<max(.58,before["iou"]+.12):
                record["reason"] = "insufficient-gain"
            elif _blocked(room,key,trial["center"],points):
                record["reason"] = "collision"
            else:
                record["reason"] = _try_move(room,key,boxes,owners,record,trial)
                if record["reason"]=="adjusted":
                    report["adjusted"].append(key)
    return report
