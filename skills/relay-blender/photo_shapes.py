"""Bounded decorative solids built from planar observations in metres.

The camera is at the origin. A quad is TL, TR, BR, BL. Other simple polygons
follow the rim in either direction. All geometry lies behind the supplied front
plane. This module has no scene lifecycle, path resolution or model execution.
"""
import math
import re
from collections import defaultdict
from random import Random

import bpy
from mathutils import Matrix, Vector
from mathutils.geometry import tessellate_polygon

import materials
from scene_kit import SceneKit


_KINDS = {"solid","wood","metal","stone","window","panel","tile","door","glow"}
_ANGLES = {"horizontal":0, "vertical":90, "diagonal":45, "reverse":-45}
_EPS = 1e-7


def _area(poly):
    return sum(a[0]*b[1]-a[1]*b[0] for a,b in zip(poly,poly[1:]+poly[:1]))/2


def _turn(a,b,c):
    return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])


def _simple(p):
    for i,a in enumerate(p):
        b = p[(i+1)%len(p)]
        for j in range(i+2,len(p)):
            if not i and j==len(p)-1:
                continue
            c,d = p[j],p[(j+1)%len(p)]
            if any(max(a[k],b[k]) < min(c[k],d[k]) or max(c[k],d[k]) < min(a[k],b[k]) for k in (0,1)):
                continue
            if _turn(a,b,c)*_turn(a,b,d)<=0 and _turn(c,d,a)*_turn(c,d,b)<=0:
                return False
    return True


def _clean(poly):
    out = []
    for p in poly:
        if not out or math.dist(out[-1],p)>_EPS:
            out.append(p)
    if len(out)>1 and math.dist(out[0],out[-1])<=_EPS:
        out.pop()
    if len(out)<3:
        return []
    out = [b for a,b,c in zip(out[-1:]+out[:-1],out,out[1:]+out[:1])
           if abs(_turn(a,b,c))>_EPS*math.dist(a,c)]
    if abs(_area(out))<1e-9:
        return []
    return out if _area(out)>0 else out[::-1]


def _plane(corners,direction):
    if not isinstance(corners,(list,tuple)) or not 3<=len(corners)<=64:
        raise ValueError("Provide 3 to 64 coplanar corners")
    points = [Vector(p) for p in corners]
    if any(len(p)!=3 or not all(math.isfinite(x) for x in p) for p in points):
        raise ValueError("Expected finite 3D points")
    if len(points)>3 and points[0]==points[-1]:
        points.pop()
    center = sum(points,Vector())/len(points)
    local = [p-center for p in points]
    normal = sum((a.cross(b) for a,b in zip(local,local[1:]+local[:1])),Vector()).normalized()
    if not normal.length or abs(normal.dot(center))<_EPS:
        raise ValueError("Degenerate plane or camera on surface")
    if normal.dot(center)>0:
        normal.negate()
    if any(abs(normal.dot(p))>max(.0001,p.length*1e-5) for p in local):
        raise ValueError("Surface is not planar")
    if len(points)==4:
        right = (points[1]-points[0])+(points[2]-points[3])
    else:
        # A horizontal course follows the intersection with a world-level plane.
        right = Vector((0,0,1)).cross(normal)
        if right.length<.05:
            right = Vector((1,0,0))
    right -= normal*normal.dot(right)
    if right.length<_EPS:
        raise ValueError("Unusable surface axis")
    angle = math.radians(_ANGLES[direction])
    right.normalize()
    u = right*math.cos(angle)+normal.cross(right)*math.sin(angle)
    v = normal.cross(u)
    basis = Matrix((u,v,normal)).transposed().to_4x4()
    basis.translation = center
    flat = [(p.dot(u),p.dot(v)) for p in local]
    # A model may overshoot the closing edge and trace part of it twice.
    # Remove zero-area turns first, then validate the exact rim we extrude.
    outline = _clean(flat)
    if not outline:
        raise ValueError("Empty surface boundary")
    if not _simple(outline):
        raise ValueError("Crossed surface boundary")
    return basis,outline


