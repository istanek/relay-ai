"""Perspective construction from untrusted photo observations, in metres at assumed scale."""
import math
import re

SURFACES = {"solid","wood","metal","stone","window","panel","tile","door","glow"}
VOLUMES = {"spruce","tree","bush","car","table","bench","rock","lawn"}
DIRECTIONS = {"horizontal","vertical","diagonal","reverse"}
TOKEN = re.compile(r"[a-zA-Z0-9_-]{1,48}")

def num(x,lo,hi):
    if type(x) not in (float,int) or not math.isfinite(x) or not lo<=x<=hi:
        raise ValueError(f"number outside {lo}..{hi}")
    return x

def color(x):
    if not isinstance(x,str) or not re.fullmatch(r"#[a-fA-F0-9]{6}",x):
        raise ValueError("expected #rrggbb")
    return x

def rect(box):
    a,b,c,d=box
    return [[a,b],[c,b],[c,d],[a,d]]

def bounds(p):
    u,v=zip(*p)
    return min(u),min(v),max(u),max(v)

def points(part,obs):
    p=part.get("p")
    if not p and obs:
        p=rect([1000*num(t,0,1) for t in obs["box"]])
    if not isinstance(p,list): raise ValueError("no contour or matching observation")
    if len(p)==4 and all(type(t) in (float,int) for t in p): p=rect(p)
    if 6<=len(p)<=128 and not len(p)%2 and all(type(t) in (float,int) for t in p):
        p=list(zip(p[::2],p[1::2]))
    if len(p)==2: p=rect([*p[0],*p[1]])
    # Prefer the prompt's compact contours. Preserve extra samples on curves
    # up to the solid builder's hard limit instead of losing the entire part.
    if not 3<=len(p)<=64: raise ValueError("expected 3..64 corners")
    p=[(num(u,-400,1400),num(v,-400,1400)) for u,v in p]
    if p[0]==p[-1]: p.pop()
    a,b,c,d=bounds(p)
    if c-a<.1 or d-b<.1 or len(set(p))<3: raise ValueError("empty contour")
    return p

class Space:
    def __init__(self,draft,features):
        self.by_id={x["id"]:x for x in features["objects"]}
        self.aspect=num(features["width"],1,50000)/num(features["height"],1,50000)
        num(self.aspect,.25,4)
        self.eye=num(draft.get("eye",1.65),.15,30)
        self.h=num(draft.get("horizon",500),-500,1500)
        self.fov=num(draft.get("fov",55),20,105)
        self.unit=2*math.tan(math.radians(self.fov/2))/1000
        self.planes={}

    def at(self,x,y,z):
        return ((x-500)*self.unit*z,z,(self.h-y)*self.unit*z/self.aspect)

    def geometry(self,part):
        name=part["id"]
        if not isinstance(name,str) or not TOKEN.fullmatch(name) or name in self.planes:
            raise ValueError("part needs unique short ASCII id")
        kind=part["kind"]
        if kind not in SURFACES|VOLUMES: raise ValueError("unsupported part kind")
        observed=self.by_id.get(part.get("ref"))
        p=points(part,observed)
        a,b,c,d=bounds(p)
        parent=part.get("parent")
        depth=part.get("depth")
        if parent:
            if parent not in self.planes: raise ValueError("unresolved parent")
            fn=self.planes[parent]
            offset=num(part.get("offset",.055 if kind in ("window","door","panel") else .03),0,1)
            scale=1-offset/fn((a+c)/2,(b+d)/2)
            plane=lambda x,y:fn(x,y)*scale
        elif depth=="ground":
            plane=lambda x,y:self.eye*self.aspect/(self.unit*max(y-self.h,1))
        elif isinstance(depth,list):
            l,r,dz=depth if len(depth)==3 else [*depth,0]
            num(l,.25,160);num(r,.25,160);num(l+dz,.25,160);num(r+dz,.25,160)
            # Reciprocal depth is affine across a projected plane.
            slope=1/((l+r)*.5+dz)-1/((l+r)*.5)
            def plane(x,y):
                return 1/(1/l+(1/r-1/l)*(x-a)/(c-a)+slope*(y-b)/(d-b))
        else:
            z=num(depth,.25,160)
            plane=lambda x,y:z
        corners=[self.at(x,y,num(plane(x,y),.1,220)) for x,y in p]
        shade=color(part.get("color",(observed or {}).get("color","#827062")))
        size=num(part.get("thick",.085),.002,8)
        opts={k:int(num(part[k],1,64)) for k in ("rows","cols","count") if k in part}
        if "direction" in part:
            if part["direction"] not in DIRECTIONS: raise ValueError("unsupported direction")
            opts["direction"]=part["direction"]
        if kind in VOLUMES:
            mid=plane((a+c)/2,(b+d)/2)
            center=self.at((a+c)/2,(b+d)/2,mid)
            w=(c-a)*mid*self.unit
            h=(d-b)*mid*self.unit/self.aspect
            thick=part.get("thick",w*(.44 if kind in ("bench","car","table") else .67))
            dims=(w,min(thick,mid*.60),h)
            if min(dims)<.005: raise ValueError("volume is too small")
            return kind,center,dims,shade,opts
        self.planes[name]=plane
        return kind,corners,size,shade,opts

def iou(a,b):
    if not a or not b: return 0
    area=lambda box:(box[2]-box[0])*(box[3]-box[1])
    overlap=math.prod(max(0,min(a[i+2],b[i+2])-max(a[i],b[i])) for i in [0,1])
    return overlap/max(.0000001,area(a)+area(b)-overlap)

def joint_warnings(draft,features,built):
    """Flag near-coincident projected edges with incompatible 3D depths.

    An intentional overlap is possible. Only report candidates, never weld geometry.
    Compare both endpoints even when adjacent faces have opposite winding.
    """
    space=Space(draft,features)
    buckets={}
    conflicts=[]
    for part in draft["parts"]:
        if not isinstance(part,dict) or not isinstance(part.get("id"),str) or part["id"] not in built:
            continue
        try:
            kind,xyz,t,_,_=space.geometry(part)
            if kind not in {"wood","solid","tile","metal","stone"} or part.get("parent"):
                continue
            contour=points(part,space.by_id.get(part.get("ref")))
        except (ValueError,TypeError,KeyError,IndexError,ArithmeticError):
            continue
        for i,b in enumerate(contour):
            a=contour[i-1]
            if math.dist(a,b)<35: continue
            d0,d1=xyz[i-1][1],xyz[i][1]
            u,v=(a[0]+b[0])//16,(a[1]+b[1])//16
            for x in (u-1,u,u+1):
                for y in (v-1,v,v+1):
                    for other,p,q,z0,z1,thickness in buckets.get((x,y),()):
                        if other==part["id"]: continue
                        if max(math.dist(a,p),math.dist(b,q))<=7:
                            delta=max(abs(z0-d0),abs(z1-d1))
                        elif max(math.dist(a,q),math.dist(b,p))<=7:
                            delta=max(abs(z1-d0),abs(z0-d1))
                        else: continue
                        if delta>max(.18,thickness+t,.025*min(d0,d1,z0,z1)):
                            conflicts.append(dict(parts=[other,part["id"]],edge=[a,b],
                                depthDifferenceM=round(delta,3)))
            buckets.setdefault((u,v),[]).append((part["id"],a,b,d0,d1,t))
    return sorted(conflicts,key=lambda row:-row["depthDifferenceM"])[:24]
