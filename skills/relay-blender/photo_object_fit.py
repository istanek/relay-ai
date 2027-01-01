"""Fit unmeasured furniture to image boxes within a fixed, measured room."""
import math
import numpy as np
from mathutils import Matrix
from mathutils.bvhtree import BVHTree
from photo_space import iou

YAW = {"toward":0., "away":math.pi, "left":-math.pi/2, "right":math.pi/2}
OPPOSITE = {"toward":"away","away":"toward","left":"right","right":"left"}
KINDS = {"chair","lounge","cabinet","dining_table"}


def _cloud(roots):
    arrays = []
    for obj in roots:
        xyz = np.empty(3*len(obj.data.vertices),dtype=np.float32)
        obj.data.vertices.foreach_get("co",xyz)
        arrays.append(xyz.reshape(-1,3))
    return np.concatenate(arrays).astype(float)


def _axes(face):
    return [1,0,2] if face in ("left","right") else [0,1,2]


def _profile(points,edges):
    """Compare shape within each box. Trace the two outer bounds on 40 scan lines."""
    extent = np.ptp(points,axis=0)
    if np.min(extent)<.01:
        return None
    norm = (points-points.min(axis=0))/extent
    start,end = norm[edges[:,0]],norm[edges[:,1]]
    out = []
    for axis in (0,1):
        x,y = start[:,axis],start[:,1-axis]
        u,v = end[:,axis],end[:,1-axis]
        for at in (np.arange(20)+.5)/20:
            hit = (x>at)!=(u>at)
            if not hit.any():
                out.extend((np.nan,np.nan))
                continue
            t = (at-x[hit])/(u[hit]-x[hit])
            crossings = y[hit]*(1-t)+v[hit]*t
            out.extend((crossings.min(),crossings.max()))
    return np.array(out)


def _outline(segment,box):
    if (not segment or segment.get("accepted") is not True
            or type(segment.get("confidence")) not in (int,float) or not .72<=segment["confidence"]<=1
            or any(segment.get(k) for k in ("occluded","clipped","truncated"))):
        return None
    contour = segment.get("contour")
    if (not isinstance(contour,list) or not 5<=len(contour)<=32
            or not all(isinstance(p,list) and len(p)==2 and all(
                type(v) in (float,int) and .002<v<.998 for v in p) for p in contour)):
        return None
    points = np.array(contour)
    bounds = [*points.min(axis=0),*points.max(axis=0)]
    if iou(bounds,box.tolist())<.65:
        return None
    ids = np.arange(len(points))
    return _profile(points,np.column_stack((ids,np.roll(ids,1))))