def _clip(poly,axis,k,greater):
    out = []
    for a,b in zip(poly,poly[1:]+poly[:1]):
        d,e = a[axis]-k,b[axis]-k
        if (greater and d>=0) or (not greater and d<=0):
            out.append(a)
        if d*e<0:
            t = d/(d-e)
            out.append((a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])))
    return out


class _Region:
    """Clip each course to the contour, including disjoint runs through a concavity."""
    def __init__(self,outline):
        self.outline = outline
        xs,ys = zip(*outline)
        self.bounds = (min(xs),min(ys),max(xs),max(ys))
        self.w,self.h = max(xs)-min(xs),max(ys)-min(ys)
        self.parts = [outline]
        if any(_turn(outline[i-2],outline[i-1],p)<0 for i,p in enumerate(outline)):
            indices = tessellate_polygon([[Vector(p) for p in outline]])
            self.parts = [_clean([outline[j] for j in tri]) for tri in indices]
            if abs(sum(_area(q) for q in self.parts)-_area(outline))>max(1e-6,_area(outline)*1e-5):
                raise ValueError("Invalid polygon decomposition")

    def cut(self,x0,y0,x1,y1):
        if x1<=x0 or y1<=y0:
            return
        edges = {}
        for piece in self.parts:
            for axis,k,greater in ((0,x0,True),(1,y0,True),(0,x1,False),(1,y1,False)):
                piece = _clip(piece,axis,k,greater)
                if len(piece)<3:
                    break
            piece = _clean(piece)
            if not piece:
                continue
            if len(self.parts)==1:
                yield piece
                return
            # Adjacent triangle edges cancel, so no artificial seams cross a board.
            ring = [(round(x,8),round(y,8)) for x,y in piece]
            for a,b in zip(ring,ring[1:]+ring[:1]):
                if (b,a) in edges:
                    del edges[(b,a)]
                else:
                    edges[a,b] = True
        links = defaultdict(list)
        for a,b in edges:
            links[a].append(b)
        while links:
            start = p = next(iter(links))
            loop = []
            while True:
                loop.append(p)
                if p not in links:
                    raise ValueError("Open clipped boundary")
                q = links[p].pop()
                if not links[p]:
                    del links[p]
                if q==start:
                    break
                p = q
            cleaned = _clean(loop)
            if cleaned:
                yield cleaned


def _color(code,factor):
    return "#"+"".join(f"{min(255,round(int(code[i:i+2],16)*factor)):02x}" for i in [1,3,5])


def _finish(preset,color,pane=False):
    key = "Photo."+preset+"."+color[1:].lower()
    prior = bpy.data.materials.get(key)
    if prior and bool(prior.get("relay_glazing"))!=pane:
        key += ".Pane" if pane else ".Cell"
        prior = bpy.data.materials.get(key)
    if prior and prior.get("relay_photo")==key:
        return prior
    kit = SceneKit()
    spec = dict(preset=preset,color=color,resolution=256 if preset in ("oak","stone") else 128)
    if pane:
        # A thin dielectric pane over an opaque recessed back. Solar cells keep their own finish.
        spec.update(opacity=1,roughness=.066,metallic=0)
    elif preset=="glass":
        spec.update(opacity=1,roughness=.105,metallic=.27)
    elif preset=="steel":
        spec.update(roughness=.32,metallic=.62)
    materials.install(kit,{key:spec})
    m = kit.materials[key]
    m["relay_photo"] = key
    if pane:
        m["relay_glazing"] = True
        bsdf = m.node_tree.nodes["Principled BSDF"]
        bsdf.inputs["IOR"].default_value = 1.5
        bsdf.inputs["Transmission Weight"].default_value = .54
        bsdf.inputs["Coat Weight"].default_value = .26
        bsdf.inputs["Coat Roughness"].default_value = .055
    elif preset=="glass":
        bsdf = m.node_tree.nodes["Principled BSDF"]
        bsdf.inputs["Coat Weight"].default_value = .52
        bsdf.inputs["Coat Roughness"].default_value = .079
    return m


