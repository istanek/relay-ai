"""Local, unverified image evidence. Inputs and outputs use oriented, top-left image axes.

Everything stays in memory. An inventory box is a search hint, never a measured contour.
Inverse depth may provide a boundary even if the foreground has the same color as the wall.
"""
import math
import re

import cv2 as cv
import numpy as np


_MAX_OBJECTS = 48
_MAX_SIDE = 160
_KERNEL = np.ones((3, 3), np.uint8)


def _unit(value):
    return round(min(1., max(0., float(value))), 6)


def _perspective(lines, w, h):
    """Vote for a visible vanishing point. Parallel pairs and a grid crossing are insufficient."""
    if len(lines) < 4:
        return None
    a = np.array(lines[:32], dtype=np.float64).reshape(-1, 2, 2)
    mid = a.mean(axis=1)
    delta = a[:, 1]-a[:, 0]
    lengths = np.linalg.norm(delta, axis=1)
    normals = delta[:, ::-1]*[-1., 1.]/lengths[:, None]
    intercepts = np.sum(normals*mid, axis=1)
    tol = max(2., .009*min(w, h))

    def support(point):
        residuals = np.abs(normals@point-intercepts)
        valid = (residuals <= tol) & (np.linalg.norm(mid-point, axis=1) > 5*tol)
        selected = []
        for i in np.flatnonzero(valid):
            # One vote per direction, including opposite sides of a single thick rule.
            if all(abs(normals[i] @ normals[j]) < .993 for j in selected):
                selected.append(i)
        return selected

    best = []
    for i, (x, y) in enumerate(normals):
        for j in range(i):
            u,v = normals[j]
            det = x*v-y*u
            if abs(det) < .42:
                continue
            p,q = intercepts[i],intercepts[j]
            point = ((p*v-q*y)/det, (x*q-u*p)/det)
            if 0 <= point[0] < w and 0 <= point[1] < h:
                votes = support(point)
                if len(votes) > len(best):
                    best = votes
    if len(best) < 4:
        return None
    point = np.linalg.lstsq(normals[best], intercepts[best], rcond=None)[0]
    votes = support(point)
    if len(votes) < 4 or not (0 <= point[0] < w and 0 <= point[1] < h):
        return None
    return {"vanishingPoint":[_unit(point[0]/w), _unit(point[1]/h)], "support":len(votes)}


def _structure(image):
    h,w = image.shape[:2]
    if min(w,h) < 16:
        return [], None
    gray = cv.cvtColor(image, cv.COLOR_BGR2GRAY)
    raw = cv.createLineSegmentDetector(cv.LSD_REFINE_STD).detect(gray)[0]
    if raw is None:
        return [], None
    lines = raw.reshape(-1,4).astype(np.float64)
    lengths = np.hypot(lines[:,2]-lines[:,0],lines[:,3]-lines[:,1])
    selected, axes = [], []
    minimum = max(14., .065*math.hypot(w,h))
    for k in np.argsort(-lengths)[:256]:
        if lengths[k] < minimum or len(selected) == 48:
            break
        a,b = lines[k,:2],lines[k,2:]
        if tuple(a) > tuple(b):
            a,b = b,a
        unit = (b-a)/lengths[k]
        normal = np.array([-unit[1],unit[0]])
        # Reject near-coincident shorter fragments and the reverse side of fine lines.
        mid = (a+b)/2
        if any(abs(axis@unit) > .999 and abs((mid-origin)@normal) < max(3,.004*min(w,h))
               and abs((mid-origin)@axis) < half for axis,origin,half in axes):
            continue
        selected.append([*a,*b])
        axes.append((unit,mid,lengths[k]*.5))
    normalized = [[_unit(x/w),_unit(y/h),_unit(u/w),_unit(v/h)] for x,y,u,v in selected]
    return normalized, _perspective(selected,w,h)