class _Object:
    def __init__(self,room,key,box):
        self.room,self.key,self.box = room,key,np.array(box)
        self.item = room.placed[key]
        self.face = self.item["facing"]
        self.center = np.array(self.item["center"])
        self.dims = np.array(self.item["size"])[_axes(self.face)]
        self.base = self.center[2]-self.dims[2]/2
        self.cloud = _cloud(room.roots[key])
        self.cloud[:,2] += self.dims[2]/2
        self.prior = np.r_[self.center[:2],1.,1.,1.]
        self.sigma = np.clip(np.tile(self.box[2:]-self.box[:2],2)*.055,.006,.026)
        self.initial = self._project(self.prior,self.face)[0]
        self.score = iou(box,self.initial.tolist())

    def _uv(self,p,face):
        s = self.room.space
        k,h = 1000*s.unit,s.h/1000
        i,j,_ = _axes(face)
        x,y,z = self.cloud.T
        x,y = {"toward":(x,y),"away":(-x,-y),"left":(y,-x),"right":(-y,x)}[face]
        depth = p[1]+p[j+2]*y
        u = .5+(p[0]+p[i+2]*x)/(k*depth)
        v = h-s.aspect*(self.base+p[4]*z)/(k*depth)
        return u,v,depth,x,y,z

    def _project(self,p,face):
        """Extremal vertices determine the box and its local Jacobian."""
        s = self.room.space
        k,h = 1000*s.unit,s.h/1000
        i,j,_ = _axes(face)
        u,v,depth,x,y,z = self._uv(p,face)
        ids = np.array([u.argmin(),v.argmin(),u.argmax(),v.argmax()])
        box = np.array([u[ids[0]],v[ids[1]],u[ids[2]],v[ids[3]]])
        jac = np.zeros((4,5))
        jac[::2,0] = 1/(k*depth[ids[::2]])
        jac[:,1] = ([.5,h,.5,h]-box)/depth[ids]
        jac[:,i+2] = jac[:,0]*x[ids]
        jac[:,j+2] = jac[:,1]*y[ids]
        jac[1::2,4] = -s.aspect*z[ids[1::2]]/(k*depth[ids[1::2]])
        return box,jac

    def fit(self,face,scale=None):
        room = self.room
        support = room.platforms.get(self.item.get("on"))
        travel = min(.8,.22*self.center[1])
        sigma = np.array([.5*travel,.7*travel,.13,.10,.10])

        def candidate(raw):
            p = raw.copy()
            p[2:] = np.clip(p[2:],[.80,.84,.86],[1.20,1.16,1.14]) if scale is None else scale
            dims = (self.dims*p[2:])[_axes(face)]
            if self.base+dims[2]>room.top:
                return None
            half = dims[:2]/2
            low = np.maximum([room.left+.002,max(room.near,.04)]+half,self.center[:2]-travel)
            high = np.minimum([room.right-.002,room.y-.003]-half,self.center[:2]+travel)
            if support:
                midpoint = np.array(support["center"][:2])
                margin = np.array(support["size"][:2])/2-half
                low,high = np.maximum(low,midpoint-margin),np.minimum(high,midpoint+margin)
            if np.any(low>high):
                return None
            p[:2] = np.clip(p[:2],low,high)
            projected,jac = self._project(p,face)
            residual = (projected-self.box)/self.sigma
            loss = np.sum(np.sqrt(1+residual**2)-1)+.5*np.sum(((p-self.prior)/sigma)**2)
            return loss,p,dims,projected,residual,jac/self.sigma[:,None]

        state = candidate(self.prior)
        if state is None:
            return None
        n = 5 if scale is None else 2
        for _ in range(8):
            loss,p,_,_,errors,jac = state
            weights = 1/np.sqrt(1+errors**2)
            normal = jac.T @ (weights[:,None]*jac)+np.diag(sigma**-2)
            gradient = jac.T @ (weights*errors)+(p-self.prior)/sigma**2
            step = np.linalg.solve(normal[:n,:n],gradient[:n])
            for fraction in (1.,.4,.15):
                trial = p.copy()
                trial[:n] -= step*fraction
                new = candidate(trial)
                if new and new[0]<loss-1e-5:
                    state = new
                    break
            else:
                break
        _,p,dims,projected,_,_ = state
        if projected.min()<0 or projected.max()>1:
            return None
        center = [float(p[0]),float(p[1]),float(self.base+dims[2]/2)]
        return dict(center=center,size=dims.tolist(),facing=face,scale=p[2:].tolist(),
                    projected=projected.tolist(),score=iou(self.box.tolist(),projected.tolist()))

    def best(self,scale=None):
        result = self.fit(self.face,scale)
        # A silhouette alone rarely distinguishes front and back. Require a
        # clear gain over fitting the original orientation before rotating.
        threshold = self.turn_floor = max(self.score,result["score"] if result else 0)+.08
        if threshold<1:
            for face in YAW:
                if face==self.face:
                    continue
                other = self.fit(face,scale)
                if other and other["score"]>threshold:
                    result,threshold = other,other["score"]
        return result

    def orient(self,choice,segment,scale):
        """Only break a front/back tie on a qualified axis change. Never force a turn."""
        if not choice or choice["facing"]==self.face:
            return choice
        choice["ambiguous"] = True
        if _axes(choice["facing"])==_axes(self.face):
            return choice
        target = _outline(segment,self.box)
        roots = self.room.roots[self.key]
        if target is None or len(self.cloud)>13100 or sum(len(o.data.edges) for o in roots)>26200:
            return choice
        other = self.fit(OPPOSITE[choice["facing"]],scale)
        if not other or other["score"]<max(self.turn_floor,choice["score"]-.015):
            return choice
        edges,offset = [],0
        for obj in roots:
            ids = np.empty(2*len(obj.data.edges),dtype=np.int32)
            obj.data.edges.foreach_get("vertices",ids)
            edges.append(ids.reshape(-1,2)+offset)
            offset += len(obj.data.vertices)
        edges = np.concatenate(edges)
        profiles = []
        for option in (choice,other):
            p = np.array(option["center"][:2]+option["scale"])
            uv = np.column_stack(self._uv(p,option["facing"])[:2])
            profile = _profile(uv,edges)
            if profile is None:
                return choice
            profiles.append(profile)
        mask = np.isfinite(target) & np.isfinite(profiles).all(axis=0)
        if mask.sum()<64:
            return choice
        errors = np.minimum(.30,np.abs(profiles-target)[:,mask])
        a,b = map(float,errors.mean(axis=1))
        best,worst = errors if a<=b else errors[::-1]
        votes = int(np.sum(worst-best>.045))
        # Require agreement over multiple sections, with few contradictory votes.
        decisive = (min(a,b)<.11 and abs(a-b)>.018 and votes>=8
                    and votes>=3*int(np.sum(best-worst>.045)))
        result = other if decisive and b<a else choice
        result["ambiguous"] = not decisive
        result["evidence"] = dict(method="mask-profile",confidence=segment["confidence"],
                                  error={choice["facing"]:a,other["facing"]:b},votes=votes,
                                  samples=int(mask.sum()))
        return result


