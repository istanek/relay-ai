"""Separate depth-cloud camera hypothesis for an origin camera looking along +Y."""
import math
import numpy as np
from photo_stereo import solve_pose


def _partition(matches, valid):
    # Mirror solve_pose's deterministic split before reading any metric depths.
    # The returned IDs are checked against the solver's actual assignments.
    left,right,ids = set(),set(),[]
    for i in np.flatnonzero(valid):
        a,b = np.rint(matches[i].reshape(2,2)*2000).astype(int)
        if tuple(a) not in left and tuple(b) not in right:
            ids.append(int(i))
            left.add(tuple(a))
            right.add(tuple(b))
    order = np.random.default_rng(42).permutation(ids)
    n = max(3,round(.22*len(order)))
    return order[n:],order[:n]


def _calibrate(values, depth):
    """Robust positive-slope fit: reciprocal axial metres = scale*value + shift."""
    if np.min(depth)<=.01 or np.ptp(values)<1e-5:
        return None
    target = 1/depth
    # Use separated pairs for the median-slope seed. Limit quadratic work.
    sample = np.linspace(0,len(values)-1,min(len(values),256),dtype=int)
    a,b = np.triu_indices(len(sample),1)
    i,j = sample[a],sample[b]
    keep = abs(values[i]-values[j])>.10*np.ptp(values)
    i,j = i[keep],j[keep]
    slope = np.median((target[i]-target[j])/(values[i]-values[j]))
    if not slope>0:
        return None
    design = np.column_stack((values,np.ones(len(values))))
    coef = np.array([slope,np.median(target-slope*values)])
    for _ in range(12):
        # Relative residuals prevent nearby foreground objects from setting
        # the metric scale of the entire room.
        residual = (design @ coef-target)/target
        radius = max(.035,1.5*np.median(abs(residual)))
        weights = 1/(target*np.sqrt(1+(residual/radius)**2))
        update = np.linalg.lstsq(design*weights[:,None],target*weights,rcond=None)[0]
        if update[0]<=0:
            return None
        coef = update
    error = abs((design @ coef-target)/target)
    return dict(scale=float(coef[0]),shift=float(coef[1]),count=len(values),
                medianRelativeError=float(np.median(error)),p90RelativeError=float(np.quantile(error,.9)))


def _mesh_test(pose, points, matches, ids, aspect):
    matrix = np.asarray(pose["matrixWorld"])
    camera = (points[ids]-matrix[:3,3]) @ matrix[:3,:3]
    focal = .5/math.tan(math.radians(pose["lensFov"])/2)
    visible = -camera[:,2]>.001
    predicted = focal*camera[:,:2]*[1,-1]/np.maximum(.001,-camera[:,2:])
    expected = (matches[ids,2:]-.5)/[1.,aspect]
    errors = np.linalg.norm(predicted-expected,axis=1)
    errors[~visible] = 1.
    inliers = errors<=.018
    return dict(count=len(ids),indices=ids.tolist(),inliers=int(inliers.sum()),
                inlierIndices=ids[inliers].tolist(),median=float(np.median(errors)),
                p90=float(np.quantile(errors,.9)),behind=int((~visible).sum()))


def depth_pose(pairs,xyz,other_aspect,bounds,relative,primary):
    """Fit relative depth on training hits, then verify both depth and actual mesh hits."""
    report = dict(accepted=False,method="relative-depth",units="image_width")
    if not len(pairs) or len(pairs)>4096 or len(xyz)!=len(pairs):
        return dict(report,reason="Missing or excessive point correspondences")
    matches = np.asarray(pairs,dtype=float)
    points = np.asarray([p if p is not None else (np.nan,)*3 for p in xyz],dtype=float)
    values = np.asarray(relative,dtype=float)
    if (matches.shape!=(len(pairs),4) or points.shape!=(len(pairs),3) or values.shape!=(len(pairs),)
            or not np.isfinite(matches).all() or np.any((matches<0)|(matches>1))):
        raise ValueError("Invalid correspondences or depth samples")
    fov,horizon,aspect = (float(primary[k]) for k in ("fov","horizon","aspect"))
    if not (10<=fov<=150 and -500<=horizon<=1500 and .1<=aspect<=10):
        raise ValueError("Invalid primary camera")
    valid = np.isfinite(points).all(axis=1)
    train,test = _partition(matches,valid)
    if len(train)+len(test)<12:
        return dict(report,reason="Too few mesh hits for metric calibration")
    if not np.isfinite(values[valid]).all() or np.any((values[valid]<0)|(values[valid]>1)):
        return dict(report,reason="Invalid inverse depth samples")
    calibration = _calibrate(values[train],points[train,1])
    if calibration is None:
        return dict(report,reason="No positive inverse depth relationship")
    report["calibration"] = calibration
    if calibration["medianRelativeError"]>.30:
        return dict(report,reason="Metric calibration inconsistent with training hits")
    inverse = calibration["scale"]*values[valid]+calibration["shift"]
    if inverse.min()<=0:
        return dict(report,reason="Nonpositive metric inverse depth")
    scale = 2*math.tan(math.radians(fov)/2)
    u,v = matches[valid,:2].T
    rays = np.column_stack(((u-.5)*scale,np.ones(len(u)),(horizon/1000-v)*scale/aspect))
    # Preserve misses. Filling them would reshuffle the existing held-out mesh
    # hits and permit a test point to become a calibration input.
    cloud = np.full_like(points,np.nan)
    cloud[valid] = rays/inverse[:,None]
    pose = solve_pose(matches,cloud,other_aspect,bounds)
    if pose.get("train",{}).get("indices")!=train.tolist() or pose.get("test",{}).get("indices")!=test.tolist():
        return dict(report,reason="Depth and mesh split mismatch")
    report.update(pose)
    if not pose["accepted"]:
        return report
    mesh = _mesh_test(pose,points,matches,test,float(other_aspect))
    report["meshTest"] = mesh
    if mesh["inliers"]<max(3,.5*len(test)) or mesh["median"]>.018:
        report.pop("matrixWorld")
        report.pop("lensFov")
        report.update(accepted=False,reason="Held-out original mesh reprojection failed")
    return report
