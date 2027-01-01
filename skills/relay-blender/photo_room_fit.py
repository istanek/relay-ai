"""Bounded resection for level architectural views. Keeps supplied spans immutable."""
from copy import deepcopy
import math
import numpy as np
import photo_space as ps


def _number(x):
    return type(x) in (float,int) and math.isfinite(x)


def _unit(values):
    return isinstance(values,(list,tuple)) and len(values)==4 and all(_number(v) and 0<=v<=1 for v in values)


def _horizon(lines,aspect):
    """Vote on the central vertical axis. Reject parallel or ambiguous line families."""
    rays=[]
    for x,y,u,v in lines:
        dx,dy=u-x,v-y
        if abs(dx)<.065 or abs(dy)<.03 or math.hypot(aspect*dx,dy)<.12:continue
        slope=dy/dx
        ordinate=y+(.5-x)*slope
        if .09<ordinate<.91:rays.append((ordinate,math.atan(slope/aspect)))
    votes=[]
    for h,_ in rays:
        group=[]
        for y,angle in sorted(rays,key=lambda r:abs(r[0]-h)):
            if abs(y-h)<.025 and all(abs(angle-a)>.09 for _,a in group):
                group.append((y,angle))
        if len(group)>=3 and min(a for _,a in group)<-.09 and max(a for _,a in group)>.09:
            votes.append((len(group),float(np.median([y for y,_ in group]))))
    if not votes:return None
    count,y=max(votes)
    if any(n>=count and abs(h-y)>.045 for n,h in votes):return None
    return y


def _anchors(draft,space,evidence,length):
    """Associate observed boundaries with independent image lines and object masks."""
    room=draft["room"]
    lines=[line for line in evidence.get("lines",[])[:48] if _unit(line)]
    shell={}
    horizon=_horizon(lines,space.aspect)
    if horizon is not None:shell["horizon"]=horizon
    # A side wall touches one image border. Use only its interior joint.
    for key,index,border in [("left",2,0),("right",0,1),("ceiling",3,0),("floor",1,1)]:
        ref=room.get(key+"Ref")
        if not isinstance(ref,str):continue
        item=space.by_id.get(ref,{})
        if not _number(item.get("confidence",1)) or not .55<=item.get("confidence",1)<=1:continue
        box=item.get("box")
        if not _unit(box) or abs(box[(index+2)%4]-border)>.03:continue
        mark=box[index]
        if not (.045<mark<.955) or (index%2==0 and (mark-.5)*(border-.5)<=0):continue
        edges=[]
        for line in lines:
            x,u=line[0::2] if index%2==0 else line[1::2]
            y,v=line[1::2] if index%2==0 else line[0::2]
            if abs(x-u)>.016 or abs((x+u)*.5-mark)>.04:continue
            other=1-index%2
            common=min(box[other+2],max(y,v))-max(box[other],min(y,v))
            if common>=.12:edges.append((abs((x+u)*.5-mark),-common,(x+u)*.5))
        if edges:shell[key]=min(edges)[2]
    masks={s["id"]:s for s in evidence.get("segments",[])[:48]
           if s.get("accepted") and _number(s.get("confidence")) and .5<=s["confidence"]<=1 and _unit(s.get("box"))}
    sizes,objects={},[]
    parts=draft.get("parts",[])
    refs=[part.get("ref") for part in parts if isinstance(part,dict)]
    for part in parts:
        if not isinstance(part,dict) or not isinstance(part.get("id"),str):continue
        if part.get("like") is not None and not isinstance(part["like"],str):continue
        dims=sizes.get(part.get("like"),part.get("size"))
        if not isinstance(dims,list) or len(dims)!=3 or not all(_number(d) and .02<=d<=10 for d in dims):continue
        sizes[part["id"]]=dims
        if part.get("kind") not in ("chair","dining_table","cabinet","lounge","banquette"):continue
        if part.get("on") or part.get("parent") or part.get("mount") not in (None,"floor"):continue
        ref=part.get("ref")
        if not isinstance(ref,str) or refs.count(ref)!=1:continue
        item=space.by_id.get(ref,{})
        seg=masks.get(ref,{})
        if any(obj.get(k) for obj in [item,part,seg] for k in ("occluded","clipped","truncated")):continue
        box=item.get("box")
        if not _unit(box) or not _number(item.get("confidence",1)) or not .55<=item.get("confidence",1)<=1:continue
        if seg and ps.iou(box,seg["box"])<.56:continue
        def complete(b):
            return min(b[0],b[1],1-b[2],1-b[3])>.008 and b[2]-b[0]>.025 and b[3]-b[1]>.03
        if not complete(box) or (seg and not complete(seg["box"])):continue
        a,b,c,d=[(x+y)*.5 for x,y in zip(box,seg["box"])] if seg else box
        w,t,h=dims
        if part.get("facing") in ("left","right"):w,t=t,w
        depth=part.get("depth")
        if not _number(depth) or depth-t*.5<.4 or depth>length:continue
        objects.append((w,t,h,depth,c-a,b,d,bool(seg)))
    return shell,objects


