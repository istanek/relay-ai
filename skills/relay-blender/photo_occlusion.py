"""Optional exterior trial. Separate an opening from a competing planar front.

Samples use the front planes from Space, not rendered visibility. The resulting
candidate still needs an independent render, visibility and joint assessment.
"""
import numpy as np
import photo_space as ps
from photo_fit import Face, INVALID, STRUCTURAL, _joints


def _inside(x,y,polygon):
    hit = np.zeros(x.shape,bool)
    for (a,b),(u,v) in zip(polygon,polygon[1:]+polygon[:1]):
        if abs(b-v)>1e-8:
            hit ^= ((b>y)!=(v>y)) & (x<a+(u-a)*(y-b)/(v-b))
    return hit


def _area(p):
    return .5*abs(sum(x*v-y*u for (x,y),(u,v) in zip(p,p[1:]+p[:1])))


def _rays(ids,polys):
    # Each tracked front gets equal sample density, even a small opening.
    y,x = (np.indices((9,9),float).reshape(2,-1)+.5)/9
    points,ranges = [],{}
    start = 0
    for i in ids:
        a,b,c,d = ps.bounds(polys[i])
        u,v = a+x*(c-a),b+y*(d-b)
        mask = _inside(u,v,polys[i])
        points.append(np.array([u[mask],v[mask]]))
        end = start+int(mask.sum())
        ranges[i] = slice(start,end)
        start = end
    return np.concatenate(points,axis=1),ranges


def _sample(fn,x,y):
    return np.fromiter((fn(u,v) for u,v in zip(x,y)),float,count=len(x))


def _trial(face,pins,x,y,goal):
    # Project the uniform reciprocal-depth shift into the nullspace of
    # the existing seams. One seam allows a pivot, two distinct seams fix it.
    direction = np.array([1.,0.,0.])
    if pins:
        a = np.array([face.basis(p) for p in pins])
        direction -= np.linalg.pinv(a) @ a @ direction
    response = np.array([face.basis(p) for p in zip(x,y)]) @ direction
    if response.min()<1e-6:
        return None
    delta = (1/goal-1/_sample(face.depth,x,y))*face.scale
    amount = float(np.min(delta/response))
    if amount>=0:
        return None
    return face.encode(direction*amount)


