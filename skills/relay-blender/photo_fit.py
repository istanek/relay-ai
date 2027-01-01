"""Reconcile projected seams without moving observations or assuming true scale."""
import math
import numpy as np
import photo_space as ps

STRUCTURAL = {"wood", "solid", "tile", "metal", "stone"}
INVALID = (ValueError, TypeError, KeyError, IndexError, ArithmeticError)


class Face:
    """Local coordinates keep small and off-centre regions well conditioned."""
    def __init__(self, index, contour, plane, fixed):
        self.index, self.p, self.depth, self.fixed = index, contour, plane, fixed
        self.ground_aspect = None
        self.keep_upright = False
        x, y, u, v = ps.bounds(contour)
        self.mid = (x+u)/2, (y+v)/2
        self.w, self.h = u-x, v-y
        # A non-rectangular face need not contain its bounding box centre.
        self.scale = len(contour)/sum(1/plane(*p) for p in contour)
        # A large observed face should move less than a short strip of trim.
        self.weight = min(3., max(.35, math.sqrt(self.w*self.h)/150))

    def basis(self, p):
        return (1., (p[0]-self.mid[0])/self.w, 0. if self.keep_upright else (p[1]-self.mid[1])/self.h)

    def encode(self, correction):
        # Convert the corrected reciprocal plane back to the public [L,R,dz]
        # representation used by Space. No extra fields are read from a draft.
        m, x, y = (float(k)/self.scale for k in correction)
        a, b = self.mid[0]-self.w/2, self.mid[1]-self.h/2
        q = 1/self.depth(a,b)
        left = 1/(q + m - x/2 - y/2)
        right = 1/(1/self.depth(a+self.w,b) + m + x/2 - y/2)
        slope = 1/self.depth(a,b+self.h) - q + y
        mean = (left+right)/2
        return [left, right, 1/(1/mean + slope) - mean]


def _overlap(a, b, p, q):
    """Pair corresponding points on two edges, regardless of polygon winding."""
    dx,dy = b[0]-a[0], b[1]-a[1]
    if (q[0]-p[0])*dx + (q[1]-p[1])*dy < 0:
        p,q = q,p
    if max(math.dist(a,p), math.dist(b,q)) <= 7:
        return ((a,p),(b,q))
    # A long wall can meet two shorter ones. Require much closer collinearity
    # for partial seams to avoid attaching nearby parallel detail.
    length = math.hypot(dx,dy)
    def along(t):
        return ((t[0]-a[0])*dx + (t[1]-a[1])*dy)/length
    start,end = along(p),along(q)
    lo,hi = max(start,0.), min(end,length)
    if hi-lo < max(35, .85*min(length,math.dist(p,q))):
        return None
    def pair(t):
        return ((a[0]+dx*t/length, a[1]+dy*t/length),
                tuple(p[i]+(q[i]-p[i])*(t-start)/(end-start) for i in (0,1)))
    seam = pair(lo),pair(hi)
    return seam if all(math.dist(s,t) <= 1.5 for s,t in seam) else None


def _same_outline(a,b):
    # Two nearly identical silhouettes can be a foreground/background pair.
    # Fitting all four edges would erase their depth separation.
    if ps.iou(ps.bounds(a),ps.bounds(b)) < .85:
        return False
    def covers(p,q):
        return all(any(math.dist(v,w)<=7 for w in q) for v in p)
    return covers(a,b) and covers(b,a)


def _ground_edge(face, a, b, ratios):
    """Only the downward-facing outline of an upright wall can meet the ground."""
    dx,dy = b[0]-a[0], b[1]-a[1]
    # Image y points down. Check orientation on the original contour, before
    # matching endpoints (which may reverse the order of the second edge).
    winding = sum(p[0]*q[1]-q[0]*p[1] for p,q in zip(face.p[-1:]+face.p[:-1],face.p))
    if dx*winding >= 0:
        return False
    # A nearly vertical boundary usually hides a lawn or path. A receding
    # foot can also project steeply. Retain it when both ends agree on
    # relative height, even if the absolute wall scale needs adjustment.
    return abs(dx)*face.ground_aspect >= .25*abs(dy) or max(ratios) <= 1.1*min(ratios)