def _proposals(image, lab, depth, target, color):
    """Independent priors plus a graph cut. Keep an outer ring of certain background."""
    margin = cv.dilate(target, _KERNEL, iterations=2).astype(bool)
    bg = ~margin
    if bg.sum() < 12:
        return
    inside = target.astype(bool)
    labels = np.where(margin, cv.GC_PR_BGD, cv.GC_BGD).astype(np.uint8)
    labels[inside] = cv.GC_PR_FGD
    if isinstance(color,str) and re.fullmatch("#[0-9a-fA-F]{6}",color):
        bgr = np.array([int(color[i:i+2],16) for i in (5,3,1)],np.uint8)
        shade = cv.cvtColor(bgr.reshape(1,1,3), cv.COLOR_BGR2Lab)[0,0]
        matching = np.linalg.norm(lab.astype(np.float32)-shade,axis=2) < 24
        if matching[inside].mean() > max(.08,matching[bg].mean()+.12):
            yield "color", matching & margin
            labels[inside & matching] = cv.GC_PR_FGD
            labels[inside & ~matching] = cv.GC_PR_BGD
    if depth is not None:
        median = np.median(depth[bg])
        deviation = np.median(np.abs(depth[bg]-median))
        close = depth > median+max(.04,2.5*deviation)
        if close[inside].mean() > max(.08,close[bg].mean()+.12):
            yield "depth", close & margin
            labels[inside & close] = cv.GC_PR_FGD
            labels[inside & ~close] = cv.GC_PR_BGD
            # A third graph-cut feature carries proximity alongside lightness and chroma.
            chroma = 1+int(lab[:,:,2].std()>lab[:,:,1].std())
            image = cv.merge([lab[:,:,0],lab[:,:,chroma],np.rint(depth*255).astype(np.uint8)])
    bg_model = np.zeros((1,65),np.float64)
    fg_model = np.zeros_like(bg_model)
    cv.grabCut(image,labels,None,bg_model,fg_model,2,cv.GC_INIT_WITH_MASK)
    yield "grabcut", (labels == cv.GC_FGD) | (labels == cv.GC_PR_FGD)


def _validate(candidate, target, edges, lab, depth):
    """Check independent boundary evidence before accepting any proposal."""
    mask = cv.morphologyEx(candidate.astype(np.uint8),cv.MORPH_CLOSE,_KERNEL)
    n, labels, stats, _ = cv.connectedComponentsWithStats(mask,connectivity=8)
    if n < 2:
        return None
    overlap = np.bincount(labels[target > 0],minlength=n)
    best = 1+int(np.argmax(overlap[1:]))
    x,y,w,h,area = map(int,stats[best])
    target_area = int(target.sum())
    if x == 0 or y == 0 or x+w == mask.shape[1] or y+h == mask.shape[0]:
        return None
    if overlap[best] < .075*target_area or overlap[best] < .75*area or min(w,h) < 5:
        return None
    intersection = int(target[y:y+h,x:x+w].sum())
    iou = intersection/(target_area+w*h-intersection)
    if iou < .30:
        return None
    part = (labels == best).astype(np.uint8)
    rim = part > cv.erode(part,_KERNEL)
    support = float(edges[rim].mean())
    if support < .52 or support < float(edges.mean())+.15:
        return None
    outside = cv.dilate(part,_KERNEL,iterations=3) > part
    inside = part.astype(bool)
    color_gap = np.linalg.norm(np.median(lab[inside],axis=0)-np.median(lab[outside],axis=0))
    depth_gap = abs(float(np.median(depth[inside])-np.median(depth[outside]))) if depth is not None else 0.
    contrast = min(1.,max(color_gap/35.,depth_gap/.12))
    if contrast < .29:
        return None
    contours = cv.findContours(part,cv.RETR_EXTERNAL,cv.CHAIN_APPROX_SIMPLE)[0]
    outline = max(contours,key=cv.contourArea)
    epsilon = max(.9,.006*cv.arcLength(outline,True))
    polygon = cv.approxPolyDP(outline,epsilon,True)
    while len(polygon)>32:
        epsilon *= 1.4
        polygon = cv.approxPolyDP(outline,epsilon,True)
    if len(polygon)<3 or cv.contourArea(polygon)<.48*area:
        return None
    score = .45*support+.35*iou+.20*contrast
    if score < .59:
        return None
    return score, support, (x,y,x+w,y+h), polygon.reshape(-1,2)