def _clear(room,plan):
    """Test transformed meshes before committing an entire prototype family."""
    trees = {}
    def tree(key):
        if key not in trees:
            vertices,faces = [],[]
            move = plan.get(key)
            for obj in room.roots[key]:
                matrix = obj.matrix_basis.copy()
                if move:
                    matrix = Matrix.Rotation(YAW[move["facing"]],4,"Z") @ Matrix.Diagonal((*move["scale"],1))
                    matrix.translation = move["center"]
                start = len(vertices)
                vertices.extend(matrix @ v.co for v in obj.data.vertices)
                faces.extend(tuple(start+i for i in p.vertices) for p in obj.data.polygons)
            trees[key] = BVHTree.FromPolygons(vertices,faces)
        return trees[key]

    for key,item in plan.items():
        for other,old in room.placed.items():
            if other==key or old["kind"] not in KINDS | {"banquette","floor_lamp"}:
                continue
            b = plan.get(other,old)
            if any(abs(x-y)>=(w+d)/2-.001 for x,y,w,d in zip(item["center"],b["center"],item["size"],b["size"])):
                continue
            if tree(key).overlap(tree(other)):
                return False
    return True


def optimize(room,parts,segments=None):
    """Only estimate assets with unambiguous boxes. Keep all support parents fixed."""
    families,owner,counts = {},{},{}
    masks = {}
    if isinstance(segments,list) and len(segments)<=48:
        for row in segments:
            if isinstance(row,dict) and isinstance(row.get("id"),str):
                masks[row["id"]] = row if row["id"] not in masks else None
    for key,p in parts.items():
        prototype = p.get("like")
        owner[key] = owner.get(prototype,key) if isinstance(prototype,str) else key
        families.setdefault(owner[key],[]).append(key)
        ref = p.get("ref")
        counts[ref] = counts.get(ref,0)+1
    report = dict(considered=0,adjusted=[],method="projected-mesh")
    for keys in families.values():
        objects = []
        for key in keys:
            p,item = parts[key],room.placed[key]
            ref = p.get("ref")
            obs = room.space.by_id.get(ref)
            if (item["kind"] not in KINDS or p.get("mount") not in (None,"floor")
                    or key in room.payloads or (item.get("on") and item["on"] not in room.platforms)
                    or not obs or counts[ref]!=1
                    or any(row.get(k) for row in (p,obs) for k in ("occluded","clipped","truncated","locked","measured"))
                    or type(obs.get("confidence",1)) not in (int,float) or not .55<=obs.get("confidence",1)<=1):
                continue
            a,b,c,d = obs["box"]
            if (min(a,b,1-c,1-d)<.006 or min(c-a,d-b)<.022
                    or item["center"][1]-item["size"][1]/2<.04):
                continue
            objects.append(_Object(room,key,obs["box"]))
        if not objects:
            continue
        report["considered"] += len(objects)
        choices = [obj.best() for obj in objects]
        if any(c is None for c in choices):
            continue
        # A repeated design has one shared local size. If some members have
        # insufficient evidence, keep that size unchanged for the whole family.
        scale = None
        if len(keys)>1:
            scale = np.median([c["scale"] for c in choices],axis=0) if len(keys)==len(objects) else np.ones(3)
            choices = [obj.best(scale) for obj in objects]
        choices = [o.orient(c,masks.get(parts[o.key]["ref"]),scale) for o,c in zip(objects,choices)]
        if any(not c or c["score"]<max(.5,obj.score-.005) for obj,c in zip(objects,choices)):
            continue
        if sum(c["score"]-obj.score for obj,c in zip(objects,choices))<.015*len(objects):
            continue
        plan = {obj.key:c for obj,c in zip(objects,choices)}
        if not _clear(room,plan):
            continue
        for obj,c in zip(objects,choices):
            item = obj.item
            item["objectFit"] = dict(originalCenter=item["center"],originalSize=item["size"],
                                     originalFacing=item["facing"],beforeIoU=obj.score,afterIoU=c["score"],
                                     target=obj.box.tolist(),projected=c["projected"],scale=c["scale"])
            if c["facing"]!=item["facing"]:
                item["objectFit"]["orientationEstimated"] = True
                item["objectFit"]["orientationAmbiguous"] = c["ambiguous"]
                if "evidence" in c:
                    item["objectFit"]["orientationEvidence"] = c["evidence"]
            for mesh in room.roots[obj.key]:
                mesh.location = c["center"]
                mesh.rotation_euler.z = YAW[c["facing"]]
                mesh.scale = c["scale"]
            item.update(center=c["center"],size=c["size"],facing=c["facing"])
            report["adjusted"].append(obj.key)
    return report