def _joints(faces):
    edges = []
    for i, face in faces.items():
        for a,b in zip(face.p[-1:]+face.p[:-1],face.p):
            if math.dist(a,b) >= 35:
                edges.append((*ps.bounds((a,b)), i, a, b))
    active, duplicates = [], {}
    for left,top,right,bottom,i,a,b in sorted(edges):
        active = [edge for edge in active if edge[0]+7 >= left]
        for _,low,high,j,p,q in active:
            if i==j or low > bottom+7 or high+7 < top:
                continue
            u,v = faces[i],faces[j]
            if u.fixed and v.fixed:
                continue
            pair = min(i,j),max(i,j)
            if pair not in duplicates:
                duplicates[pair] = _same_outline(u.p,v.p)
            if duplicates[pair]:
                continue
            seam = _overlap(a,b,p,q)
            if seam:
                if u.fixed or v.fixed:
                    wall,start,end = (v,p,q) if u.fixed else (u,a,b)
                    if wall.ground_aspect:
                        ratios = [u.depth(*s)/v.depth(*t) for s,t in seam]
                        if not _ground_edge(wall,start,end,ratios):
                            seam = None
                yield i,j,seam
        active.append((right,top,bottom,i,a,b))


def _solve(faces, joints):
    """Minimise relative inverse-depth mismatch plus a prior on each plane."""
    cols = {k: slice(3*i,3*i+3) for i,k in enumerate(sorted(faces))}
    n = 3*len(cols)
    rows = np.zeros((2*len(joints), n))
    target = np.zeros(len(rows))
    for k,(i,j,seam) in enumerate(joints):
        a,b = faces[i],faces[j]
        for r,(p,q) in enumerate(seam, 2*k):
            d,e = a.depth(*p),b.depth(*q)
            # Scale rows in units of local relative error. Keep a finite prior
            # even at exact matches, since multi-way joints can be inconsistent.
            weight = 60*min(d,e)
            target[r] = weight*(1/e-1/d)
            if not a.fixed:
                rows[r,cols[i]] = np.array(a.basis(p))*(weight/a.scale)
            if not b.fixed:
                rows[r,cols[j]] = np.array(b.basis(q))*(-weight/b.scale)
    normal = rows.T @ rows
    for i,s in cols.items():
        normal[s,s] += faces[i].weight * np.diag([1.,1.5,1.5])
    delta = np.linalg.solve(normal, rows.T @ target)
    return {i: delta[s] for i,s in cols.items() if not faces[i].fixed and max(abs(delta[s])) > 1e-10}


def _errors(joints, planes):
    return [abs(planes[i](*p)-planes[j](*q)) for i,j,seam in joints for p,q in seam]


def _correct(space, parts, valid, faces, joints, features, corrections):
    raw = _errors(joints, {i:f.depth for i,f in faces.items()})
    # Backtrack if the public depth bounds, a child outside its parent contour,
    # or the physical seam residuals disagree with the linearised solution.
    for step in (1., .5, .25, .125, .0625):
        try:
            trial = parts.copy()
            for i,delta in corrections.items():
                trial[i] = dict(parts[i], depth=faces[i].encode(delta*step))
            check = ps.Space({"eye":space.eye,"horizon":space.h,"fov":space.fov},features)
            planes = {}
            for i,(root,old) in valid.items():
                if root not in faces:
                    continue
                kind,xyz,*_ = check.geometry(trial[i])
                new = [xyz[1]] if kind in ps.VOLUMES else [v[1] for v in xyz]
                if any(not .55 <= x/y <= 1.8 for x,y in zip(new,old)):
                    raise ValueError("Excessive change in depth")
                if i in faces:
                    planes[i] = check.planes[trial[i]["id"]]
            errors = _errors(joints,planes)
            if max(errors) <= max(raw) and math.hypot(*errors) < math.hypot(*raw):
                return trial,raw,errors
        except INVALID:
            continue
    return parts,raw,raw


