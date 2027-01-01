"""Sparse two-view evidence. Inputs are in-memory BGR images and world-space ray hits."""
import math
import cv2
import numpy as np


def _gray(image):
    if (not isinstance(image,np.ndarray) or image.dtype != np.uint8 or image.ndim != 3
            or image.shape[2] != 3 or min(image.shape[:2]) < 48 or image.size > 3*64_000_000):
        raise ValueError("Expected an 8-bit BGR image")
    factor = min(1.,2048/max(image.shape[:2]))
    if factor < 1:
        image = cv2.resize(image,None,fx=factor,fy=factor,interpolation=cv2.INTER_AREA)
    return cv2.cvtColor(image,cv2.COLOR_BGR2GRAY)


def _features(gray,detector,binary):
    points,descriptors = detector.detectAndCompute(gray,None)
    if descriptors is None:
        return None,None
    order = sorted(range(len(points)),key=lambda i:-points[i].response)
    # Prevent a large textured region from exhausting the matching budget.
    h,w = gray.shape
    slots,indices = {},[]
    for i in order:
        x,y = points[i].pt
        key = int(x*10/w),int(y*10/h)
        if slots.get(key,0) < 100:
            indices.append(i)
            slots[key] = slots.get(key,0)+1
        if len(indices) >= 6000:
            break
    desc = descriptors[indices]
    if not binary:
        # RootSIFT reduces sensitivity to a change in lighting between views.
        desc = np.sqrt(desc/np.maximum(desc.sum(axis=1,keepdims=True),1e-8))
    return np.array([points[i].pt for i in indices]),desc


def _mutual(first,second,binary=False):
    pa,da = first
    pb,db = second
    if da is None or db is None or min(len(da),len(db)) < 2:
        return []
    matcher = cv2.BFMatcher(cv2.NORM_HAMMING if binary else cv2.NORM_L2)
    def nearest(x,y):
        return {m.queryIdx:(m.trainIdx,m.distance/n.distance) for m,n in matcher.knnMatch(x,y,k=2)
                if m.distance < .82*n.distance}
    forward,reverse = nearest(da,db),nearest(db,da)
    return [(max(d,reverse[j][1]),*pa[i],*pb[j]) for i,(j,d) in forward.items()
            if j in reverse and reverse[j][0]==i]


def _tilted(gray,detector,angle):
    """Simulate foreshortening, then undo the warp on detected coordinates."""
    h,w = gray.shape
    axis = [math.cos(angle),math.sin(angle)]
    transform = np.eye(2)-.38*np.outer(axis,axis)
    corners = np.array([[0,0],[w,0],[0,h],[w,h]]) @ transform.T
    delta = corners.min(axis=0)
    size = tuple(np.ceil(corners.max(axis=0)-delta).astype(int))
    view = cv2.warpAffine(cv2.GaussianBlur(gray,(3,3),.65),np.column_stack((transform,-delta)),size)
    points,descriptors = _features(view,detector,False)
    if points is None:
        return None,None
    points = (points+delta) @ np.linalg.inv(transform).T
    inside = np.all((points>=3)&(points<[w-3,h-3]),axis=1)
    return points[inside],descriptors[inside]


def _area(points):
    if len(points)<3:
        return 0.
    return float(cv2.contourArea(cv2.convexHull(np.asarray(points,dtype=np.float32))))


def match_pair(primary, other):
    """Return mutually matched normalized image points and a two-view geometry check."""
    raw = _gray(primary),_gray(other)
    equalize = cv2.createCLAHE(clipLimit=2.,tileGridSize=(12,12))
    a,b = (equalize.apply(gray) for gray in raw)
    sift = cv2.SIFT_create(nfeatures=10000,contrastThreshold=.018)
    first,second = _features(a,sift,False),_features(b,sift,False)
    candidates = _mutual(first,second)
    if len(candidates)<400:
        akaze = cv2.AKAZE_create(threshold=.0008)
        candidates.extend(_mutual(_features(a,akaze,True),_features(b,akaze,True),True))
        candidates.extend(_mutual(*(_features(gray,sift,False) for gray in raw)))
    if len(candidates)<200 and first[0] is not None and second[0] is not None:
        tilted = cv2.SIFT_create(nfeatures=4000,contrastThreshold=.018)
        for angle in (0.,math.pi/3,2*math.pi/3):
            candidates.extend(_mutual(_tilted(a,tilted,angle),second))
            candidates.extend(_mutual(first,_tilted(b,tilted,angle)))
    points = [row[1:] for row in sorted(candidates)]
    dims = np.array([a.shape[1],a.shape[0],b.shape[1],b.shape[0]])
    pairs = (np.asarray(points)+.5)/dims if points else []
    return verify_matches(pairs,a.shape,b.shape)