def _solve(prior,lo,hi,residuals):
    """Robust bounded Gauss-Newton with backtracking and a fixed regularizer."""
    def cost(e):
        return float(np.sum(np.sqrt(1+e*e)-1))
    params=prior.copy()
    initial=cost(residuals(prior))
    for _ in range(14):
        e=residuals(params)
        j=np.column_stack([(residuals(params+d)-e)*1e5 for d in np.eye(5)*1e-5])
        weights=(1+e**2)**-.25
        delta=np.linalg.lstsq(j*weights[:,None],e*weights,rcond=None)[0]
        trials=[np.clip(params-alpha*delta,lo,hi) for alpha in (1,.5,.25,.125)]
        candidate=min(trials,key=lambda v:cost(residuals(v)))
        if cost(residuals(candidate))>=cost(e)-1e-6:break
        params=candidate
    return params,initial,cost(residuals(params))


def _single(draft,features,evidence):
    room=draft["room"]
    if (evidence.get("stereo") or {}).get("accepted") or any(
        r.get(k) for r in (room,draft) for k in ("cameraLocked","locked","measured")):return draft,None
    # A distant off-axis vanishing point contradicts this front-facing camera model.
    hint=evidence.get("perspective")
    point=hint.get("vanishingPoint") if isinstance(hint,dict) else None
    if isinstance(point,(list,tuple)) and len(point)==2 and all(_number(x) for x in point):
        if abs(point[0]-.5)>.085:return draft,None
    space=ps.Space(draft,features)
    width,length,height=room.get("width"),room.get("length"),room.get("height",2.65)
    if not all(_number(v) and 1<=v<=35 for v in (width,length,height)) or not space.eye+.15<height<8:return draft,None
    left,distance=room.get("cameraX",width/2),room.get("distance",length*.8)
    if not _number(left) or not _number(distance):return draft,None
    shell,objects=_anchors(draft,space,evidence,length)
    masked=sum(int(o[-1]) for o in objects)
    # Box-only self-agreement cannot establish a camera. Require a vanishing
    # point, corroborated room joints or multiple independent silhouettes.
    vertical=set(shell)&{"ceiling","floor","horizon"}
    if not vertical and masked<3:return draft,None
    if "horizon" not in shell and len(shell)+masked<3:return draft,None
    prior=np.array([1000*space.unit,space.h/1000,space.eye,left,distance],float)
    radius=np.array([prior[0]*.23,.125,.23,width*.12,length*.14])
    lo=np.maximum(prior-radius,[.41,.10,.55,.15,.55])
    hi=np.minimum(prior+radius,[2.45,.90,height-.17,width-.15,length-.1])
    if np.any(prior<lo) or np.any(prior>hi):return draft,None
    def shell_errors(p):
        s,h,eye,x,z=p
        q=1/(s*z)
        predicted=dict(left=.5-x*q,right=.5+(width-x)*q,horizon=h,
                       ceiling=h-(height-eye)*space.aspect*q,floor=h+eye*space.aspect*q)
        return [(predicted[key]-value)/(.019 if key=="horizon" else .035) for key,value in shell.items()]
    def floor_errors(p):
        s,h,eye,_,_=p
        errors=[]
        for w,t,height_obj,z,span,top,bottom,mask in objects:
            near=z-.42*t
            far=z+(.4 if eye>=height_obj else -.4)*t
            weight=1 if mask else .6
            errors.extend([weight*math.log(w/(s*near*span))/.26,
                           weight*(h+eye*space.aspect/(s*near)-bottom)/.07,
                           weight*(h+(eye-height_obj)*space.aspect/(s*far)-top)/.065])
        return errors
    def residuals(p,mode):
        return np.r_[shell_errors(p) if mode!="floor" else [],
                     floor_errors(p) if mode!="structure" else [],(p-prior)/radius]
    modes=["joint","structure","floor"] if shell and objects else ["structure" if shell else "floor"]
    def score(p):
        return float(np.sum(np.hypot(1,residuals(p,"joint"))-1))
    initial=score(prior)
    trials=[]
    for mode in modes:
        params,_,_=_solve(prior,lo,hi,lambda p:residuals(p,mode))
        trial=score(params)
        # A silhouette fit may not undo an independently pinned room edge.
        conflict=any(abs(after)>max(1.5,abs(before)+.5)
                     for before,after in zip(shell_errors(prior),shell_errors(params)))
        trials.append((mode,params,trial,conflict))
    record=dict(method="single-view",observations=len(objects),masks=masked,lines=shell,
                candidates=[dict(method=m,cost=c,conflict=x) for m,_,c,x in trials],
                accepted=False,initialCost=initial,finalCost=initial)
    viable=[row for row in trials if not row[3]]
    if not viable:return draft,record
    method,params,final,_=min(viable,key=lambda row:row[2])
    record.update(selected=method,finalCost=final,accepted=final<initial*.87 and initial-final>.18)
    if not record["accepted"]:return draft,record
    return _apply(draft,params,record)