def fit(draft, features):
    """Return a shallow copy with new depths only, and JSON-safe diagnostics."""
    if not 1 <= len(draft["parts"]) <= 120 or len(features["objects"]) > 48:
        raise ValueError("Too many parts")
    space = ps.Space(draft,features)
    parts = draft["parts"].copy()
    faces, roots, valid = {}, {}, {}
    for i,part in enumerate(parts):
        try:
            kind,xyz,*_ = space.geometry(part)
            root = roots.get(part.get("parent"),i)
            roots[part["id"]] = root
            valid[i] = root, [xyz[1]] if kind in ps.VOLUMES else [v[1] for v in xyz]
            if i==root and kind in STRUCTURAL:
                p = ps.points(part,space.by_id.get(part.get("ref")))
                depth = part["depth"]
                face = faces[i] = Face(i,p,space.planes[part["id"]],depth=="ground")
                if (features.get("type")=="exterior" and not face.fixed and
                        (not isinstance(depth,list) or len(depth)==2 or depth[2]==0)):
                    face.ground_aspect = space.aspect
        except INVALID:
            continue  # The builder reports malformed input with its original index.

    graph, joints, skipped = {}, [], 0
    for i,j,seam in _joints(faces):
        if seam is None:
            skipped += 1
            continue
        # An extreme depth ratio suggests an occluder. Bound work for drafts
        # containing many copies of the same edge.
        ratios = [faces[i].depth(*p)/faces[j].depth(*q) for p,q in seam]
        if min(ratios)<.25 or max(ratios)>4 or len(joints)>=1200:
            skipped += 1
            continue
        if faces[i].fixed or faces[j].fixed:
            wall = faces[j] if faces[i].fixed else faces[i]
            if wall.ground_aspect:
                # Keep the declared upright plane plumb while moving the foot.
                wall.keep_upright = True
        graph.setdefault(i,set()).add(j)
        graph.setdefault(j,set()).add(i)
        joints.append((i,j,seam))
    before, after = [], []
    # Solve disconnected components independently so one difficult part cannot
    # damp the correction of another building.
    while graph:
        pending, ids = [next(iter(graph))], set()
        while pending:
            i = pending.pop()
            if i not in ids:
                ids.add(i)
                pending.extend(graph.pop(i))
        group = {i:faces[i] for i in ids}
        seams = [joint for joint in joints if joint[0] in ids]
        delta = _solve(group,seams)
        parts,raw,errors = _correct(space,parts,valid,group,seams,features,delta)
        before.extend(raw)
        after.extend(errors)
    def rms(values):
        return math.hypot(*values)/math.sqrt(max(1,len(values)))
    return dict(draft,parts=parts), dict(method="inverse-depth", joints=len(joints),
        adjusted=[a["id"] for a,b in zip(parts,draft["parts"]) if a is not b],
        beforeMaxM=max(before,default=0), afterMaxM=max(after,default=0),
        beforeRmsM=rms(before), afterRmsM=rms(after), skipped=skipped)