def verify_matches(pairs,primary_shape,other_shape):
    """Check normalized tentative matches from any detector, best matches first."""
    sizes = np.asarray([primary_shape[:2],other_shape[:2]],dtype=float)
    if sizes.shape != (2,2) or not np.isfinite(sizes).all() or sizes.min()<1:
        raise ValueError("Invalid image shape")
    if len(pairs)>50000:
        raise ValueError("Too many candidate matches")
    uv = np.asarray(pairs,dtype=float)
    if not len(pairs):
        uv = np.empty((0,4))
    if uv.shape!=(len(pairs),4):
        raise ValueError("Expected pairs of image coordinates")
    if not np.isfinite(uv).all() or np.any((uv<0)|(uv>1)):
        raise ValueError("Expected normalized correspondences")
    # Use the same geometry thresholds for downsampled and native-resolution
    # matches. Fitting in pixels also accounts for the two image aspect ratios.
    dims = (sizes[:,::-1]*np.minimum(1,2048/sizes.max(axis=1,keepdims=True))).ravel()
    seen,distinct = [set(),set()],[]
    for i,row in enumerate(np.rint(uv*dims/3).astype(int)):
        a,b = tuple(row[:2]),tuple(row[2:])
        if a not in seen[0] and b not in seen[1]:
            distinct.append(i)
            seen[0].add(a)
            seen[1].add(b)
    uv = uv[distinct]
    report = dict(accepted=False,status="weak",reason="Too few mutual matches",pairs=[],
                  rawMatches=len(uv),fundamentalInliers=0,homographyInliers=0)
    if len(uv)<8:
        return report
    xy = uv*dims
    left,right = xy[:,:2].copy(),xy[:,2:].copy()
    # MAGSAC tolerances are pixels at the working resolutions. When viewpoint
    # change leaves mostly distractors, additionally exploit descriptor ranking.
    F, fm = cv2.findFundamentalMat(left,right,cv2.USAC_MAGSAC,2.2,.999,12000)
    if F is None or fm.sum()<.4*len(xy):
        ranked,rm = cv2.findFundamentalMat(left,right,cv2.USAC_PROSAC,2.2,.999,12000)
        if ranked is not None and (F is None or rm.sum()>fm.sum()):
            F,fm = ranked,rm
    H, hm = cv2.findHomography(left,right,cv2.USAC_MAGSAC,3.,maxIters=10000,confidence=.999)
    f = fm.ravel()!=0 if F is not None else np.zeros(len(xy),dtype=bool)
    h = hm.ravel()!=0 if H is not None else np.zeros(len(xy),dtype=bool)
    if H is not None:
        warped = cv2.perspectiveTransform(left[:,None,:],H)[:,0,:]
        on_plane = np.linalg.norm(warped-right,axis=1)<4.
    else:
        on_plane = h
    off = int((f & ~on_plane).sum())
    report.update(fundamentalInliers=int(f.sum()),homographyInliers=int(h.sum()),offPlane=off)
    planar = h.sum()>=10 and off<max(6,.12*f.sum())
    mask = h if planar else f
    # Seven points can fit a fundamental matrix even in pure noise. Require
    # appreciable support relative to both search size and random consensus.
    if mask.sum()<max(12,.10*len(xy),7+1.25*math.sqrt(len(xy))):
        return dict(report,reason="Insufficient geometric consensus")
    uv = uv[mask]
    coverage = [_area(uv[:,:2]),_area(uv[:,2:])]
    report["coverage"] = coverage
    if min(coverage)<.012:
        return dict(report,reason="Matches confined to a narrow region")
    # Prefer the best matches in each cell before filling denser regions.
    cells = (uv*8).astype(int)
    used = [{},{}]
    pairs = []
    for p,c in zip(uv,cells):
        keys = tuple(c[:2]),tuple(c[2:])
        if any(hist.get(k,0)>=8 for hist,k in zip(used,keys)):
            continue
        for hist,k in zip(used,keys):
            hist[k] = hist.get(k,0)+1
        pairs.append(p.tolist())
    if len(pairs)<12:
        return dict(report,reason="Too few spatially distinct points")
    if planar:
        return dict(report,status="planar",reason="A single plane or rotation explains the matches",pairs=pairs)
    return dict(report,accepted=True,status="matched",reason="",pairs=pairs)


def _intrinsic(logf,aspect):
    focal = math.exp(logf)
    return np.array([[focal,0.,.5],[0.,focal,.5/aspect],[0.,0.,1.]])


def _logf(fov):
    return math.log(.5/math.tan(math.radians(fov)/2))