def _apply(draft,params,record):
    fitted=deepcopy(draft)
    s,horizon,eye,left,dist=map(float,params)
    fitted.update(fov=math.degrees(2*math.atan(.5*s)),horizon=1000*horizon,eye=eye)
    fitted["room"].update(cameraX=left,distance=dist)
    record.update(fov=fitted["fov"],horizon=fitted["horizon"],eye=eye,cameraX=left,distance=dist)
    return fitted,record


def _stable_intersection(rows,ids,guess,aspect):
    slopes,offsets,mids=np.array([rows[j] for j in ids]).T
    ordinates=.5*slopes+offsets
    if np.ptp(ordinates)<.18 or np.ptp(slopes)<.075*aspect:return None
    # Weight by inverse distance to the intersection. A nearby line segment
    # determines the position of a vanishing point more precisely.
    weights=1/np.abs(guess-mids)
    matrix=np.column_stack((-slopes,np.ones(len(ids))))*weights[:,None]
    target=offsets*weights
    x,y=map(float,np.linalg.lstsq(matrix,target,rcond=None)[0])
    if not (-5<x<-.035 or 1.035<x<6) or not .07<y<.93:return None
    residual=(slopes*x+offsets-y)/(x-mids)/aspect
    rms=float(np.sqrt(np.mean(residual**2)))
    if rms>.005 or float(np.max(np.abs(residual)))>.01:return None
    # Omit each line in turn. No single line should decide the result.
    for j in range(len(ids)):
        keep=np.arange(len(ids))!=j
        u,v=np.linalg.lstsq(matrix[keep],target[keep],rcond=None)[0]
        if abs(x-u)>.06*abs(x-.5) or abs(y-v)>.02:return None
    return x,y,rms


def _vanishing_families(rows,aspect):
    """Consensus of long image lines, one vote per distinct direction.

    A row holds slope, intercept and midpoint x in normalized photo coordinates.
    Residuals are angular so a distant intersection does not get pixel-scale precision.
    """
    families={}
    seen=set()
    for i,(m,b,_) in enumerate(rows):
        for n,c,_ in rows[:i]:
            if abs(m-n)<.065*aspect:continue
            x=(c-b)/(m-n)
            y=m*x+b
            if not (-5<x<-.035 or 1.035<x<6) or not .07<y<.93:continue
            errors=[abs(a*x+d-y)/abs(x-mid) for a,d,mid in rows]
            selected=[]
            for idx in sorted(range(len(rows)),key=errors.__getitem__):
                if errors[idx]>.010*aspect:break
                if all(abs(rows[idx][0]-rows[j][0])>.018*aspect for j in selected):
                    selected.append(idx)
            ids=tuple(sorted(selected))
            if len(ids)<4 or ids in seen:continue
            seen.add(ids)
            point=_stable_intersection(rows,ids,x,aspect)
            if point:families[ids]=point
    return families


