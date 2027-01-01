"""Translate object observations into bounded architectural details, independent of site IDs."""
import math
import re
from copy import deepcopy

import photo_space as ps


def _text(row):
    fields = [row.get(k) for k in ("kind","material","label")]
    if isinstance(row.get("details"),list):
        fields += row["details"][:16]
    return " ".join(x[:256].lower() for x in fields if isinstance(x,str))


def _fixed(part):
    return any(part.get(key) for key in ("pinned","locked","measured","fixed"))


def _cross(a,b,c):
    return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])


def _crossings(points):
    for i,a in enumerate(points):
        b=points[i-1]
        for j in range(i+2,len(points)):
            c,d=points[j],points[j-1]
            if _cross(a,b,c)*_cross(a,b,d)<0 and _cross(c,d,a)*_cross(c,d,b)<0:
                yield i,j


def _untangle(points):
    # Only repair a single local reversal. Keep every observed vertex, refuse a
    # bow tie or a large change to the projected area of the face.
    if len(points)<5 or len(points)>32:return None
    crossings=list(_crossings(points))
    if len(crossings)!=1:return None
    i,j=crossings[0]
    if min(j-i,len(points)-(j-i))!=2:return None
    corrected=points[:i]+points[i:j][::-1]+points[j:]
    if any(_crossings(corrected)):return None
    def area(poly):
        return abs(sum(_cross((0.,0.),p,poly[k-1]) for k,p in enumerate(poly)))
    if not area(corrected) or abs(area(corrected)-area(points))>.16*area(corrected):return None
    return corrected


def _bank(part,parent,wall,obs,coords):
    # A bank spans multiple floors on a building. Never split the panes of a
    # single observed sash, dormer, greenhouse, shopfront or curtain wall.
    if not parent or parent.get("kind") not in ("stone","solid","wood") or len(coords)!=4:return False
    rows,cols=part.get("rows",1),part.get("cols",1)
    if not all(type(v) is int and 1<=v<=12 for v in (rows,cols)) or rows*cols>64:return False
    if part.get("layout")=="sash" or _fixed(part):return False
    if part.get("layout")=="bank":return rows*cols>=2
    if obs.get("kind")=="window" or wall.get("kind") not in ("facade","wall","building"):return False
    if re.search(r"curtain wall|glass (?:tower|facade)|greenhouse|storefront|shopfront|glazed facade",_text(wall)):return False
    if rows<3 or cols<2:return False
    a,b,c,d=ps.bounds(coords)
    x,y,u,v=ps.bounds(ps.points(parent,wall))
    return c-a>=(u-x)*.50 and d-b>=(v-y)*.25 and ps.iou([a,b,c,d],[x,y,u,v])>.16


def _opening(part,obs,points,info,spec):
    if _fixed(part) or _fixed(obs) or spec["grid"]:return
    if not (spec["arched"] or len(points)>4):return
    if re.search(r"circular window|oculus|triangular|trapezoid|stained.glass|partial|cropped|occluded|octagonal",info):return
    box=obs.get("box")
    if not isinstance(box,list) or len(box)!=4 or obs.get("kind")!="window":return
    if not all(type(t) in (float,int) and 0<=t<=1 for t in box):return
    ref=[1000*t for t in box]
    bounds=ps.bounds(points)
    if ps.iou(bounds,ref)<.54 or min(bounds[2]-bounds[0],bounds[3]-bounds[1])<10:return
    # An arch is built in a local opening frame. Smooth the envelope without
    # following accidental zigzags traced along branches or glazing reflections.
    if spec["arched"] or re.search(r"rectangular|straight.head",info):
        part["p"]=ps.rect([.65*a+.35*b for a,b in zip(bounds,ref)])
        spec["regularized"]=True