class _Shape:
    def __init__(self,name,kind,transform,thickness,color):
        self.name,self.kind,self.transform = name,kind,transform
        self.t,self.color = thickness,color
        self.random = Random(name)
        self.pieces = defaultdict(list)

    def add(self,part,preset,color,poly,front,back,bevel,tilt=0):
        """Depth is measured from the front towards the back. A tile lip slopes outwards."""
        p = _clean(poly)
        if not p:
            return
        top = max(y for x,y in p)
        front_depths = [front+tilt*(y-top) for x,y in p]
        if min(front_depths)<-1e-6 or max(front_depths)>=back or back>self.t+1e-6:
            raise ValueError("Feature exceeds the specified depth")
        self.pieces[part,preset,color,bevel].append((p,front_depths,back))

    def emit(self):
        result = []
        for (part,preset,color,bevel), pieces in self.pieces.items():
            verts,faces,uv = [],[],[]
            scale = materials.PRESETS[preset][3]
            for poly,depth,back in pieces:
                i,n = len(verts),len(poly)
                verts.extend((x,y,-d) for (x,y),d in zip(poly,depth))
                verts.extend((x,y,-back) for x,y in poly)
                faces.extend([tuple(range(i,i+n)),tuple(reversed(range(i+n,i+2*n)))])
                u,v = self.random.random(),self.random.random()
                if preset=="oak":
                    # Vary fibre length and grain drift without repeating knots along adjacent boards.
                    stretch = self.random.uniform(.73,1.04)
                    slope = self.random.uniform(-.015,.015)
                    top = [(x*stretch/scale+u,(y+x*slope)/scale+v) for x,y in poly]
                else:
                    top = [(x/scale+u,y/scale+v) for x,y in poly]
                uv.extend(top)
                uv.extend(top[::-1])
                for j,a in enumerate(poly):
                    k = (j+1)%n
                    length = math.dist(a,poly[k])/scale
                    faces.append((i+k,i+j,i+n+j,i+n+k))
                    uv.extend(((u+length,v-depth[k]/scale),(u,v-depth[j]/scale),
                               (u,v-back/scale),(u+length,v-back/scale)))
            label = self.name+"."+part
            material = _finish(preset,color,self.kind=="window" and part=="Glass")
            geo = bpy.data.meshes.new(label)
            geo.from_pydata(verts,[],faces)
            geo.materials.append(material)
            layer = geo.uv_layers.new(name="UVMap")
            layer.uv.foreach_set("vector",[c for pair in uv for c in pair])
            geo.update()
            obj = bpy.data.objects.new(label,geo)
            obj.matrix_world = self.transform
            obj["relay_id"],obj["relay_group"] = obj.name,self.name
            obj["relay_keep_uv"] = True
            obj["photo_kind"],obj["photo_parts"] = self.kind,len(pieces)
            if bevel:
                mod = obj.modifiers.new("Edge radius","BEVEL")
                mod.width = min(bevel,self.t*.11)
                mod.segments = 2
                mod.harden_normals = True
            bpy.context.collection.objects.link(obj)
            result.append(obj)
        return result


def _frame(shape,region,label,color,width,preset="paint",front=0):
    """Mitred perimeter with a constant width in surface metres, including angled heads."""
    outer = region.outline
    normals = []
    for a,b in zip(outer,outer[1:]+outer[:1]):
        d = math.dist(a,b)
        normals.append(((a[1]-b[1])/d,(b[0]-a[0])/d))
        width = min(width,d*.22)
    for _ in range(10):
        inner = []
        for i,p in enumerate(outer):
            u,v = normals[i-1],normals[i]
            factor = width/max(1e-8,1+u[0]*v[0]+u[1]*v[1])
            inner.append(tuple(p[k]+(u[k]+v[k])*factor for k in (0,1)))
        if (_area(inner)>0 and _simple(inner) and
                all(sum((inner[i][k]-inner[i-1][k])*(outer[i][k]-outer[i-1][k]) for k in (0,1))>0
                    for i in range(len(outer)))):
            break
        width *= .5
    else:
        raise ValueError("No room for a perimeter frame")
    for i,p in enumerate(outer):
        shape.add(label,preset,color,[outer[i-1],p,inner[i],inner[i-1]],front,shape.t,width*.073)
    return _Region(inner)