def _exterior(draft,features,evidence):
    """Two perpendicular horizontal axes, square pixels, level verticals and no roll."""
    inputs=features.get("inputs",{})
    if not isinstance(inputs,dict) or evidence.get("stereo") or draft.get("room") or any(
        inputs.get(k) for k in ("chains","roomSpans","measurements","secondary")):return draft,None
    parts=draft.get("parts",[])
    items=features.get("objects",[])
    if not isinstance(parts,list) or not isinstance(items,list):return draft,None
    if any(not isinstance(obj,dict) or any(obj.get(k) for k in
           ("cameraLocked","locked","measured","pinned","fixed"))
           for obj in [draft,features,inputs,*parts,*items]):return draft,None
    lines=evidence.get("lines")
    if not isinstance(lines,list) or len(lines)<11:return draft,None
    space=ps.Space(draft,features)
    verticals=[]
    tilted=0
    rows=[]
    for line in lines[:48]:
        if not _unit(line):continue
        x,y,u,v=line
        dx,dy=u-x,v-y
        if abs(dy)>.14:
            tilt=abs(dx)*space.aspect/abs(dy)
            if tilt<.025:verticals.append((x+u)/2)
            elif tilt<.16:tilted+=1
        # A horizon-parallel segment cannot distinguish the two directions.
        if abs(dx)<.1 or not .01<abs(dy)/(space.aspect*abs(dx))<.85:continue
        rows.append((dy/dx,y-x*dy/dx,(x+u)/2))
    # A single pole (or its two sides) cannot certify a level camera.
    distinct=[]
    for x in sorted(verticals):
        if not distinct or x-distinct[-1]>.04:distinct.append(x)
    if len(distinct)<3 or tilted>=len(verticals) or distinct[-1]-distinct[0]<.19 or len(rows)<8:
        return draft,None
    families=_vanishing_families(sorted(rows),space.aspect)
    pairs=[]
    for left,(x,y,e) in families.items():
        if x>=0:continue
        for right,(u,v,r) in families.items():
            if u<=1 or abs(y-v)>.022 or not set(left).isdisjoint(right):continue
            # Orthogonal camera rays have a zero dot product. The common
            # horizon is the vertical principal point of this shifted camera.
            focal=math.sqrt((.5-x)*(u-.5))
            fov=math.degrees(2*math.atan(.5/focal))
            horizon=500*(y+v)
            if not 20<fov<105:continue
            pairs.append((len(left)+len(right),e+r+abs(y-v),fov,horizon,left,right))
    if not pairs:return draft,None
    pairs.sort(key=lambda pair:(-pair[0],pair[1]))
    count,_,fov,horizon,left,right=pairs[0]
    for n,_,angle,h,_,_ in pairs[1:]:
        if n<count-1:break
        if abs(angle-fov)>3 or abs(h-horizon)>20:return draft,None
    if abs(fov-space.fov)>min(13,space.fov*.24) or abs(horizon-space.h)>115:return draft,None
    if abs(fov-space.fov)<.75 and abs(horizon-space.h)<8:return draft,None
    # Keep every projected ground vertex safely in front of the camera and
    # within the same depth limit enforced by Space.geometry.
    min_gap=max(12,space.eye*space.aspect*500/math.tan(math.radians(fov/2))/220)
    for part in parts:
        if part.get("depth")!="ground":continue
        try:
            contour=ps.points(part,space.by_id.get(part.get("ref")))
        except (ValueError,TypeError,IndexError,KeyError):
            return draft,None
        if min(y for _,y in contour)<=horizon+min_gap:return draft,None
    fitted=deepcopy(draft)
    fitted.update(fov=fov,horizon=horizon)
    report=dict(method="single-exterior",accepted=True,observations=count,
                vanishingPoints=[list(families[key][:2]) for key in (left,right)],
                support=[len(left),len(right)],verticals=len(distinct),fov=fov,horizon=horizon)
    return fitted,report