def _segment(image, obj, depth):
    h,w = image.shape[:2]
    box = obj["box"]
    result = {"id":obj["id"], "accepted":False, "box":list(box), "contour":[], "confidence":0.}
    l,t,r,b = box
    if min(l*w,t*h,(1-r)*w,(1-b)*h) < 1:
        return dict(result,reason="cropped")
    bw,bh = (r-l)*w,(b-t)*h
    if min(bw,bh) < 9 or bw*bh > .74*w*h:
        return dict(result,reason="insufficient context")
    x0 = max(0,math.floor(l*w-max(6,.18*bw)))
    x1 = min(w,math.ceil(r*w+max(6,.18*bw)))
    y0 = max(0,math.floor(t*h-max(6,.18*bh)))
    y1 = min(h,math.ceil(b*h+max(6,.18*bh)))
    scale = min(1.,_MAX_SIDE/max(x1-x0,y1-y0))
    cw,ch = round((x1-x0)*scale),round((y1-y0)*scale)
    sx,sy = cw/(x1-x0),ch/(y1-y0)
    if min(sx*bw,sy*bh) < 7:
        return dict(result,reason="too narrow")
    def crop(a):
        return cv.resize(a[y0:y1,x0:x1],(cw,ch),interpolation=cv.INTER_AREA)
    rgb = crop(image)
    z = crop(depth) if depth is not None else None
    target = np.zeros((ch,cw),np.uint8)
    target[round((t*h-y0)*sy):round((b*h-y0)*sy),round((l*w-x0)*sx):round((r*w-x0)*sx)] = 1
    lab = cv.cvtColor(rgb,cv.COLOR_BGR2Lab)
    gradient = cv.morphologyEx(cv.GaussianBlur(lab,(3,3),.75),cv.MORPH_GRADIENT,_KERNEL).max(axis=2)
    edge = gradient >= max(14,float(np.percentile(gradient,75)))
    if z is not None:
        dz = cv.morphologyEx(cv.GaussianBlur(z,(3,3),.75),cv.MORPH_GRADIENT,_KERNEL)
        edge |= dz >= max(.036,float(np.percentile(dz,75)))
    if not edge.any():
        return dict(result,reason="weak boundaries")
    edges = cv.dilate(edge.astype(np.uint8),_KERNEL)
    for method,mask in _proposals(rgb,lab,z,target,obj.get("color")):
        evidence = _validate(mask,target,edges,lab,z)
        if evidence is None or evidence[0] <= result["confidence"]:
            continue
        confidence,support,bounds,polygon = evidence
        def xy(x,y):
            return [_unit((x0+x/sx)/w),_unit((y0+y/sy)/h)]
        result.update(accepted=True,confidence=_unit(confidence),edgeSupport=_unit(support),method=method,
                      box=xy(*bounds[:2])+xy(*bounds[2:]),contour=[xy(x+.5,y+.5) for x,y in polygon])
    if not result["accepted"]:
        result["reason"] = "no supported foreground"
    return result


def analyze_image(image, objects, depth=None):
    """Return normalized structural lines and conservative per-object segmentation proposals."""
    if not isinstance(image,np.ndarray) or image.dtype!=np.uint8 or image.ndim!=3 or image.shape[2]!=3 \
            or min(image.shape[:2])<1 or max(image.shape[:2])>1280:
        raise ValueError("Expected uint8 BGR with long edge at most 1280 pixels")
    if depth is not None and (not isinstance(depth,np.ndarray) or depth.shape!=image.shape[:2]
            or depth.dtype!=np.float32 or not np.isfinite(depth).all() or depth.min()<0 or depth.max()>1):
        raise ValueError("Expected aligned normalized finite float32 inverse depth")
    if not isinstance(objects,list) or len(objects)>_MAX_OBJECTS:
        raise ValueError("Expected up to 48 objects")
    for obj in objects:
        if not isinstance(obj,dict) or not isinstance(obj.get("id"),str) or not 1<=len(obj["id"])<=128:
            raise ValueError("Invalid observation ID")
        box = obj.get("box")
        if not isinstance(box,(list,tuple)) or len(box)!=4 or not all(type(v) in (float,int) and 0<=v<=1 for v in box) \
                or box[0]>=box[2] or box[1]>=box[3]:
            raise ValueError("Expected normalized left, top, right, bottom")
    lines,perspective = _structure(image)
    segments = []
    for obj in objects:
        try:
            segments.append(_segment(image,obj,depth))
        except cv.error:
            segments.append(dict(id=obj["id"],accepted=False,box=list(obj["box"]),contour=[],
                                 confidence=0.,reason="segmentation unavailable"))
    result = {"lines":lines, "segments":segments}
    if perspective:
        result["perspective"] = perspective
    return result