def _window(part,obs,parent,wall,points):
    info=_text(obs)
    grid=_bank(part,parent,wall,obs,points)
    transom="transom" in info or "fanlight" in info
    arch=part.get("head")=="arch" or bool(re.search(r"\b(?:arch|arched|semicircular|round.headed)\b",info))
    spec=dict(grid=grid,arched=arch and not grid,transom=transom,curtains="curtain" in info and "curtain wall" not in info)
    _opening(part,obs,points,info,spec)
    # A dark glass sample is not a good color for a separate, lighter
    # architectural surround. Use the actual trim only when explicitly paired.
    if parent and obs.get("material")=="glass" and parent.get("kind")=="solid" and not wall and not _fixed(part):
        trim=parent.get("color")
        a,b,c,d=ps.bounds(ps.points(parent,wall))
        if trim and ps.iou([a,b,c,d],ps.bounds(points))>.48 and not re.search(r"(?:dark|black) frame",info):
            spec["trim"]=ps.color(trim)
    return spec


def _finish(part,obs):
    k=part.get("kind")
    info=_text(obs)
    if k=="tile":
        if part.get("finish")=="thatch" or (obs.get("kind") in ("roof","dormer","canopy") and
                re.search(r"\b(?:thatch(?:ed|ing)?|reed roof|straw roof)\b",info)):
            return "thatch"
    if k=="stone":
        if part.get("depth")=="ground" and (part.get("finish")=="cobble" or
              re.search(r"cobble|gravel|pebble|shingle bed",info)):
            return "cobble"
        if part.get("finish") in ("stone","brick"):return part["finish"]
        if obs.get("kind") in ("building","facade","wall","gable","column","chimney","foundation","pier","tower"):
            if obs.get("material")=="brick" or re.search(r"\bbrick(?:work)?\b",str(obs.get("label","")).lower()):return "brick"
            if obs.get("material")=="stone":return "stone"
    if k=="solid" and part.get("depth")=="ground":
        if obs.get("material")=="water" or obs.get("kind")=="water" or part.get("finish")=="water":return "water"
        if obs.get("kind") in ("lawn","terrain") and re.search(r"\b(?:lawn|grass|meadow)\b",info):return "grass"
    if k=="solid" and obs.get("kind") in ("decor","cornice","trim") and re.search(r"cornice|moulding|molding|frieze",info):
        return "cornice"
    if k=="door" and (part.get("layout")=="double" or re.search(r"double (?:entrance )?door|double.leaf|paired doors",info)):
        return "double-door"
    return None


def prepare(draft,features):
    """No executable options pass through from the planner. Keep source and draft unchanged."""
    if features.get("type")!="exterior":return draft,{}
    draft=deepcopy(draft)
    items={o["id"]:o for o in features.get("objects",[]) if isinstance(o,dict) and isinstance(o.get("id"),str)}
    parts={p["id"]:p for p in draft["parts"] if isinstance(p,dict) and isinstance(p.get("id"),str)}
    specs={}
    finishes={}
    vertices={}
    for name,p in parts.items():
        try:
            obs=items.get(p.get("ref"),{})
            coords=ps.points(p,obs)
            vertices[name]=coords
            kind=p.get("kind")
            spec={}
            if kind in ("stone","solid","tile","wood","metal") and not _fixed(p) and not _fixed(obs):
                ring=_untangle(coords)
                if ring:
                    p["p"]=ring
                    spec["uncrossed"]=True
            if kind=="window":
                parent=parts.get(p.get("parent"),{})
                wall=items.get(parent.get("ref"),{})
                if obs.get("kind")=="window" or parent and wall.get("kind") in ("building","wall","facade","dormer") or p.get("layout") in ("bank","sash"):
                    spec.update(_window(p,obs,parent,wall,coords))
            if kind=="tree":
                text=_text(obs)
                if (p.get("leafy") is True or re.search(r"lea(?:fy|ves)|broadleaf|foliage|deciduous canopy",text)) and not re.search(r"bare|leafless|no leaves",text):
                    spec["leafy"]=True
                    spec["canopy"]="overhanging" in text or "top edge" in text
            if kind=="bush" and (p.get("flowering") is True or re.search(r"flower|blossom|bloom",_text(obs))):
                spec["flowering"]=True
            if kind=="bush" and re.search(r"foreground|occludes|in front",_text(obs)) and not _fixed(p):
                spec["foreground"]=True
            if kind=="wood" and re.search(r"planter|flower box",_text(obs)) and not _fixed(p) and not p.get("parent"):
                spec["planter"]=True
            if (kind in ("solid","stone","wood") and obs.get("kind") in ("wall","facade","building")
                and not p.get("parent") and p.get("depth")!="ground" and not _fixed(p) and not _fixed(obs)
                and not re.search(r"stilts|raised|floating|elevated|overhang|upper|balcony|suspended",_text(obs))):
                spec["plinth"]=True
            finish=_finish(p,obs)
            if finish:
                finishes[name]=finish
                spec["finish"]=finish
            if spec:specs[name]=spec
        except (KeyError,ValueError,TypeError,IndexError,ArithmeticError):
            continue  # Standard builder still validates the part and reports failures.
    # An unlabelled return may share the finish of a connected labelled face.
    # Never infer a finish just because it is common elsewhere in the scene.
    for name,p in parts.items():
        if name in finishes or name not in vertices or p.get("kind") not in ("stone","tile") or p.get("ref"):continue
        parent=p.get("parent")
        if parent is not None and not isinstance(parent,str):continue
        inherited=set()
        for other,finish in finishes.items():
            src=parts[other]
            if src.get("kind")!=p.get("kind") or finish not in ("thatch","brick","stone"):continue
            if other==parent:
                inherited.add(finish)
                continue
            if p.get("color")!=src.get("color"):continue
            common=sum(any(math.dist(v,w)<2 for w in vertices[other]) for v in vertices[name])
            if common>=2:inherited.add(finish)
        if len(inherited)==1:specs.setdefault(name,{})["finish"]=inherited.pop()
    _support_stacks(draft,features,items,vertices,specs)
    return draft,specs