def calibrate(draft, features, evidence):
    if not isinstance(evidence,dict) or not evidence:return draft,None
    if "source" in evidence and evidence["source"]!=features.get("sha256"):
        raise ValueError("Mismatched camera evidence source")
    if features.get("type")=="exterior":return _exterior(draft,features,evidence)
    room=draft.get("room")
    if not isinstance(room,dict) or not room or features.get("type")!="interior":return draft,None
    chains={c["id"]:c["totalMm"]*.001 for c in features.get("inputs",{}).get("chains",[])}
    if not all(isinstance(room.get(k),str) and room[k] in chains for k in ("width","length")):
        if features.get("inputs",{}).get("roomSpans"):return draft,None
        return _single(draft,features,evidence)
    width,length=(chains[room[k]] for k in ("width","length"))
    space=ps.Space(draft,features)
    height=room.get("height",2.65)
    if type(height) not in (int,float) or not space.eye+.15<height<8:return draft,None
    obs=space.by_id
    vision={s["id"]:s for s in evidence["segments"] if s["accepted"] and s["confidence"]>=.5}
    references={}
    spans=[]
    furniture=[]
    for p in draft["parts"]:
        item=obs.get(p.get("ref"))
        kind=p.get("kind")
        dims=references.get(p.get("like"),p.get("size"))
        if not isinstance(dims,list) or len(dims)!=3 or not all(type(k) in (float,int) and .02<=k<=10 for k in dims):
            continue
        references[p["id"]]=dims
        if not item or p.get("on") or p.get("occluded"):continue
        box=list(item["box"])
        if item["id"] in vision:
            better=vision[item["id"]]["box"]
            if ps.iou(box,better)>.56:box=[.5*(i+j) for i,j in zip(box,better)]
        a,b,c,d=box
        if min(a,b,1-c,1-d)<.007 or c-a<.025 or d-b<.03:continue
        w,t,h=dims
        if p.get("facing") in ("left","right"):w,t=t,w
        if kind in {"chair","dining_table","cabinet","lounge"} and p.get("mount") in (None,"floor"):
            depth=p.get("depth")
            if type(depth) not in (float,int) or depth-t*.5<.4 or depth>length:continue
            furniture.append((w,t,h,depth,c-a,b,d))
        if p.get("mount")=="back" and kind in ("art","sconce","wreath"):
            spans.append((w,c-a))
    if len(furniture)<2 or len(furniture)+len(spans)<4:return draft,None
    lines=[(x,y,u,v) for x,y,u,v in evidence["lines"] if abs(v-y)<.02 and abs(u-x)>.12]
    ceiling=obs.get(room.get("ceilingRef"))
    if not ceiling or not lines:return draft,None
    top=ceiling["box"][3]
    edges=[.5*(y+v) for x,y,u,v in lines if abs((y+v)*.5-top)<.04]
    if not edges:return draft,None
    top=float(np.median(edges))
    sides=[]
    for side in ["left","right"]:
        wall=obs.get(room.get(side+"Ref"))
        if not wall:continue
        a,_,c,_=wall["box"]
        if side=="left" and a<=.015 and .02<c<.46:sides.append((0,c))
        if side=="right" and c>=.985 and .54<a<.98:sides.append((1,a))
    px=room.get("cameraX",width/2)
    distance=room.get("distance",length*.8)
    if not all(type(v) in (int,float) for v in (px,distance)) or not 0<px<width or not .5<distance<length:
        return draft,None
    prior=np.array([1000*space.unit,space.h/1000,space.eye,px,distance])
    radius=np.array([.42*prior[0],.11,.29,.15*width,.15*length])
    lo=np.maximum(prior-radius,[.41,.2,.65,.15,.55])
    hi=np.minimum(prior+radius,[2.45,.8,height-.17,width-.15,length-.1])
    if np.any(lo>=hi):return draft,None
    def residuals(params):
        s,horizon,eye,left,dist=params
        scale=space.aspect/s
        errors=[(horizon-(height-eye)*scale/dist-top)/.035]
        for side,mark in sides:errors.append((.5+(side*width-left)/(s*dist)-mark)/.045)
        for w,span in spans:errors.append(math.log(w/(s*dist*span))/.26)
        for w,t,h,z,span,y1,y2 in furniture:
            near=z-.42*t
            errors.append(math.log(w/(s*near*span))/.18)
            errors.append((horizon+eye*scale/near-y2)/.068)
            errors.append((horizon+(eye-h)*scale/(z+.1*t)-y1)/.055)
        return np.r_[errors,(params-prior)/radius]
    params,initial,final=_solve(prior,lo,hi,residuals)
    record=dict(observations=len(furniture)+len(spans),sides=len(sides),ceiling=top,
                initialCost=initial,finalCost=final,accepted=final<initial*.87)
    if not record["accepted"]:return draft,record
    return _apply(draft,params,record)
