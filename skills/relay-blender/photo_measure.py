"""Visible geometry measurements for the two calibrated photo views."""
from bisect import bisect_right
import bpy
import math
from mathutils import Matrix
import numpy as np
from projection import _geometry


def _rays(scene):
    camera=scene.camera.evaluated_get(bpy.context.evaluated_depsgraph_get())
    _,names,ends,tree=_geometry(scene,camera,1,1,())
    rt,_,lb,lt=camera.data.view_frame(scene=scene)
    pose=camera.matrix_world.normalized()
    eye,axes=pose.translation,pose.to_3x3()
    near=camera.data.clip_start
    limit=camera.data.clip_end
    def cast(u,v):
        ray=axes @ (lt+float(u)*(rt-lt)+float(v)*(lb-lt))/(-lt.z)
        hit,_,idx,_=tree.ray_cast(eye+near*ray,ray,(limit-near)*ray.length)
        if idx is None:return None,None,None
        return names[bisect_right(ends,idx)],list(hit),float((hit-eye).dot(ray)/ray.length_squared)
    return cast


def _depth(scene_depth, observed):
    # Fit relative inverse depth to the current geometry, not an absolute tape measure.
    values=np.asarray(observed,float)
    if values.shape!=scene_depth.shape or not np.isfinite(values).all():raise ValueError("Invalid depth grid")
    row,col=np.indices(values.shape)
    holdout=(row*3+col)%5==0
    valid=(scene_depth>.08)&(scene_depth<120)
    test=valid & holdout
    train=valid & ~holdout
    if train.sum()<80 or test.sum()<20 or np.ptp(values[train])<.05:return {"accepted":False}
    x=values[train]
    b=1/scene_depth[train]
    a=np.stack([x,np.ones_like(x)],axis=1)
    weights=np.ones(len(b))
    for _ in range(6):
        params=np.linalg.lstsq(a*weights[:,None],b*weights,rcond=None)[0]
        e=np.abs(a@params-b)
        weights=np.minimum(1, max(.005,1.5*np.median(e))/np.maximum(e,1e-8))**.5
    scale,bias=map(float,params)
    target=1/scene_depth[test]
    predicted=scale*values[test]+bias
    err=float(np.median(np.abs(predicted-target)))
    flat=float(np.median(np.abs(target-np.median(b))))
    return dict(accepted=bool(scale>0 and err<.93*flat),scale=scale,bias=bias,
                test=int(test.sum()),medianError=err,constantError=flat)


def _fill(x,y,poly):
    # Even-odd polygon coverage at fixed pixel centers.
    mask=np.zeros(x.shape,bool)
    for (x0,y0),(x1,y1) in zip(poly,poly[1:]+poly[:1]):
        if abs(y1-y0)>1e-9:
            mask ^= ((y0>y)!=(y1>y)) & (x < x0+(y-y0)*(x1-x0)/(y1-y0))
    return mask


def measure(scene,data,vision,secondary=False):
    cast=_rays(scene)
    stereo=vision.get("stereo",{})
    grid=(stereo if secondary else vision)["depth"]["grid"]
    z=np.zeros((36,48),float)
    for j,i in np.ndindex(z.shape):
        z[j,i]=cast((i+.5)/48,(j+.5)/36)[2] or 0
    depth=_depth(z,grid)
    if secondary:return {"depth":depth}
    pairs=stereo.get("pairs",[])
    if len(pairs)>4096:raise ValueError("Excessive matches")
    hits=[cast(u,v) for u,v,_,_ in pairs]
    rows=[]
    segments=[s for s in vision["segments"] if s["accepted"] and s["id"] in data["refs"]]
    visibility=None
    if data["refs"]:
        y,x=np.indices((108,144),float)
        x=(x+.5)/144
        y=(y+.5)/108
        visible=np.asarray([cast(u,v)[0] or "" for u,v in zip(x.flat,y.flat)]).reshape(x.shape)
        # A compact first-hit layer, never sent to the model. Pxxx labels bind
        # to geometry.parts within this build only. Room faces use fixed names.
        labels={}
        cells=[]
        for name in visible.flat:
            parts=str(name).split(".",2)
            key=".".join(parts[:2] if parts[0]=="Room" else parts[:1])+"."
            cells.append(labels.setdefault(key,len(labels)))
        visibility=dict(labels=list(labels),cells=cells,width=x.shape[1],height=x.shape[0])
        for seg in segments:
            prefixes=tuple(data["refs"][seg["id"]])
            actual=np.asarray([name.startswith(prefixes) for name in visible.flat]).reshape(x.shape)
            mask=_fill(x,y,seg["contour"])
            if mask.sum()<5:continue
            iou=np.sum(mask & actual)/max(1,np.sum(mask | actual))
            rows.append(dict(id=seg["id"],iou=round(float(iou),4),confidence=seg["confidence"]))
    return dict(depth=depth,masks=rows,visibility=visibility,xyz=[p for _,p,_ in hits],surfaces=[k for k,_,_ in hits])


def install_camera(scene,fit):
    if not fit.get("accepted"):return
    fov=fit["lensFov"]
    matrix=np.asarray(fit["matrixWorld"],float)
    if (not 19<=fov<=116 or matrix.shape!=(4,4) or not np.isfinite(matrix).all() or
        not np.allclose(matrix[:3,:3].T@matrix[:3,:3],np.eye(3),atol=1e-5) or
        abs(np.linalg.det(matrix[:3,:3])-1)>.0001 or not np.allclose(matrix[3],[0,0,0,1])):
        raise ValueError("Invalid alternate camera transform")
    cam=scene.camera.copy()
    cam.data=scene.camera.data.copy()
    cam.name="Alternate photograph"
    scene.collection.objects.link(cam)
    cam.data.lens=18/math.tan(math.radians(fov/2))
    cam.data.shift_y=0
    cam.data.shift_x=0
    cam.matrix_world=Matrix(matrix.tolist())
    bpy.context.view_layer.update()
    return cam
