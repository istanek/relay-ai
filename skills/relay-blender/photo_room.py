"""Parametric, camera-aware indoor assemblies. Distances are in metres."""
import bpy
import math
from mathutils import Vector
import photo_space as ps
import photo_furniture as furniture
import photo_decor as decor
import photo_shapes as surfaces

KINDS=furniture.KINDS | decor.KINDS

def clip(x,a,b):
    if b<a: raise ValueError("Object does not fit the support")
    return min(b,max(a,x))

def dimension(value,default):
    return ps.num(value if value is not None else default,.005,35)

def clear_row(placed, loc, size, face, support, limits):
    """Keep row order and chair dimensions when image estimates overlap slightly."""
    i=int(face in ("left","right"))
    j=1-i
    low,high=limits[i]
    proposed=loc[i]
    for seat in placed.values():
        if seat["kind"]!="chair" or seat["facing"]!=face or seat["on"]!=support:
            continue
        at,span=seat["center"],seat["size"]
        if abs(loc[j]-at[j])>.35*min(size[j],span[j]):
            continue
        distance=(size[i]+span[i])/2+.008
        if proposed>=at[i]:low=max(low,at[i]+distance)
        else:high=min(high,at[i]-distance)
    if low<=high:
        shifted=clip(proposed,low,high)
        # Leave impossible arrangements for the scene audit and model review.
        if abs(shifted-proposed)<=min(.12,.25*size[i]):
            loc[i]=shifted

def fit_ground(space,part,box,objects,loc,size,face,limits,placed):
    """Reconcile a floor object's depth without resizing or changing its orientation."""
    observed=space.by_id.get(part.get("ref"),{})
    if any(row.get(key) for row in (part,observed) for key in ("clipped","occluded","truncated","locked","measured")):
        return None
    confidence=observed.get("confidence",1)
    if type(confidence) not in (int,float) or not .6<=confidence<=1:
        return None
    a,b,c,d=box
    if min(a,b,1000-c,1000-d)<5 or min(c-a,d-b)<20 or d<=space.h+20:
        return None
    if "box" in observed:
        rect=observed["box"]
        if not isinstance(rect,list) or len(rect)!=4 or not all(type(v) in (int,float) for v in rect):
            return None
        l,t,r,v=rect
        if min(l,t,1-r,1-v)<.005:
            return None
    # Project actual vertices, including inset feet and a receding chair back.
    # All generated mesh roots translate together, with lights following parents.
    roots=objects if isinstance(objects,list) else [objects]
    if not roots or any(obj.parent or obj.type!="MESH" for obj in roots):
        return None
    x0,y0,z0=loc
    vertices=[]
    for obj in roots:
        matrix=obj.matrix_basis
        vertices.extend((x-x0,y-y0,z) for x,y,z in (matrix @ v.co for v in obj.data.vertices))
    if not vertices:
        return None
    front=min(y for _,y,_ in vertices)
    if y0+front<=.03:
        return None
    unit,horizon=space.unit,space.h
    scale=space.aspect/unit
    # Every screen edge defines a half-space in the unknown centre (x,y).
    # At contact its tightest vertex identifies a depth for each vertical
    # extremum. The two horizontal bounds also yield a depth from image width.
    bottom=max(-scale*z/(d-horizon)-y for _,y,z in vertices)
    left=max((a-500)*unit*y-x for x,y,_ in vertices)
    right=min((c-500)*unit*y-x for x,y,_ in vertices)
    width=(left-right)/((c-a)*unit)
    if bottom<=0 or not .70*bottom<=width<=1.30*bottom:
        return None
    estimates=[(bottom,1.),(width,.65),(y0,.20)]
    if abs(b-horizon)>20:
        extreme=min if b>horizon else max
        top=extreme(-scale*z/(b-horizon)-y for _,y,z in vertices)
        if top<=0 or (abs(b-horizon)>.25*(d-b) and abs(top-bottom)>.28*bottom):
            return None
        # A top near the horizon is a weak and noisy depth constraint.
        estimates.append((top,min(1,abs(b-horizon)/(d-b))**2))
    y=sum(value*weight for value,weight in estimates)/sum(weight for _,weight in estimates)
    travel=min(.85,.25*y0)
    y=clip(y,max(limits[1][0],y0-travel),min(limits[1][1],y0+travel))
    x=clip((left+right+(a+c-1000)*unit*y)/2,*limits[0])
    trial=[x,y,z0]
    if part["kind"]=="chair":
        clear_row(placed,trial,size,face,None,limits)
    if abs(trial[1]-y0)>travel+1e-8 or math.dist(loc,trial)>1.2*travel or trial[1]+front<=.03:
        return None
    # Never introduce an overlap with a previously placed piece of furniture.
    for old in placed.values():
        if old["kind"] not in furniture.KINDS:
            continue
        def overlap(at):
            return math.prod(max(0,min(w,t,(w+t)/2-abs(u-v)))
                             for u,v,w,t in zip(at,old["center"],size,old["size"]))
        # A seat can legitimately be partly under an apron. Increasing that
        # overlap can drive its back through the tabletop even when the box fits.
        if overlap(trial)>overlap(loc)+1e-6:
            return None

    def projected(at):
        return ps.bounds([(500+(at[0]+x)/(unit*(at[1]+y)),horizon-scale*z/(at[1]+y))
                          for x,y,z in vertices])
    before=ps.iou(box,projected(loc))
    result=projected(trial)
    after=ps.iou(box,result)
    if after<before+.015 or after<.60 or min(result)<0 or max(result)>1000:
        return None
    shift=Vector(trial)-Vector(loc)
    for obj in roots:
        obj.location+=shift
    loc[:]=trial
    return dict(depthBeforeM=y0,depthAfterM=trial[1],beforeIoU=before,afterIoU=after)