def _project(xyz,uv,aspect,camera,centered=False):
    rotation = cv2.Rodrigues(camera[:3])[0]
    t = camera[3:6]
    if centered:
        # Under room bounds, optimise world camera centre C instead of t=-RC.
        xyz = xyz-t
        t = np.zeros(3)
    image,j = cv2.projectPoints(xyz,camera[:3],t,_intrinsic(camera[6],aspect),None)
    error = image.reshape(-1,2)-uv
    front = xyz @ rotation[2]+t[2] > .001
    error[~front] = 1.
    # Differentiate both focal axes together, with square pixels and a fixed
    # principal point. No independent lens shift or radial distortion is fitted.
    jac = np.column_stack((j[:,:6],math.exp(camera[6])*(j[:,6]+j[:,7])))
    if centered:
        jac[:,3:6] = -jac[:,3:6] @ rotation
    jac[np.repeat(~front,2)] = 0.
    return error,jac


def _refine(xyz,uv,aspect,camera,bounds=None):
    """Graduated Cauchy loss on training points only, with bounded log focal."""
    low,high = np.full(7,-np.inf),np.full(7,np.inf)
    low[6],high[6] = _logf(115),_logf(20)
    if bounds is not None:
        low[3:6],high[3:6] = bounds
    camera = np.clip(camera,low,high)
    for radius in (.018,.008,.003):
        damping = .001
        for _ in range(20):
            residual,j = _project(xyz,uv,aspect,camera,bounds is not None)
            square = np.sum(residual**2,axis=1)/radius**2
            weights = np.repeat(1/(1+square),2)
            normal = j.T @ (weights[:,None]*j)
            rhs = j.T @ (weights*residual.ravel())
            damped = normal + damping*np.diag(normal.diagonal()+1e-8)
            free = ~(((camera<=low+1e-10)&(rhs>0)) | ((camera>=high-1e-10)&(rhs<0)))
            step = np.zeros(7)
            step[free] = np.linalg.solve(damped[np.ix_(free,free)],rhs[free])
            if np.linalg.norm(step)<1e-9:
                break
            trial = np.clip(camera-step,low,high)
            changed,_ = _project(xyz,uv,aspect,trial,bounds is not None)
            if np.log1p(np.sum(changed**2,axis=1)/radius**2).sum() < np.log1p(square).sum():
                camera,damping = trial,max(1e-8,damping/3)
            else:
                damping *= 5
    return camera


def _inside(xyz,uv,aspect,original,bounds):
    """Choose one bounded candidate using training data exclusively."""
    origin = -cv2.Rodrigues(original[:3])[0].T @ original[3:6]
    edge = np.clip(origin,*bounds)
    midpoint = bounds.mean(axis=0)
    residual,_ = _project(xyz,uv,aspect,original)
    weights = 1/(1+np.sum(residual**2,axis=1)/.018**2)
    best,cost = None,math.inf
    # Clamping a distant camera changes its viewing direction. Align bearing
    # vectors by a proper rotation before LM so it can recover substantial yaw.
    for center in (edge,.7*edge+.3*midpoint,midpoint):
        rays = xyz-center
        rays /= np.maximum(np.linalg.norm(rays,axis=1,keepdims=True),1e-9)
        for logf in (original[6],_logf(84),_logf(54)):
            image = np.column_stack((uv-[.5,.5/aspect],np.full(len(uv),math.exp(logf))))
            image /= np.linalg.norm(image,axis=1,keepdims=True)
            u,_,vt = np.linalg.svd((image*weights[:,None]).T @ rays)
            u[:,-1] *= np.linalg.det(u @ vt)
            rot = cv2.Rodrigues(u @ vt)[0].ravel()
            candidate = _refine(xyz,uv,aspect,np.r_[rot,center,logf],bounds)
            rotation = cv2.Rodrigues(candidate[:3])[0]
            candidate[3:6] = -rotation @ candidate[3:6]
            error,_ = _project(xyz,uv,aspect,candidate)
            score = np.minimum(np.sum(error**2,axis=1),.018**2).sum()
            if score<cost:
                best,cost = candidate,score
    return best