def optimize(draft,features):
    """Return a shallow copy. Only a root depth may differ from the input."""
    parts = draft["parts"].copy()
    result = dict(draft,parts=parts)
    skipped = {}
    receipt = dict(method="opening-visibility",adjusted=[],checks=[],skipped=skipped)
    def skip(reason):
        skipped[reason] = skipped.get(reason,0)+1
    if features.get("type","exterior")!="exterior" or draft.get("room"):
        return result,receipt
    if not 1<=len(parts)<=120 or len(features["objects"])>48:
        raise ValueError("Too many parts")
    space = ps.Space(draft,features)
    roots,polys,faces,tracked,targets = {},{},{},[],[]
    fixed,volumes = set(),{}
    try:
        for i,p in enumerate(parts):
            kind,xyz,size,*_ = space.geometry(p)
            obs = space.by_id.get(p.get("ref"))
            poly = polys[i] = ps.points(p,obs)
            root = roots[p["id"]] = roots[p["parent"]] if p.get("parent") else i
            if kind in ps.VOLUMES:
                # Conservative nearer extent. Never infer a plane through a tree or car.
                volumes[i] = xyz[1]-size[1]/2
                fixed.add(root)
                continue
            if root==i and kind in STRUCTURAL:
                faces[i] = Face(i,poly,space.planes[p["id"]],p["depth"]=="ground")
            if (p.get("depth")=="ground" or kind in ("window","door")
                    or any(row.get(k) for row in (p,obs or {}) for k in ("fixed","locked","measured"))):
                fixed.add(root)
            if not obs:
                continue
            tracked.append(i)
            if kind not in ("window","door") or root==i or root not in faces:
                continue
            if (type(obs.get("confidence")) not in (int,float) or not .75<=obs["confidence"]<=1
                    or any(row.get(k) for row in (p,obs) for k in ("occluded","clipped","truncated"))
                    or sum(q.get("ref")==p["ref"] for q in parts)!=1):
                skip("uncertain opening")
                continue
            a,b,c,d = obs["box"]
            box = ps.bounds(poly)
            if (min(a,b,1-c,1-d)<.007 or min(c-a,d-b)<.025
                    or min(box[0],box[1],1000-box[2],1000-box[3])<5
                    or ps.iou(box,[1000*t for t in (a,b,c,d)])<.65):
                skip("cropped or inconsistent opening")
                continue
            targets.append(i)
        receipt["eligible"] = len(targets)
        if not targets:
            return result,receipt
        # Preserve dominant shell planes, including ties. Paving is already fixed.
        sizes = {i:_area(f.p) for i,f in faces.items() if not f.fixed}
        largest = max(sizes.values(),default=0)
        fixed.update(i for i,s in sizes.items() if s>=.85*largest)
        pins = {i:[] for i in faces}
        for i,j,seam in _joints(faces):
            for a,b in seam:
                pins[i].append(a)
                pins[j].append(b)
        (x,y),regions = _rays(tracked,polys)
        z = np.full((len(parts),len(x)),np.inf)
        hit = {}
        for i,p in enumerate(parts):
            mask = hit[i] = _inside(x,y,polys[i])
            z[i,mask] = (volumes[i] if i in volumes else
                         _sample(space.planes[p["id"]],x[mask],y[mask]))
    except INVALID:
        # A missing plane or attachment could itself be a competing foreground.
        receipt["reason"] = "Incomplete projected geometry"
        return result,receipt

    owner = np.array([roots[p["id"]] for p in parts])
    groups = {}
    for i in targets:
        r = regions[i]
        if r.stop-r.start<32 or not hit[owner[i]][r].all():
            skip("uncertain mounting surface")
            continue
        # The opening must sit in front of its own parent. Multiple competing
        # roots, or an unrelated foreground element, make attribution ambiguous.
        front = z[:,r] < z[i,r]-.002
        blockers = set(owner[front.any(axis=1)])
        if len(blockers)!=1 or front.any(axis=0).mean()<.16:
            skip("ambiguous foreground" if len(blockers)>1 else "insufficient occlusion")
            continue
        root = blockers.pop()
        if root in faces and root not in fixed and (z[root,r]<z[i,r]-.002).mean()>=.16:
            groups.setdefault(root,[]).append(i)
        else:
            skip("protected or non-structural foreground")

    for k,(root,ids) in enumerate(groups.items()):
        if k>=12:
            skip("trial limit")
            continue
        p = parts[root]
        affected = np.flatnonzero(owner==root)
        samples = np.concatenate([np.arange(regions[i].start,regions[i].stop) for i in ids])
        samples = samples[hit[root][samples]]
        old = z.min(axis=0)
        try:
            # Move the interfering surface behind the mounting plane, including
            # clearance for small variations in the opening's recessed geometry.
            goal = np.concatenate([z[owner[i],regions[i]] for i in ids])
            goal = goal[np.concatenate([hit[root][regions[i]] for i in ids])]+.025
            depth = _trial(faces[root],pins[root],x[samples],y[samples],goal)
            if depth is None:
                skip("fixed by existing joints")
                continue
            proposal = dict(p,depth=depth)
            space2 = ps.Space(draft,features)
            trial = z.copy()
            for j in affected:
                member = proposal if j==root else parts[j]
                space2.geometry(member)
                fn = space2.planes[member["id"]]
                prior = space.planes[member["id"]]
                for point in polys[j]:
                    d = prior(*point)
                    if not d-1e-6<=fn(*point)<=d+min(1.5,.18*d):
                        raise ValueError("Excessive change")
                if j==root and any(abs(fn(*pt)-prior(*pt))>1e-5 for pt in pins[root]):
                    raise ValueError("Changed joint")
                mask = hit[j]
                trial[j,mask] = _sample(fn,x[mask],y[mask])
        except INVALID:
            skip("depth or seam constraint")
            continue
        new = trial.min(axis=0)
        def visible(i,planes,nearest):
            r = regions[i]
            return planes[i,r]<=nearest[r]+.002
        if any(np.any(visible(i,z,old) & ~visible(i,trial,new)) for i in tracked):
            skip("loss of observed surface")
            continue
        checks = [dict(opening=parts[i]["id"],occluder=p["id"],
                       before=float(visible(i,z,old).mean()),after=float(visible(i,trial,new).mean())) for i in ids]
        if any(c["after"]<.93 or c["after"]-c["before"]<.15 for c in checks):
            skip("insufficient recovery")
            continue
        parts[root],z = proposal,trial
        receipt["checks"].extend(checks)
        receipt["adjusted"].append(p["id"])
    return result,receipt