def area(name,location,target,size,energy,tint):
    lamp=bpy.data.lights.new(name,"AREA")
    lamp.energy=energy
    lamp.color=tint
    lamp.shape="DISK"
    lamp.size=size
    obj=bpy.data.objects.new(name,lamp)
    bpy.context.scene.collection.objects.link(obj)
    obj.location=location
    obj.rotation_euler=(Vector(target)-Vector(location)).to_track_quat("-Z","Y").to_euler()

class Room:
    def __init__(self,draft,features,space):
        self.space=space
        r=dict(draft["room"])
        chains={c["id"]:c for c in features.get("inputs",{}).get("chains",[])}
        binding={}
        # A pair of independently supplied room dimensions may have both a full
        # dimension line and a segmented line. Only infer the other axis when
        # the caller identifies the two totals as this room's inside spans.
        spans=features.get("inputs",{}).get("roomSpans",[])
        if spans:
            # Keep chain IDs independent even when a square room has equal spans.
            ids={key:chains[key]["totalMm"] for key in spans}
            if len(spans)!=2 or len(ids)!=2 or (isinstance(r.get("width"),str) and r["width"]==r.get("length")):
                raise ValueError("Both room axes must use distinct chain IDs")
            choices={}
            for axis in ("width","length"):
                value=r.get(axis)
                mm=chains[value]["totalMm"] if isinstance(value,str) and value in chains else (
                    round(value*1000) if type(value) in (float,int) else None)
                choices[axis]=[value] if value in spans else [key for key,total in ids.items() if total==mm]
            pairs=[(w,l) for w,l in (spans,spans[::-1])
                   if w in (choices["width"] or spans) and l in (choices["length"] or spans)]
            if not any(choices.values()) or not pairs:
                raise ValueError("Both room axes must use the supplied inside spans")
            for key,chain_id in zip(("width","length"),pairs[0]):
                if r.get(key)!=chain_id:binding[key]={"proposed":r.get(key),"applied":chain_id}
                r[key]=chain_id
        self.used={}
        def extent(key,default):
            v=r.get(key)
            if isinstance(v,str) and v in chains:
                self.used[key]=v
                return dimension(chains[v]["totalMm"]*.001,default)
            return dimension(v,default)
        w=extent("width",5)
        length=extent("length",5)
        height=extent("height",2.65)
        if min(w,length)<1 or height<=space.eye+.15:raise ValueError("Invalid room size or eye height")
        self.y=clip(ps.num(r.get("distance",length*.8),.25,40),.4,length-.1)
        self.left=-clip(ps.num(r.get("cameraX",w/2),-35,35),.15,w-.15)
        self.right=self.left+w
        self.floor=-space.eye
        self.top=height+self.floor
        self.near=self.y-length
        self.placed={}
        self.roots={}
        self._fit_parts={} if draft.get("_objectFit") is True else None
        self._fit_segments=draft.get("_fitSegments") if self._fit_parts is not None else None
        self.fixed_items={p["id"] for p in draft.get("parts",[]) if isinstance(p,dict)
                          and isinstance(p.get("id"),str) and (p.get("locked") or p.get("measured"))}
        self.payloads={}
        for item in draft.get("parts",[]):
            if isinstance(item,dict) and isinstance(item.get("on"),str):
                self.payloads.setdefault(item["on"],[]).append(item)
        self.repeated={p["like"] for p in draft.get("parts",[]) if isinstance(p,dict) and isinstance(p.get("like"),str)}
        self.platforms={}
        self.styles={}
        self.receipt=dict(width=w,length=length,height=height,fromChains=self.used,spanBinding=binding,
                          cameraX=-self.left,distance=self.y,placements=self.placed)
        self.refs={}
        x,y,z=self.left,self.y,self.top
        u,v,b=self.right,self.near,self.floor
        self.colors={"floor":r.get("floor","#976d4f"),"ceiling":r.get("ceiling","#eeeae2")}
        for key in ("left","right","back","front"):self.colors[key]=r.get(key+"Color",r.get("wall","#dfd8cc"))
        self.planes={
          "floor":[(x,y,b),(u,y,b),(u,v,b),(x,v,b)],
          "ceiling":[(x,y,z),(u,y,z),(u,v,z),(x,v,z)],
          "back":[(x,y,z),(u,y,z),(u,y,b),(x,y,b)],
          "left":[(x,v,z),(x,y,z),(x,y,b),(x,v,b)],
          "right":[(u,y,z),(u,v,z),(u,v,b),(u,y,b)],
          "front":[(u,v,z),(x,v,z),(x,v,b),(u,v,b)]}
        for key,points in self.planes.items():
            kind=r.get("floorKind","wood") if key=="floor" else "solid"
            if kind not in {"solid","wood","stone","tile"}:kind="solid"
            courses=min(56,round(length/.18))
            opts={"count":courses,"cols":min(256//courses,max(1,round(w/1.5)))} if kind=="wood" else {}
            if kind=="stone" or kind=="tile":opts={"count":min(14,round(length/.6)),"cols":max(1,min(14,round(w/.6)))}
            name="Room."+key
            surfaces.build(kind,name,points,ps.color(self.colors[key]),.12,opts)
            ref=r.get(key+"Ref")
            if ref in space.by_id:self.refs.setdefault(ref,[]).append(name+".")
        ambient=ps.num(draft.get("ambient",1),.03,4)
        area("Soft reflected light",(0,0,z-.10),((x+u)/2,y*.8,b+.7),
             min(3,w*.72),ambient*min(1100,125+12*w*length),(1,.92,.82))

    def observe(self,p):
        item=self.space.by_id.get(p.get("ref"))
        return ps.points(p,item),ps.color(p.get("color",(item or {}).get("color","#977352")))

    def fit_objects(self):
        """Run once, after all attachments exist and before the final spacing pass."""
        if self._fit_parts is not None and "objectFit" not in self.receipt:
            from photo_object_fit import optimize
            self.receipt["objectFit"]=optimize(self,self._fit_parts,self._fit_segments)
        return self.receipt.get("objectFit")

    def register_support(self,key,objects):
        """A child shelf has the same physical top whether attached to a wall or another part."""
        bpy.context.view_layer.update()
        vertices=[o.matrix_world @ v.co for o in objects for v in o.data.vertices]
        lo=[min(p[i] for p in vertices) for i in range(3)]
        hi=[max(p[i] for p in vertices) for i in range(3)]
        self.platforms[key]={"center":[(a+b)/2 for a,b in zip(lo,hi)],
                             "size":[b-a for a,b in zip(lo,hi)]}

    def shelf_depth(self,part,wall,thickness):
        """A narrow wall profile shows shelf height, not its horizontal bearing depth."""
        if wall not in ("back","left","right") or part["kind"] not in ("solid","metal","wood","stone"):
            return thickness
        depth=thickness
        for child in self.payloads.get(part["id"],[]):
            dims=child.get("size")
            if not isinstance(child.get("kind"),str) or child["kind"] not in KINDS or not isinstance(dims,list) or len(dims)!=3:
                continue
            swap=child.get("facing") in ("left","right")
            span=dims[int((wall=="back")!=swap)]
            if type(span) in (float,int) and .005<=span<=.55:
                depth=max(depth,span+.016)
        if depth>thickness:
            self.receipt.setdefault("shelves",{})[part["id"]]={"proposed":thickness,"bearing":depth}
        return depth

    def surface(self,p,name):
        pts,color=self.observe(p)
        wall=p["mount"]
        t=dimension(p.get("thick"),.1 if p["kind"] in {"window","door"} else .035)
        t=self.shelf_depth(p,wall,t)
        offset=t+ps.num(p.get("offset",.012),0,1.2)
        def depth(u,v):
            if wall=="back":return self.y-offset
            if wall=="ceiling":return (self.top-offset)*self.space.aspect/((self.space.h-v)*self.space.unit)
            if wall=="floor":return (self.floor+offset)*self.space.aspect/((self.space.h-v)*self.space.unit)
            edge={"left":self.left+offset,"right":self.right-offset}[wall]
            return edge/((u-500)*self.space.unit)
        corners=[self.space.at(u,v,ps.num(depth(u,v),.05,45)) for u,v in pts]
        opts={k:p[k] for k in ("direction","rows","cols","count") if k in p}
        objects=surfaces.build(p["kind"],name,corners,color,t,opts)
        self.space.planes[p["id"]]=depth
        if wall in ("floor","back","left","right"):
            self.register_support(p["id"],objects)
        if p["kind"]=="window" and p.get("daylight",True) is True:
            center=sum((Vector(c) for c in corners),Vector())/len(corners)
            for obj in objects:
                if not obj.name.endswith(".Glass") or "Recess" in obj.name:continue
                mat=bpy.data.materials.new(name+".Daylight")
                mat.use_nodes=True
                bs=mat.node_tree.nodes.get("Principled BSDF")
                bs.inputs["Base Color"].default_value=(.43,.57,.65,1)
                bs.inputs["Roughness"].default_value=.15
                bs.inputs["Emission Color"].default_value=(.72,.86,1,1)
                bs.inputs["Emission Strength"].default_value=2.2
                obj.data.materials[0]=mat
            inward={"left":(1,0,0),"right":(-1,0,0),"back":(0,-1,0)}.get(wall,(0,0,-1))
            radius=min(2.5,max(.3,math.dist(corners[0],corners[1])))
            area(name+".Skylight",center+Vector(inward)*.025,center+Vector(inward),radius,
                 ps.num(p.get("watts",100*radius),0,600),(.76,.88,1))

    def asset(self,p,name):
        k=p["kind"]
        pts,color=self.observe(p)
        if any(row.get("locked") or row.get("measured") for row in (p,self.space.by_id.get(p.get("ref"),{}))):
            self.fixed_items.add(p["id"])
        a,b,c,d=ps.bounds(pts)
        s=self.space
        hx=(a+c)*.5
        hy=(b+d)*.5
        mount=p.get("mount","back" if k in {"art","drape","sconce","wreath"} else None)
        side=mount in {"left","right"}
        face=p.get("facing",{"left":"right","right":"left"}.get(mount,"toward"))
        support=self.placed.get(p.get("on")) or self.platforms.get(p.get("on"))
        if p.get("on") and not support:raise ValueError("Missing or later support")
        ground=self.floor
        if support:
            center,span=support["center"],support["size"]
            ground=center[2]+span[2]/2
        y=p.get("depth")
        if type(y) not in (int,float):
            y=(center[1] if support else self.y if mount else
               s.eye*s.aspect/(s.unit*(d-s.h)) if d>s.h+25 else .65*self.y)
        y=clip(ps.num(y,.01,160),.2,self.y)
        if side and abs(hx-500)>1:
            edge=self.left if mount=="left" else self.right
            y=clip(edge/((hx-500)*s.unit),.2,self.y)
        spec=p.get("size")
        if spec is not None:
            if not isinstance(spec,list) or len(spec)!=3:raise ValueError("size must be [width,depth,height]")
            w,t,h=[dimension(v,.1) for v in spec]
        else:
            width=max(.045,(c-a)*s.unit*y)
            height=max(.04,(d-b)*s.unit*y/s.aspect)
            t={"art":.043,"sconce":.16,"drape":.135,"chair":.49,"lounge":.86,"cabinet":.49,
               "banquette":.52,"dining_table":.9,"pendant":.11,"floor_lamp":.34}.get(k,width*.7)
            w=width
            h={"chair":.9,"dining_table":.76,"banquette":.88,"rug":.015}.get(k,height)
            if side:
                w=max(.1,width/max(.16,abs(hx-500)*s.unit))
                if face not in ("left","right"):w,t=t,w
        style=p.get("like")
        opts={k:p[k] for k in ("count","accent","tied","watts","backStyle","lampStyle") if k in p}
        if k=="pendant":opts["linear"]=p.get("linear",w>3*t and opts.get("count",1)==1) is True
        if style:
            old=self.styles.get(style)
            if not old or old[0]!=k:raise ValueError("Expected earlier prototype of same kind")
            _,w,t,h,color,base=old
            opts={**base,**opts}
        self.styles[p["id"]]=(k,w,t,h,color,opts)
        opts={**opts,"facing":face}
        if face in ("left","right"):w,t=t,w
        if mount=="back":y=self.y-t/2-ps.num(p.get("offset",.16 if k=="drape" else .01),0,2)
        ylim=(max(.08,self.near+t/2),self.y-t/2-.003)
        y=clip(y,*ylim)
        x=(hx-500)*s.unit*y
        if side:
            gap=ps.num(p.get("offset",.16 if k=="drape" else .006),0,2)
            x=self.left+w/2+gap if mount=="left" else self.right-w/2-gap
        xlim=(self.left+w/2+.002,self.right-w/2-.002)
        x=clip(x,*xlim)
        if support:
            if ground+h>self.top:raise ValueError("Object too tall for its support")
            dx,dy=max(0,span[0]-w)/2,max(0,span[1]-t)/2
            xlim=(max(self.left+w/2,center[0]-dx),min(self.right-w/2,center[0]+dx))
            ylim=(max(self.near+t/2,center[1]-dy),min(self.y-t/2,center[1]+dy))
            x=clip(x,*xlim)
            y=clip(y,*ylim)
        if k=="pendant":z=self.top-h/2
        elif k in {"art","sconce","drape","wreath"}:z=(s.h-hy)*y*s.unit/s.aspect
        else:z=ground+h/2
        z=clip(z,self.floor+h/2,self.top-h/2)
        if k=="banquette" and p["id"] not in self.fixed_items:
            # A corner return terminates at the earlier bench, leaving the full wall run intact.
            axis=int(t>w)
            lengths=[w,t]
            loc=[x,y]
            for prev in self.placed.values():
                if prev["kind"]!=k or prev["on"]!=p.get("on"):continue
                a,b=prev["center"],prev["size"]
                if int(b[1]>b[0])==axis:continue
                other=1-axis
                if abs(a[other]-loc[other])>=(b[other]+lengths[other])/2:continue
                overlap=(b[axis]+lengths[axis])/2-abs(loc[axis]-a[axis])
                if 0<overlap<lengths[axis]*.5:
                    loc[axis]+=math.copysign((overlap+.008)/2,loc[axis]-a[axis])
                    lengths[axis]-=overlap+.008
            x,y=loc
            w,t=lengths
        loc=[x,y,z]
        size=[w,t,h]
        if k=="chair" and p["id"] not in self.fixed_items:
            clear_row(self.placed,loc,size,face,p.get("on"),(xlim,ylim))
        module=furniture if k in furniture.KINDS else decor
        objects=module.build(k,name,Vector(loc),size,color,opts)
        self.roots[p["id"]]=objects if isinstance(objects,list) else [objects]
        fit=None
        if (mount in (None,"floor") and not support and not p.get("parent")
                and not style and p["id"] not in self.repeated
                and k in {"chair","lounge","dining_table","cabinet","floor_lamp","rug","vase"}):
            fit=fit_ground(s,p,(a,b,c,d),objects,loc,size,face,(xlim,ylim),self.placed)
        self.placed[p["id"]]={"kind":k,"center":loc,"size":size,"facing":face,"on":p.get("on")}
        if self._fit_parts is not None:
            self._fit_parts[p["id"]]=p
        if fit:
            self.placed[p["id"]]["groundFit"]=fit