def fit_boxes(anchors, seed, aspect):
    """Refine a zero-roll perspective camera from proposed object correspondences.

    Boxes use top-left normalized coordinates and horizontal FOV. The overlaps
    measure agreement with these same observations, not independent validation.
    """
    from vision import basis, point
    aspect = ps.num(aspect, .1, 10)
    position = point(seed["location"], 3)
    direction = point(seed["target"], 3) - position
    horizontal = np.linalg.norm(direction[:2])
    if horizontal < .001:
        raise ValueError("Invalid camera direction")
    def log_focal(degrees):
        return math.log(.5/math.tan(math.radians(degrees)/2))
    start = np.array([*position, math.atan2(direction[1],direction[0]),
                      math.atan2(direction[2],horizontal), log_focal(ps.num(seed["fov"],10,150))])
    if len(anchors) > 128:
        raise ValueError("Too many camera anchors")
    ids, clouds, boxes = [], [], []
    for anchor in anchors:
        name = anchor["id"]
        if not isinstance(name,str) or not name or name in ids:
            raise ValueError("Expected distinct camera anchor ids")
        box = point(anchor["box"], 4, True)
        if np.any(box[2:] <= box[:2]):
            raise ValueError("Empty camera anchor box")
        if not 2 <= len(anchor["points"]) <= 4096:
            raise ValueError("Expected 2..4096 bounding corners per anchor")
        cloud = np.asarray(anchor["points"],dtype=float)
        if cloud.shape != (len(cloud),3) or not np.isfinite(cloud).all():
            raise ValueError("Invalid camera anchor corners")
        ids.append(name)
        clouds.append(cloud)
        boxes.append(box)
    if not ids:
        return dict(seed), dict(accepted=False, reason="No anchors", before=0., after=0., outliers=[], rows=[])
    observed = np.asarray(boxes)
    xyz = np.concatenate(clouds)
    starts = np.cumsum([0]+[len(c) for c in clouds[:-1]])
    depths = (xyz-position) @ basis(start)[2]
    visible = np.minimum.reduceat(depths, starts) > .02
    # Normalize translation by scene depth, independent of how many corners
    # a particular anchor supplied or how far along its ray the target lies.
    depths_by_anchor = np.array([np.median(c) for c in np.split(depths,starts[1:])])
    distance = np.median(depths_by_anchor[visible]) if visible.any() else 1.
    units = np.array([distance]*3+[1.]*3)

    def project(delta):
        camera = start + delta*units
        local = (xyz - camera[:3]) @ basis(camera).T
        if np.any(np.minimum.reduceat(local[:,2],starts)[visible] <= .01):
            return None
        uv = .5 + local[:,:2] * [1,-aspect] * math.exp(camera[5]) / np.maximum(.01,local[:,2:])
        return np.column_stack((np.minimum.reduceat(uv,starts,axis=0),
                                np.maximum.reduceat(uv,starts,axis=0)))

    zero = np.zeros(6)
    initial = project(zero)
    def report(delta, reason, inliers):
        prediction = project(delta).clip(0,1)
        rows = []
        for i,name in enumerate(ids):
            actual = observed[i].tolist()
            original = initial[i].clip(0,1).tolist() if visible[i] else None
            box = prediction[i].tolist() if visible[i] else None
            rows.append(dict(id=name, before=ps.iou(actual,original),
                             after=ps.iou(actual,box), projected=box))
        before = sum(r["before"] for r in rows)/len(rows)
        after = sum(r["after"] for r in rows)/len(rows)
        if not reason and after <= before + 1e-8:
            return report(zero, "No overlap improvement", inliers)
        result = dict(seed)
        if not reason:
            p = start + delta*units
            result.update(location=p[:3].tolist(), target=(p[:3]+basis(p)[2]*np.linalg.norm(direction)).tolist(),
                          fov=math.degrees(2*math.atan(.5*math.exp(-p[5]))))
        return result, dict(accepted=not reason, reason=reason, before=before, after=after,
                            outliers=[name for name,ok in zip(ids,inliers) if not ok], rows=rows)

    if visible.sum() < 3:
        return report(zero, "Need three anchors in front of camera", visible)
    # One robust weight per object, so one bad correspondence cannot dictate
    # the pose through four apparently independent box edges.
    size = np.sqrt(np.prod(observed[:,2:] - observed[:,:2], axis=1))
    sigma = .012 + .06*size
    truncation = (observed <= .001) | (observed >= .999)
    def residual(delta):
        bounds = project(delta)
        if bounds is None:
            return None
        return np.where(truncation, bounds.clip(0,1), bounds) - observed

    def jacobian(delta, error):
        columns = [residual(delta+v) for v in np.eye(6)*1e-6]
        if any(c is None for c in columns):
            return None
        return np.stack([(c-error)/1e-6 for c in columns], axis=2)

    def refine(delta, mask, scale):
        # Cauchy loss with a weak Gaussian prior in relative translation,
        # heading, pitch and log focal length. Solve damped normal equations.
        prior = np.array([.25,.25,.25,.25,.2,.3])
        variance = (sigma[mask]*scale)**2
        def loss(d, r):
            return np.log1p(np.mean(r[mask]**2,axis=1)/variance).sum() + np.sum((d/prior)**2)
        damping = .001
        for _ in range(35):
            error = residual(delta)
            jac = jacobian(delta,error)
            if jac is None:
                break
            a = jac[mask].reshape(-1,6)
            weights = np.repeat(.25/(variance+np.mean(error[mask]**2,axis=1)),4)
            normal = a.T @ (weights[:,None]*a) + np.diag(1/prior**2)
            gradient = a.T @ (weights*error[mask].ravel()) + delta/prior**2
            step = np.linalg.solve(normal + damping*np.diag(normal.diagonal()), -gradient)
            if np.linalg.norm(step) < 1e-8:
                break
            trial = delta+step
            p = start + trial*units
            if (np.linalg.norm(trial[:3]) <= .65 and np.max(np.abs(trial[3:])) <= .75
                    and abs(p[4]) < math.radians(89) and log_focal(150) <= p[5] <= log_focal(10)):
                candidate = residual(trial)
                if candidate is not None and loss(trial,candidate) < loss(delta,error):
                    delta, damping = trial, max(damping/3,1e-8)
                    continue
            damping *= 5
        return delta

    def supported(delta,mask):
        j = jacobian(delta,residual(delta))
        return mask.sum() >= 3 and j is not None and np.linalg.cond(j[mask].reshape(-1,6)) < 1e5
    if not supported(zero,visible):
        return report(zero, "Underconstrained camera geometry", visible)
    estimate = refine(zero, visible, 2.)
    estimate = refine(estimate, visible, 1.)
    errors = np.sqrt(np.mean(residual(estimate)**2,axis=1))/sigma
    inliers = visible & (errors <= 3)
    if not supported(estimate,inliers):
        return report(zero, "Insufficient consistent anchor geometry", inliers)
    # Reduce the influence of the seed only when the observations agree.
    estimate = refine(estimate,inliers,np.clip(2*np.median(errors[inliers]),.15,1.))
    inliers = visible & (np.sqrt(np.mean(residual(estimate)**2,axis=1)) <= 3*sigma)
    if not supported(estimate,inliers):
        return report(zero, "Insufficient consistent anchor geometry", inliers)
    return report(estimate, "", inliers)