def _support_stacks(draft,features,items,vertices,specs):
    """Extend a floating chimney to a nearby roof only with a unique, compatible support."""
    if _fixed(draft):return
    roofs=[]
    stacks=[]
    for p in draft["parts"]:
        name=p.get("id")
        if name not in vertices or _fixed(p) or p.get("parent") or p.get("depth")=="ground":continue
        if not isinstance(p.get("ref"),str):continue
        obs=items.get(p["ref"],{})
        if _fixed(obs):continue
        if obs.get("kind")=="roof" and p.get("kind") in ("tile","metal","solid"):
            roofs.append((p,vertices[name]))
        elif obs.get("kind")=="chimney" and p.get("kind") in ("stone","solid"):
            stacks.append((p,vertices[name]))
    for stack,points in stacks:
        if len(points)!=4 or type(stack.get("depth")) not in (int,float):continue
        a,b,c,d=ps.bounds(points)
        if not (.45<(d-b)/(c-a)<4):continue
        contacts=[]
        for roof,ring in roofs:
            depth=roof.get("depth")
            if isinstance(depth,list) and len(depth)>=2 and all(type(t) in (float,int) for t in depth[:2]):
                depth=sum(depth[:2])*.5
            if type(depth) not in (float,int) or depth<=0 or abs(depth-stack["depth"])>.23*depth:continue
            cuts=[]
            for x in (a+.25*(c-a),a+.75*(c-a)):
                hits=[y+(x-u)*(v-y)/(w-u) for (u,y),(w,v) in zip(ring,ring[1:]+ring[:1]) if min(u,w)<=x<max(u,w)]
                if hits:cuts.append(min(hits))
            if len(cuts)==2 and d<min(cuts) and max(cuts)-d<min(1.45*(c-a),d-b):
                contacts.append((roof["id"],max(cuts)))
        if len(contacts)==1:
            support,y=contacts[0]
            # Intersect the actual roof plane along the base ray. Keep the cap
            # and shaft contours, hiding the added lower edge under the roof.
            if sum(v>(b+d)/2 for u,v in points)!=2:continue
            try:
                space=ps.Space(draft,features)
                space.geometry(next(p for p,r in roofs if p["id"]==support))
                depth=ps.num(space.planes[support]((a+c)/2,y),.25,160)
            except (TypeError,KeyError,ArithmeticError,ValueError,IndexError):
                continue
            if abs(depth-stack["depth"])>.23*depth:continue
            stack["depth"]=depth
            stack["p"]=[[u,y+1 if v>(b+d)/2 else v] for u,v in points]
            specs.setdefault(stack["id"],{})["roofContact"]=support