def _chipped(poly,rng):
    """Vary the arrises of a cut stone without pushing its face into the next joint."""
    out = []
    for a,b,c in zip(poly[-1:]+poly[:-1],poly,poly[1:]+poly[:1]):
        if _turn(a,b,c)<=0:
            out.append(b)
            continue
        for neighbour in (a,c):
            ratio = min(rng.uniform(.035,.17),.042/math.dist(b,neighbour))
            out.append(tuple(x+(y-x)*ratio for x,y in zip(b,neighbour)))
    return out


def _courses(shape,region,opts):
    kind,color,t = shape.kind,shape.color,shape.t
    step = {"wood":.17,"door":.125,"metal":.48,"tile":.26,"stone":.24}[kind]
    count = opts.get("count",opts.get("rows",min(64,max(1,round(region.h/step)))))
    default_cols = max(1,round(region.w/(.45 if kind=="stone" else .28))) if kind in ("stone","tile") else 1
    cols = opts.get("cols",min(64,256//count,default_cols))
    if cols*count>256:
        raise ValueError("Too many pieces in this surface")
    x0,y0,x1,y1 = region.bounds
    h,w = region.h/count,region.w/cols
    gap = min(.011 if kind=="stone" else .005,h*.075,w*.075)
    reveal = min(.04,t*.45)
    backing = _color(color,.74 if kind=="stone" else .47)
    shape.add("Backing","concrete" if kind=="stone" else "paint",backing,region.outline,reveal,t,0)
    if kind=="metal":
        shape.add("Sheet","steel",color,region.outline,reveal*.62,reveal,.0012)
        rib = min(.009,h*.07)
        for j in range(1,count):
            y = y0+j*h
            for poly in region.cut(x0,y-rib,x1,y+rib):
                shape.add("Seam","steel",color,poly,reveal*.16,reveal*.62,.002)
            # Folded cap over the standing seam casts a fine line and catches grazing light.
            for poly in region.cut(x0,y-rib*1.52,x1,y+rib*1.52):
                shape.add("Fold","steel",_color(color,1.09),poly,0,reveal*.16,.0015)
        for j in range(1,cols):
            x = x0+j*w
            for poly in region.cut(x-rib,y0,x+rib,y1):
                shape.add("Lap","steel",color,poly,reveal*.28,reveal*.62,.002)
        return
    preset = "stone" if kind in ("tile","stone") else "oak"
    label = {"stone":"Block","tile":"Shingle"}.get(kind,"Plank")
    for j in range(count):
        y = y0+j*h
        offset = .5 if cols>1 and j%2 else 0
        # A staggered run starts and ends with a half board. int(.5) used to
        # omit the last half entirely, visible from a second camera.
        stops = [x0+(i-offset)*w for i in range(cols+int(offset>0)+1)]
        if kind=="stone":
            for i in range(1,len(stops)-1):
                stops[i] += w*shape.random.uniform(-.18,.18)
        for left,right in zip(stops,stops[1:]):
            for p in region.cut(left+gap/2,y+gap/2,right-gap/2,y+h-gap/2):
                k = shape.random.randrange(3)
                shade = _color(color,(.89,1,1.07)[k])
                bevel = .0026
                tilt = 0
                if kind=="stone":
                    p = _chipped(p,shape.random)
                    face = reveal*shape.random.uniform(0,.46)
                    bevel = min(.009,h*.04,w*.04)
                elif kind=="tile":
                    tilt = .48*reveal/h
                    face = reveal*.50
                elif kind=="wood":
                    # A shallow lap leaves a shadow under the lower edge of each course.
                    tilt = min(.14*reveal/h,.045)
                    face = tilt*h+reveal*shape.random.uniform(0,.11)
                else:
                    face = reveal*shape.random.uniform(.39,.57)
                shape.add(label+str(k),preset,shade,p,face,reveal,bevel,tilt)


def _lerp(a,b,f):
    return tuple(x+(y-x)*f for x,y in zip(a,b))


def _grid_bar(region,axis,f,half):
    """Interpolate along opposing frame edges, so a skew sash retains its own perspective."""
    p = region.outline
    if len(p)==4 and len(region.parts)==1:
        start = max(range(4),key=lambda j:p[(j+1)%4][0]-p[j][0])
        bl,br,tr,tl = p[start:]+p[:start]
        a,b,c,d = (bl,br,tl,tr) if axis==0 else (bl,tl,br,tr)
        delta = min(f*.42,(1-f)*.42,2*half/(math.dist(a,b)+math.dist(c,d)))
        yield [_lerp(a,b,f-delta),_lerp(a,b,f+delta),_lerp(c,d,f+delta),_lerp(c,d,f-delta)]
    else:
        x0,y0,x1,y1 = region.bounds
        x,y = x0+region.w*f,y0+region.h*f
        if axis==0:
            yield from region.cut(x-half,y0,x+half,y1)
        else:
            yield from region.cut(x0,y-half,x1,y+half)


def _window(shape,region,rows,cols):
    # Keep the glazed assembly shallow on an oblique parent surface. Its backing hides
    # unobserved interiors while the thin glass picks up real reflections from the world.
    s = min(region.w,region.h)
    # A separation along the viewing ray leaves less normal clearance on a raking facade.
    center = shape.transform.translation
    normal = shape.transform.to_3x3().col[2]
    facing = abs(normal.dot(center))/center.length
    depth = min(.052*max(.01,facing),shape.t*.44)
    rim = _frame(shape,region,"Casing",shape.color,min(.059,s*.055),front=depth*.11)
    rebate = _frame(shape,rim,"Rebate",_color(shape.color,.46),min(.012,s*.012),front=depth*.46)
    # A satin bevel on the sash remains legible even when the frame color came from dark glazing.
    trim = "#" + "".join(f"{round(int(shape.color[i:i+2],16)*.80+43):02x}" for i in (1,3,5))
    sash = _frame(shape,rebate,"Bead",trim,min(.032,s*.035),front=depth*.22)
    inner = _frame(shape,sash,"Gasket","#252828",min(.008,s*.009),front=depth*.49)
    shape.add("Glass","glass","#253d53",inner.outline,depth*.62,depth*.73,.0008)
    shape.add("Recess.Glass","paint","#1d242a",inner.outline,depth*.76,depth*.88,.0006)
    if len(region.outline)==4 and len(region.parts)==1:
        edge = max(range(4),key=lambda i:region.outline[i][0]-region.outline[i-1][0])
        a,b = region.outline[edge-1],region.outline[edge]
        c,d = rim.outline[edge-1],rim.outline[edge]
        shape.add("Sill","steel",_color(shape.color,.68),
                  [a,b,_lerp(b,d,.66),_lerp(a,c,.66)],0,depth*.11,.0015)
    half = min(.021,s*.023,inner.h/rows*.11,inner.w/cols*.11)
    for axis,count,part in ((0,cols,"Mullion"),(1,rows,"Transom")):
        for i in range(1,count):
            for poly in _grid_bar(inner,axis,i/count,half*1.25):
                shape.add("GlazingSeal","paint","#252828",poly,depth*(.51+.03*axis),depth*.62,.0009)
            for poly in _grid_bar(inner,axis,i/count,half):
                shape.add(part,"paint",trim,poly,depth*(.25+.045*axis),depth*.56,.0028)


def _opening(shape,region,opts):
    t = shape.t
    s = min(region.w,region.h)
    if shape.kind=="door":
        interior = _frame(shape,region,"Jamb",_color(shape.color,.78),min(.083,s*.095),"oak")
        _courses(shape,interior,opts)
        # Reserve a shallow recess in front of the planks for the escutcheon and pull.
        x0,y0,x1,y1 = interior.bounds
        u,v = (x0+x1)/2,y0+.125*interior.h
        width = min(.056,s*.069)
        reveal = min(.04,t*.45)
        for label,dx,dy,shade,start,end in [("Plate",1.3,.52,"#2c3037",.22,.6),("Handle",.27,1.65,"#beaa89",0,.22)]:
            for poly in interior.cut(u-dx*width,v-dy*width,u+dx*width,v+dy*width):
                shape.add(label,"brushed_metal",shade,poly,start*reveal,end*reveal,.005)
        return
    pv = shape.kind=="panel"
    rows = opts.get("rows",opts.get("count",6 if pv else 2))
    cols = opts.get("cols",4 if pv else 2)
    if rows*cols>256:
        raise ValueError("Too many grid divisions")
    if not pv:
        return _window(shape,region,rows,cols)
    inner = _frame(shape,region,"Rail","#596370",min(.027,s*.028),"steel")
    shape.add("Carrier","steel","#65707c",inner.outline,.63*t,t,.001)
    x0,y0,x1,y1 = inner.bounds
    h,w = inner.h/rows,inner.w/cols
    gap = min(.003,w*.05,h*.05)
    for j in range(rows):
        for i in range(cols):
            x,y = x0+i*w,y0+j*h
            for p in inner.cut(x+gap,y+gap,x+w-gap,y+h-gap):
                shape.add("Cells","glass",shape.color,p,.22*t,.63*t,.002)
    for j in range(cols):
        x = x0+(j+.5)*w
        for p in inner.cut(x-gap*.32,y0,x+gap*.32,y1):
            shape.add("Contacts","steel","#77808d",p,.17*t,.22*t,.0002)


def build(kind,name,corners,color,thickness,options):
    """Create and return linked mesh objects. Rows are across grain and columns along it.

    A prefix identifies a part for projection. Identical finishes reuse packed textures.
    Dimensions and the front contour remain fixed when changing material or division count.
    """
    if not isinstance(kind,str) or kind not in _KINDS:
        raise ValueError("Unsupported surface kind")
    if not isinstance(name,str) or not name.strip() or len(name.encode("utf8"))>180 or "\0" in name:
        raise ValueError("Invalid surface name")
    if not isinstance(color,str) or not re.fullmatch("#[0-9a-fA-F]{6}",color):
        raise ValueError("Expected sRGB #rrggbb")
    if type(thickness) not in (int,float) or not math.isfinite(thickness) or thickness<=0:
        raise ValueError("Thickness must be positive in metres")
    if not isinstance(options,dict) or set(options)-{"direction","count","rows","cols"}:
        raise ValueError("Unknown surface options")
    for key in ("count","rows","cols"):
        if key in options and (type(options[key]) is not int or not 1<=options[key]<=64):
            raise ValueError("Use integer division counts in 1..64")
    direction = options.get("direction","vertical" if kind in ("door","metal") else "horizontal")
    if not isinstance(direction,str) or direction not in _ANGLES:
        raise ValueError("Invalid course direction")
    transform,poly = _plane(corners,direction)
    region = _Region(poly)
    shape = _Shape(name,kind,transform,thickness,color)
    if kind=="solid":
        shape.add("Body","plaster",color,poly,0,thickness,.004)
    elif kind=="glow":
        inner = _frame(shape,region,"Rim","#42392d",.045*min(region.w,region.h),"steel")
        warm = "#"+"".join(f"{round(int(color[i:i+2],16)*k):02x}" for i,k in ((1,1),(3,.83),(5,.61)))
        shape.add("Emitter","light",warm,inner.outline,.09*thickness,thickness,.001)
    elif kind in ("window","panel","door"):
        _opening(shape,region,options)
    else:
        _courses(shape,region,options)
    return shape.emit()