def calibrate(scene, record):
    """Apply an accepted camera fit to a freshly opened, hash-checked scene.

    Only exact mesh names and observation IDs are read from the proposed pairs.
    All coordinates come from the evaluated scene and the original inventory.
    This function does not open or save scene files.
    """
    import bpy
    import hashlib
    from bpy_extras.object_utils import world_to_camera_view
    from mathutils import Matrix, Vector

    if scene != bpy.context.scene or not bpy.data.filepath:
        raise ValueError("Expected the active saved scene")
    with open(bpy.data.filepath,"rb") as stream:
        if hashlib.file_digest(stream,"sha256").hexdigest() != record["blend"]:
            raise ValueError("Camera correspondences belong to a different scene")
    camera = scene.camera
    if not camera or camera.type != "CAMERA":
        raise ValueError("Missing active scene camera")
    lens, render = camera.data, scene.render
    if (camera.parent or camera.constraints or camera.animation_data or lens.animation_data
            or camera.library or lens.library or lens.users != 1):
        raise ValueError("Expected an unparented, unconstrained, unanimated local camera with unique data")
    aspect = (render.resolution_x*render.pixel_aspect_x)/(render.resolution_y*render.pixel_aspect_y)
    if (lens.type != "PERSP" or lens.shift_x or lens.shift_y or render.use_border or render.use_multiview
            or not (lens.sensor_fit == "HORIZONTAL" or lens.sensor_fit == "AUTO" and aspect >= 1)):
        raise ValueError("Expected an unshifted horizontal perspective camera and full single view")
    features = record["features"]
    if "width" in features or "height" in features:
        expected = ps.num(features["width"],1,65536)/ps.num(features["height"],1,65536)
        if not math.isclose(aspect,expected,rel_tol=.002):
            raise ValueError("Photo and scene aspect ratios differ")
    if len(record["pairs"]) > 48 or len(features["objects"]) > 48:
        raise ValueError("Too many camera correspondences")
    observed = {o["id"]:o for o in features["objects"]}
    if len(observed) != len(features["objects"]):
        raise ValueError("Duplicate observation id")
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    matrix = camera.matrix_world.copy()
    if any(abs(x-1) > 1e-5 for x in matrix.to_scale()) or abs(matrix[2][0]) > 1e-5 or matrix[2][1] <= 0:
        raise ValueError("Expected a camera without roll or scaling")
    seed = dict(location=list(matrix.translation), target=list(matrix @ Vector((0,0,-1))),
                fov=math.degrees(2*math.atan(lens.sensor_width/(2*lens.lens))))
    anchors, used = [], set()
    for pair in record["pairs"]:
        name, names = pair["id"], pair["names"]
        if name not in observed or not isinstance(names,list) or not 1 <= len(names) <= 128:
            raise ValueError("Invalid camera correspondence")
        points = []
        for key in names:
            if not isinstance(key,str) or key in used:
                raise ValueError("Expected unique mesh names")
            obj = bpy.context.view_layer.objects.get(key)
            if obj is None or obj.type != "MESH" or obj.hide_render or not obj.visible_camera:
                raise ValueError("Expected the exact name of a camera-visible mesh")
            obj = obj.evaluated_get(graph)
            points.extend(list(obj.matrix_world @ Vector(corner)) for corner in obj.bound_box)
            used.add(key)
        anchors.append(dict(id=name, points=points, box=observed[name]["box"]))
    fitted, report = fit_boxes(anchors,seed,aspect)
    report.update(seed=seed,camera=fitted,blend=record["blend"],source=features.get("sha256"))
    if not report["accepted"]:
        return report

    location = Vector(fitted["location"])
    direction = Vector(fitted["target"])-location
    rotation = direction.to_track_quat("-Z","Y")
    original_lens = lens.lens
    try:
        camera.matrix_world = Matrix.Translation(location) @ rotation.to_matrix().to_4x4()
        lens.lens = lens.sensor_width/(2*math.tan(math.radians(fitted["fov"])/2))
        bpy.context.view_layer.update()
        # Check the realized Blender projection independently of the optimizer.
        for anchor,row in zip(anchors,report["rows"]):
            if row["projected"] is None:
                continue
            uv = [world_to_camera_view(scene,camera,Vector(p)) for p in anchor["points"]]
            actual = ps.bounds([(u,1-v) for u,v,_ in uv])
            if any(abs(min(1,max(0,a))-b) > .0001 for a,b in zip(actual,row["projected"])):
                raise ValueError("Fitted projection disagrees with Blender")
            if anchor["id"] not in report["outliers"] and any(not lens.clip_start < z < lens.clip_end for _,_,z in uv):
                raise ValueError("Fitted camera clips an anchor")
    except Exception:
        camera.matrix_world = matrix
        lens.lens = original_lens
        bpy.context.view_layer.update()
        raise
    return report