def solve_pose(pairs,xyz,other_aspect,bounds=None):
    """Estimate a second Blender camera from scene hits. Error units are image widths."""
    aspect = float(other_aspect)
    if not .1<=aspect<=10 or len(pairs)>4096:
        raise ValueError("Invalid image aspect or excessive correspondences")
    if bounds is not None:
        bounds = np.asarray(bounds,dtype=float)
        if bounds.shape!=(2,3) or not np.isfinite(bounds).all() or np.any(bounds[0]>=bounds[1]):
            raise ValueError("Expected finite lower and upper camera bounds")
    points = np.asarray(xyz,dtype=float)
    matches = np.asarray(pairs,dtype=float)
    if len(pairs) and (points.shape!=(len(pairs),3) or matches.shape!=(len(pairs),4)
                       or not np.isfinite(matches).all() or np.any((matches<0)|(matches>1))):
        raise ValueError("Expected normalized pairs and one scene hit per pair")
    report = dict(accepted=False,reason="Too few valid world hits",units="image_width",hitCount=0)
    if not len(pairs):
        return report
    # Deduplicate before splitting so no repeated feature appears in both sets.
    seen,next_seen,indices = set(),set(),[]
    for i in np.flatnonzero(np.isfinite(points).all(axis=1)):
        a,b = np.rint(matches[i].reshape(2,2)*2000).astype(int)
        if tuple(a) not in seen and tuple(b) not in next_seen:
            indices.append(int(i))
            seen.add(tuple(a))
            next_seen.add(tuple(b))
    report["hitCount"] = len(indices)
    if len(indices)<12:
        return report
    order = np.random.default_rng(42).permutation(indices)
    n = max(3,round(.22*len(order)))
    test,train = order[:n],order[n:]
    report.update(train=dict(count=len(train),indices=train.tolist()),test=dict(count=n,indices=test.tolist()))
    # A virtual sensor of unit width makes every threshold independent of size.
    image = matches[:,2:]/[1.,aspect]
    origin = np.median(points[train],axis=0)
    spread = np.median(np.linalg.norm(points[train]-origin,axis=1))
    if spread<1e-7:
        return dict(report,reason="Coincident scene hits")
    world = (points-origin)/spread
    x,u = world[train],image[train]
    def supported(p):
        s = np.linalg.svd(p-p.mean(axis=0),compute_uv=False)
        return s[-1]>.01*s[0] and s[0]>1e-6
    if not supported(x) or _area(matches[train,2:])<.01:
        return dict(report,reason="Planar or poorly distributed training hits")
    best,cost = None,math.inf
    for fov in range(22,115,5):
        ok,rotation,translation,inliers = cv2.solvePnPRansac(
            x,u,_intrinsic(_logf(fov),aspect),None,flags=cv2.SOLVEPNP_AP3P,
            iterationsCount=1200,reprojectionError=.018,confidence=.999)
        if not ok or inliers is None or len(inliers)<6:
            continue
        trial = np.r_[rotation.ravel(),translation.ravel(),_logf(fov)]
        if not np.isfinite(trial).all():
            continue
        error,_ = _project(x,u,aspect,trial)
        score = np.minimum(np.sum(error**2,axis=1),.018**2).sum()
        if score<cost:
            best,cost = trial,score
    if best is None:
        return dict(report,reason="No consistent perspective pose")
    def validate(camera):
        result = dict(report)
        for name,ids in (("train",train),("test",test)):
            residual,jac = _project(world[ids],image[ids],aspect,camera)
            errors = np.linalg.norm(residual,axis=1)
            good = errors<=.018
            result[name] = dict(report[name],inliers=int(good.sum()),median=float(np.median(errors)),
                                p90=float(np.quantile(errors,.9)),inlierIndices=ids[good].tolist())
            if name=="train":
                meaningful = (good.sum()>=max(7,.45*len(ids)) and supported(x[good])
                              and _area(matches[ids[good],2:])>=.01
                              and np.linalg.cond(jac[np.repeat(good,2)])<1e5)
            elif good.sum()<max(3,.5*len(ids)) or np.median(errors)>.018:
                return dict(result,reason="Held-out reprojection failed")
        if not meaningful:
            return dict(result,reason="Insufficient non-planar training consensus")
        rotation = cv2.Rodrigues(camera[:3])[0]
        matrix = np.eye(4)
        matrix[:3,:3] = rotation.T @ np.diag([1.,-1.,-1.])
        matrix[:3,3] = origin-spread*(rotation.T @ camera[3:6])
        return dict(result,accepted=True,reason="",matrixWorld=matrix.tolist(),
                    lensFov=math.degrees(2*math.atan(.5/math.exp(camera[6]))))

    camera = _refine(x,u,aspect,best)
    if bounds is None:
        return validate(camera)
    center = origin-spread*(cv2.Rodrigues(camera[:3])[0].T @ camera[3:6])
    if np.all((bounds[0]<=center)&(center<=bounds[1])):
        return dict(validate(camera),cameraOutside=False)
    margin = np.minimum(.0001,(bounds[1]-bounds[0])*.01)
    inner = (bounds+np.stack((margin,-margin))-origin)/spread
    alternative = validate(_inside(x,u,aspect,camera,inner))
    if alternative["accepted"]:
        return dict(alternative,cameraOutside=False,constrained=True)
    return dict(validate(camera),cameraOutside=True,boundedAttempt=alternative)
