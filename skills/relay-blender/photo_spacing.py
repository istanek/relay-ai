"""Small rigid placement corrections after the entire room has been assembled."""
import math
from mathutils import Vector
from mathutils.bvhtree import BVHTree

SEATS = {"chair", "banquette", "lounge"}
FURNITURE = SEATS | {"cabinet", "dining_table", "floor_lamp"}
GAP = .008


def _isotonic(values, limits):
    """Least squared displacement with increasing coordinates and per-item bounds."""
    blocks = []
    for value,(low,high) in zip(values,limits):
        if low > high:
            return None
        total, count = value, 1
        mean = max(low,min(value,high))
        while blocks and blocks[-1][0] > mean:
            _,subtotal,n,a,b = blocks.pop()
            low,high = max(low,a),min(high,b)
            if low > high:
                return None
            total += subtotal
            count += n
            mean = max(low,min(total/count,high))
        blocks.append((mean,total,count,low,high))
    return [mean for mean,_,n,_,_ in blocks for _ in range(n)]


def _bounds(room, item):
    w,d,_ = item["size"]
    bounds = [(room.left+w/2+.002,room.right-w/2-.002),
              (max(.08,room.near+d/2),room.y-d/2-.003)]
    if item.get("on"):
        key = item["on"]
        support = room.platforms.get(key) or room.placed.get(key)
        if not support:
            return [(1,0)]*2
        for i,(a,b) in enumerate(bounds):
            c = support["center"][i]
            margin = (support["size"][i]-item["size"][i])/2
            bounds[i] = max(a,c-margin),min(b,c+margin)
    return bounds


def _rows(items):
    groups = {}
    for key,item in items.items():
        if item["kind"] == "chair":
            groups.setdefault((item["facing"],item.get("on")),[]).append(key)
    for (face,_),keys in groups.items():
        axis = int(face in ("left","right"))
        cross = 1-axis
        row = []
        for key in sorted(keys,key=lambda k:items[k]["center"][cross]):
            item = items[key]
            if row:
                first = items[row[0]]
                floor = lambda p: p["center"][2]-p["size"][2]/2
                if (abs(floor(item)-floor(first))>.005 or
                        abs(first["center"][cross]-item["center"][cross]) >
                        .35*min(first["size"][cross],item["size"][cross])):
                    yield axis,row
                    row = []
            row.append(key)
        yield axis,row


def _row_plan(room, axis, keys, fixed):
    items = room.placed
    order = sorted(keys,key=lambda key:items[key]["center"][axis])
    values,limits,offsets = [],[],[]
    # Subtract cumulative seat widths and gaps to turn physical separation
    # into an ordinary monotonicity constraint, even for unequal seats.
    edge = 0.
    for key in order:
        item = items[key]
        x,w = item["center"][axis],item["size"][axis]
        offset = edge+w/2
        offsets.append(offset)
        edge += w+GAP
        values.append(x-offset)
        low,high = _bounds(room,item)[axis]
        travel = 0. if key in fixed else min(.25,.5*w)
        limits.append((max(low,x-travel)-offset,min(high,x+travel)-offset))
    fitted = _isotonic(values,limits)
    if fitted is None:
        return {}
    plan = {}
    for key,x,offset in zip(order,fitted,offsets):
        pos = list(items[key]["center"])
        if abs(x+offset-pos[axis]) > 1e-7:
            pos[axis] = x+offset
            plan[key] = pos
    return plan


def _lamp_candidates(room, lamp, obstacles):
    """Try free-space boundaries and positions along the original viewing ray."""
    (l,r),(a,b) = _bounds(room,lamp)
    x,y,z = lamp["center"]
    if l>r or a>b or y<=0:
        return []
    radius = min(.85,max(.45,1.5*max(lamp["size"][:2])))
    xs,ys = {x,l,r},{y,a,b}
    for other in obstacles:
        if other is lamp:
            continue
        for i,coords in enumerate((xs,ys)):
            mid = other["center"][i]
            gap = (lamp["size"][i]+other["size"][i])/2+GAP
            coords.update((mid-gap,mid+gap))
    points = set()
    for v in ys:
        if a<=v<=b and abs(v-y)<=radius:
            for u in xs | {x*v/y}:
                if l<=u<=r and 0<math.hypot(u-x,v-y)<=radius:
                    points.add((u,v,z))

    def score(p):
        u,v,_ = p
        # Compare screen movement at the base and shade, including the depth
        # effect for a tall object. The common focal factor cancels out.
        height = math.hypot(z,lamp["size"][2]/2)*room.space.aspect
        return math.hypot(u/v-x/y,height*(1/v-1/y)) + .05*math.dist(p,(x,y,z))/y
    # Keep a bounded search even if many small pieces crowd the same area.
    # Include feasible support corners as fallbacks for a lamp near a wall.
    ranked = sorted(points,key=lambda p:(score(p),p))
    return ranked[:64]+[p for p in ranked[64:] if p[0] in (l,r) and p[1] in (a,b)]


def resolve_spacing(room, roots):
    """Translate only unparented mesh roots. Child lights inherit the movement."""
    items = room.placed
    fixed = {p.get("on") for p in items.values()}
    fixed.update(getattr(room,"fixed_items",()))
    for key in items:
        if not roots.get(key) or any(o.parent or o.type!="MESH" for o in roots[key]):
            fixed.add(key)
    furniture = {k:p for k,p in items.items() if p["kind"] in FURNITURE}
    trees = {}

    def tree(key,pos):
        # At most one tree per piece, even across many rejected candidates.
        if key not in trees or trees[key][0]!=tuple(pos):
            vertices,faces = [],[]
            shift = Vector(pos)-Vector(items[key]["center"])
            for obj in roots[key]:
                base = len(vertices)
                matrix = obj.matrix_basis
                vertices.extend(matrix @ v.co + shift for v in obj.data.vertices)
                faces.extend(tuple(base+i for i in p.vertices) for p in obj.data.polygons)
            trees[key] = tuple(pos),BVHTree.FromPolygons(vertices,faces)
        return trees[key][1]

    def collision(key,pos,other):
        if key==other:
            return False
        a,b = items[key],items[other]
        if any(abs(u-v)>=(w+d)/2-.001 for u,v,w,d in zip(pos,b["center"],a["size"],b["size"])):
            return False
        if not roots.get(other):
            return True
        return bool(tree(key,pos).overlap(tree(other,b["center"])))

    def commit(plan,method):
        for key,pos in plan.items():
            item = items[key]
            old = item["center"]
            delta = Vector(pos)-Vector(old)
            for obj in roots[key]:
                obj.location += delta
            item["spacing"] = dict(originalCenter=list(old),method=method)
            item["center"] = list(pos)

    moved = 0
    for key,lamp in furniture.items():
        if key in fixed or lamp["kind"]!="floor_lamp":
            continue
        if not any(other["kind"] in SEATS and other.get("on")==lamp.get("on") and
                   collision(key,lamp["center"],k) for k,other in furniture.items()):
            continue
        for pos in _lamp_candidates(room,lamp,furniture.values()):
            if not any(collision(key,pos,k) for k in furniture):
                commit({key:pos},"lamp")
                moved += 1
                break

    for axis,keys in _rows(items):
        if len(keys)<2:
            continue
        plan = _row_plan(room,axis,keys,fixed)
        # The isotonic fit guarantees separation inside the row. Validate
        # against all other physical meshes before committing the row together.
        if plan and not any(collision(k,p,other) for k,p in plan.items() for other in furniture if other not in keys):
            commit(plan,"row")
            moved += len(plan)
    return moved
