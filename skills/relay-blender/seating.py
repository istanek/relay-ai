"""Snap proposed chairs into explicit rows at a table. Placement checks still apply."""
import math
import furniture


def arrange(spec):
    groups = spec.get("seating", [])
    if not groups:
        return []
    rows = furniture.validate(spec["items"])
    lookup = {r["id"]:r for r in rows}
    opt = spec.setdefault("repair", {})
    locked = opt.setdefault("locked", [])
    limit = opt.get("maxMove", .8)
    if not isinstance(groups, list) or len(groups) > len(rows) or not isinstance(locked, list):
        raise ValueError("Invalid seating groups")
    changes = []
    for group in groups:
        if set(group)-{"table","side","chairs","gap"}:
            raise ValueError("Unknown seating key")
        table = lookup[group["table"]]
        ids = group["chairs"]
        gap = group.get("gap", .05)
        if (table["kind"] not in ("table","island","desk") or not isinstance(ids,list) or not ids or
                len(ids)>len(rows) or type(gap) not in (int,float) or not 0 <= gap <= .5):
            raise ValueError("Invalid seating dimensions")
        idx = ["front","right","back","left"].index(group["side"])
        span,depth = table["size"][idx % 2],table["size"][1-idx % 2]
        theta = math.radians(table["yaw"]+90*idx)
        c,s = math.cos(theta),math.sin(theta)
        x,y,z = table["at"]
        if table["id"] not in locked:
            locked.append(table["id"])
        for j,key in enumerate(ids):
            chair = lookup[key]
            if key in locked or chair["kind"] not in ("chair","office_chair","stool"):
                raise ValueError("Expected an unlocked chair or stool")
            w,d,_ = chair["size"]
            if span / len(ids) < w:
                raise ValueError("Seats exceed available edge length")
            along = span*((j+.5)/len(ids)-.5)
            outward = depth/2 + d/2 + gap
            at = [round(x+c*along+s*outward,6), round(y+s*along-c*outward,6), z]
            yaw = (table["yaw"]+90*idx+180) % 360
            if abs(chair["at"][2]-z) > .001 or math.dist(chair["at"],at)>limit+1e-8:
                raise ValueError(key+" is too far from the seating row")
            if chair["at"] != at or chair["yaw"] != yaw:
                changes.append(dict(id=key,reason="seating at "+table["id"],before=chair["at"],after=at,
                                    yawBefore=chair["yaw"],yawAfter=yaw))
            chair.update(at=at,yaw=yaw)
            locked.append(key)
    spec["items"] = rows
    return changes
