"""Freestanding indoor props assembled from metric volumes in background Blender.

All pivots use the volume centre. Parts of one item share an ID prefix and collection.
The nominal front faces -Y. Width and depth supplied to build are always world axes.
"""
from collections import defaultdict
from math import copysign, cos, isfinite, pi, sin, tau
from random import Random
import re

from mathutils import Matrix, Vector
import bpy

import materials
from scene_kit import SceneKit


KINDS = {"chair", "lounge", "dining_table", "banquette", "cabinet"}
_YAW = {"toward": 0., "away": pi, "left": -pi/2, "right": pi/2}
_UP = Vector((0,0,1))


def _tone(color, factor):
    return "#" + "".join(f"{min(255,round(int(color[i:i+2],16)*factor)):02x}" for i in (1,3,5))


def _material(kit, finish):
    preset,color = finish
    key = "Interior."+preset+"."+color[1:].lower()
    if key not in kit.materials:
        previous = bpy.data.materials.get(key)
        if previous and previous.get("relay_interior")==key:
            kit.materials[key] = previous
        else:
            materials.install(kit, {key:dict(preset=preset,color=color,resolution=256 if preset=="oak" else 128)})
            kit.materials[key]["relay_interior"] = key
    return key


def _loft(rings, closed=False):
    """Connect successive cross sections, retaining outward winding and continuous end caps."""
    n = len(rings[0])
    faces = []
    for i in range(len(rings) if closed else len(rings)-1):
        a,b = i*n,((i+1)%len(rings))*n
        for j in range(n):
            k = (j+1)%n
            faces.append((a+j,a+k,b+k,b+j))
    if not closed:
        end = (len(rings)-1)*n
        faces.extend([tuple(reversed(range(n))),tuple(range(end,end+n))])
    return [point for ring in rings for point in ring],faces


def _rounded(x):
    return copysign(abs(x)**.37,x) if abs(x)>1e-8 else 0.


class _Item:
    def __init__(self,name,kind,size,color,facing,accent,count,back_style="spindles"):
        self.name,self.kind,self.facing = name,kind,facing
        w,d,self.h = size
        self.w,self.d = (d,w) if facing in ("left","right") else (w,d)
        self.count,self.accent = count,accent
        self.back_style = back_style
        self.wood = ("oak",color if kind!="lounge" else "#61432c")
        self.trim = ("oak",_tone(self.wood[1],.76))
        self.fabric = ("fabric",color if kind=="lounge" else accent or "#c4b099")
        self.brass = ("brass","#ad8754")
        self.parts = defaultdict(list)

    def geometry(self,label,finish,radius,points,faces,smooth=False):
        self.parts[label,finish,radius,smooth].append((points,faces))

    def block(self,label,center,size,finish=None,radius=.003,pitch=0):
        x,y,z = [v/2 for v in size]
        rot = Matrix.Rotation(pitch,3,"X")
        pos = Vector(center)
        rings = [[pos+rot@Vector((a,b,c)) for a,b in ((-x,-y),(x,-y),(x,y),(-x,y))] for c in (-z,z)]
        self.geometry(label,finish or self.wood,radius,*_loft(rings))

    def beam(self,label,a,b,width,depth,finish=None,taper=1):
        a,b = Vector(a),Vector(b)
        axis = (b-a).normalized()
        across = _UP.cross(axis).normalized() if abs(axis.z)<.998 else Vector((1,0,0))
        up = axis.cross(across)
        rings = [[point+(across*(x*width)+up*(y*depth))*scale/2
                  for x,y in ((-1,-1),(1,-1),(1,1),(-1,1))]
                 for point,scale in ((a,taper),(b,1))]
        # A splayed foot still bears on the full horizontal cut at the floor.
        if a.z==0:
            for corner in rings[0]:
                corner.z = 0
        self.geometry(label,finish or self.wood,.0035,*_loft(rings))

    def pin(self,label,a,b,radius,finish=None):
        a,b = Vector(a),Vector(b)
        axis = (b-a).normalized()
        u = axis.orthogonal().normalized()
        v = axis.cross(u)
        circle = [(u*cos(i*tau/16)+v*sin(i*tau/16))*radius for i in range(16)]
        self.geometry(label,finish or self.brass,.0009,*_loft([[p+t for t in circle] for p in (a,b)]))

    def pad(self,label,center,size,pitch=0,finish=None):
        """Convex upholstery with a rolled edge and a separate stitched welt around the crown."""
        fabric = finish or self.fabric
        x,y,z = [v/2 for v in size]
        pos,rot = Vector(center),Matrix.Rotation(pitch,3,"X")
        n = 40
        oval = [Vector((x*_rounded(cos(i*tau/n)),y*_rounded(sin(i*tau/n)),0)) for i in range(n)]
        rings = []
        for j in range(-7,8):
            angle = j*pi/15
            stretch = cos(angle)**.49
            height = copysign(abs(sin(angle))**.61,angle)*z
            rings.append([pos+rot@(v*stretch+_UP*height) for v in oval])
        self.geometry(label,fabric,0,*_loft(rings),True)
        path = rings[10]
        # At each corner the tangent and surface normal give a stable local seam frame.
        normal = rot@_UP
        radius = min(.00235,z*.065,x*.04,y*.04)
        seam = []
        for i,p in enumerate(path):
            tangent = (path[(i+1)%n]-path[i-1]).normalized()
            outward = tangent.cross(normal)
            seam.append([p+(outward*cos(k*tau/6)-normal*sin(k*tau/6))*radius for k in range(6)])
        self.geometry(label+"Welt",(fabric[0],_tone(fabric[1],.78)),0,*_loft(seam,True),True)

    def emit(self,center):
        """Batch similar parts. Use each separate timber's long axis for its own grain direction."""
        points = [v for group in self.parts.values() for chunk,_ in group for v in chunk]
        low = Vector(min(v[i] for v in points) for i in range(3))
        high = Vector(max(v[i] for v in points) for i in range(3))
        mid = (low+high)*.5
        fit = Matrix.Diagonal(Vector(s/(hi-lo) for s,lo,hi in zip((self.w,self.d,self.h),low,high)))
        rng = Random(self.name)
        kit,result = SceneKit(),[]
        for (label,finish,radius,smooth),chunks in self.parts.items():
            verts,faces,uv = [],[],[]
            scale = materials.PRESETS[finish[0]][3]
            bevel = radius
            for chunk,indices in chunks:
                offset = len(verts)
                local = [fit@(p-mid) for p in chunk]
                verts.extend(local)
                bounds = [max(p[i] for p in local)-min(p[i] for p in local) for i in range(3)]
                bevel = min(bevel,min(bounds)*.32)
                axes = sorted(range(3),key=lambda i:-bounds[i])
                a,b = rng.random(),rng.random()
                for face in indices:
                    faces.append(tuple(index+offset for index in face))
                    x,y,z = (local[i] for i in face[:3])
                    normal = (y-x).cross(z-x)
                    skip = max(range(3),key=lambda i:abs(normal[i]))
                    u,v = (i for i in axes if i!=skip)
                    for index in face:
                        uv.extend((local[index][u]/scale+a,local[index][v]/scale+b))
            obj = kit.mesh(self.name,self.name+"."+label,verts,faces,_material(kit,finish),
                           bevel=bevel,smooth=smooth)
            obj.location = center
            obj.rotation_euler.z = _YAW[self.facing]
            obj["relay_keep_uv"] = True
            obj["photo_kind"] = self.kind
            obj["photo_parts"] = len(chunks)
            obj.data.uv_layers.new(name="UVMap").uv.foreach_set("vector",uv)
            result.append(obj)
        return result

    def legs(self,z,spread,post):
        """Tapered feet set into a perimeter apron."""
        w,d = self.w,self.d
        sx,sy = spread
        for i in (-1,1):
            for j in (-1,1):
                self.beam("Leg",(i*(sx+.018)*w,j*(sy+.015)*d,0),(i*sx*w,j*sy*d,z),
                          post,post,taper=.69)
            self.block("Apron",(0,i*sy*d,z-post*.6),(2*sx*w,post*.50,post*1.24),self.trim)
            self.block("EndRail",(i*sx*w,0,z-post*.6),(post*.50,2*sy*d,post*1.24),self.trim)

    def chair_back(self,seat,board):
        """Inset curved timber between the splayed uprights, below the existing crest."""
        w,d,h = self.w,self.d,self.h
        solid = self.back_style == "solid"
        count = 1 if solid else min(self.count or 3,8)
        post_height = max(.39*h,h-.014-seat+board)
        half = min(.012,.023*d)
        for i in range(count):
            rings = []
            for j in range(-12,13):
                u = j/12
                # The panel enters the underside of the crown. Each slat follows its
                # camber with open space above and below, even at the outside posts.
                bottom = seat+(.093-.019*u*u)*h
                top = (.874-.029*(.40*u/.48)**2)*h
                if solid:
                    low,high = bottom,top+.008*h
                else:
                    pitch = (top-bottom)/count
                    middle = bottom+(i+.5)*pitch
                    radius = min(.31*pitch,.048*h)
                    low,high = middle-radius,middle+radius
                ring = []
                for z,side in ((low,-1),(low,1),(high,1),(high,-1)):
                    t = (z-seat+board)/post_height
                    x = u*w*(.383+.022*t)
                    y = d*(.327+.112*t+(.041+.02*t)*(1-u*u))
                    ring.append(Vector((x,y+side*half,z)))
                rings.append(ring)
            self.geometry("BackPanel" if solid else "BackSlat",self.wood,.004,*_loft(rings))

    def chair(self):
        w,d,h = self.w,self.d,self.h
        seat = max(.40*h,min(.47,.54*h))
        board = min(.037,.045*h)
        leg = min(.052,w*.106,d*.11)
        self.legs(seat-board,(.383,.328),leg)
        self.block("Seat",(0,-.055*d,seat-board*.5),(w,.89*d,board),radius=.014)
        for side in (-1,1):
            x = side*.383*w
            self.beam("Upright",(x,.327*d,seat-board),(side*.405*w,.439*d,h-.014),
                      leg*.88,leg,taper=1.08)
            self.block("Stretcher",(side*.39*w,0,seat*.39),(leg*.54,d*.67,leg*.61))
        self.block("Crossbar",(0,.013*d,seat*.39),(w*.8,leg*.53,leg*.56),self.trim)
        # A shallow cambered top rail follows the curvature of the occupant's back.
        rings = []
        for i in range(-8,9):
            u = i/8
            x = u*.48*w
            y = (.484-.069*u*u)*d
            z = h-(.065+.029*u*u)*h
            rings.append([Vector((x,y+j*d*.046,z+k*h*.061)) for j,k in ((-1,-1),(1,-1),(1,1),(-1,1))])
        self.geometry("Crest",self.wood,.006,*_loft(rings))
        if self.back_style == "spindles":
            count = min(self.count or 4,12)
            for i in range(count):
                u = ((i+.5)/count-.5)*1.32
                self.beam("Splat",(u*.42*w,.336*d,seat),(u*.48*w,(.484-.069*u*u)*d,.905*h),
                          min(.137,.47/count)*w,.039*d,taper=.69)
        else:
            self.chair_back(seat,board)
        for side in (-1,1):
            self.pin("Peg",(side*.389*w,-.375*d,seat-.058*h),
                     (side*.389*w,-.395*d,seat-.058*h),leg*.125)
        if self.accent:
            self.pad("SeatPad",(0,-.083*d,seat+.022*h),(.95*w,.745*d,.066*h))

    def lounge(self):
        w,d,h = self.w,self.d,self.h
        n = min(self.count or max(1,round(w/.78)),6)
        arm = min(.17,.145*w)
        seat = (w-2*arm)/n
        self.legs(.163*h,(.436,.365),min(.071,.083*w,.089*d))
        self.block("Plinth",(0,0,.165*h),(.965*w,.912*d,.093*h),self.trim,.009)
        self.block("Deck",(0,0,.284*h),(.974*w,.913*d,.195*h),self.fabric,.038)
        self.block("Back",(0,.394*d,.563*h),(.972*w,.181*d,.676*h),self.fabric,.044)
        for side in (-1,1):
            self.pad("Arm",(side*(w-arm)*.5,-.047*d,.452*h),(arm,.908*d,.504*h),-.042)
        for i in range(n):
            x = seat*(i-(n-1)/2)
            self.pad("SeatPad",(x,-.121*d,.444*h),(.988*seat,.742*d,.182*h))
            self.pad("BackPad",(x,.211*d,.732*h),(.993*seat,.548*h,.203*d),pi/2-.155)
        if self.accent:
            self.pad("Lumbar",(-.32*(n-1)*seat,.042*d,.624*h),
                     (.69*seat,.231*h,.164*d),pi/2-.26,("fabric",self.accent))

    def dining_table(self):
        w,d,h = self.w,self.d,self.h
        n = min(self.count or max(2,round(d/.18)),18)
        thick = min(.052,h*.06)
        leg = min(.102,w*.096,d*.11)
        end = min(w*.075,.116)
        self.legs(h-thick,(.403,.361),leg)
        for i in range(n):
            y = d*((i+.5)/n-.5)
            self.block("Top",(0,y,h-thick*.5),(w-2*end,.984*d/n,thick),radius=.0038)
        for side in (-1,1):
            x = side*(w-end)/2
            self.block("Breadboard",(x,0,h-thick*.5),(end,d,thick),radius=.004)
            self.block("UnderEdge",(0,side*d*.411,h-1.11*thick),(.879*w,.034*d,.298*thick),self.trim)
            for pos in (-1,0,1):
                self.pin("Dowel",(x,pos*.344*d,h-.15*thick),(x,pos*.344*d,h),.097*end,self.trim)
            for j in (-1,1):
                self.block("Collar",(side*w*.403,j*d*.361,h-thick-leg*1.52),
                           (leg*1.02,leg*1.02,.049*leg),self.brass,.0009)

    def banquette(self):
        w,d,h = self.w,self.d,self.h
        top = max(.397*h,min(.447,.53*h))
        leg = min(.083,.071*w,.158*d)
        self.legs(top-.037*h,(.423,.322),leg)
        for i in range(4):
            self.block("Slat",(0,(-.393+i*.211)*d,top-.018*h),(w,.207*d,.036*h),radius=.005)
        self.block("FootRail",(0,-.013*d,top*.34),(.86*w,.084*d,.068*h),self.trim)
        for sign in (-1,1):
            self.block("Brace",(sign*.43*w,0,top*.34),(.89*leg,.68*d,.068*h))
        for fraction in ((-.423,0,.423) if w>1.3 else (-.423,.423)):
            self.beam("Stile",(w*fraction,.318*d,top-.078*h),(w*fraction,.411*d,h-.04*h),
                      leg,leg*.87)
        rows = min(self.count or 3,10)
        rise = h-top
        pitch = -.093*d/(rise+.038*h)
        for i in range(rows):
            f = .182+.74*(i+.5)/rows
            y,z = (.255+.086*f)*d,top+rise*f
            self.block("BackBoard",(0,y,z),(.988*w,.079*d,.71*rise/rows),radius=.004,pitch=pitch)
            for side in (-1,1):
                self.pin("Rivet",(side*.423*w,y-.033*d,z),(side*.423*w,y-.048*d,z),leg*.089)
        self.block("Cap",(0,.4*d,h-.026*h),(w,.21*d,.052*h),radius=.009)
        if self.accent:
            n = max(1,min(4,round(w/.93)))
            for i in range(n):
                x = .97*w*((i+.5)/n-.5)
                self.pad("Squab",(x,-.114*d,top+.033*h),(.959*w/n,.727*d,.081*h))

    def cabinet(self):
        w,d,h = self.w,self.d,self.h
        n = min(self.count or max(1,round(w/.53)),10)
        width = .938*w/n
        frame = min(.066,width*.137,h*.079)
        self.block("ToeKick",(0,.02*d,.05*h),(.918*w,.82*d,.10*h),self.trim)
        self.block("Base",(0,0,.103*h),(.987*w,.966*d,.05*h),radius=.005)
        self.block("Case",(0,.057*d,.532*h),(.961*w,.87*d,.835*h))
        self.block("Cornice",(0,0,.958*h),(.975*w,.935*d,.036*h),self.trim)
        self.block("Top",(0,0,.984*h),(w,d,.032*h),radius=.006)
        self.block("Shadow",(0,-.384*d,.533*h),(.944*w,.026*d,.819*h),self.trim)
        center = .444*h
        panel = ("paint",self.accent) if self.accent else self.wood
        for i in range(n):
            x = (i-(n-1)/2)*width
            self.block("Drawer",(x,-.418*d,.852*h),(.986*width,.065*d,.154*h))
            self.block("Inset",(x,-.412*d,center),(.955*width,.047*d,.604*h),panel)
            for side in (-1,1):
                self.block("Stile",(x+side*(.49*width-frame/2),-.427*d,center),
                           (frame,.067*d,.618*h))
                self.block("Rail",(x,-.427*d,center+side*(.309*h-frame/2)),
                           (.98*width-frame*2,.067*d,frame))
            # Turned knobs with a wider circular backplate on the drawer and panel stile.
            for u,z in ((x,.85*h),(x+(-1 if i%2 else 1)*(.49*width-frame/2),.675*h)):
                self.pin("Backplate",(u,-.445*d,z),(u,-.465*d,z),frame*.347)
                self.pin("Stem",(u,-.462*d,z),(u,-.48*d,z),frame*.137)
                self.pin("Knob",(u,-.478*d,z),(u,-.5*d,z),frame*.289)

    def create(self,center):
        {"chair":self.chair,"lounge":self.lounge,"dining_table":self.dining_table,
         "banquette":self.banquette,"cabinet":self.cabinet}[self.kind]()
        return self.emit(center)


def build(kind,name,center,size,color,options=None):
    """Return linked meshes. Chair backStyle selects spindles, horizontal or solid.
    Count controls slats or spindles. Accent adds only a fabric seat pad to a chair.
    """
    if not isinstance(kind,str) or kind not in KINDS:
        raise ValueError("Unsupported indoor prop")
    if not isinstance(name,str) or not name.strip() or not name.isprintable() or len(name.encode("utf8"))>48:
        raise ValueError("Use a printable name of at most 48 UTF-8 bytes")
    for xyz,low,high in ((center,-100000,100000),(size,.005,1000)):
        if not isinstance(xyz,(list,tuple,Vector)) or len(xyz)!=3 or not all(
                type(t) in (float,int) and low<=t<=high and isfinite(t) for t in xyz):
            raise ValueError("Use a finite centre and positive world size in metres")
    if options is None:
        options = {}
    if not isinstance(options,dict):
        raise ValueError("Expected furniture options")
    facing,count,accent = options.get("facing","toward"),options.get("count"),options.get("accent")
    if not isinstance(facing,str) or facing not in _YAW:
        raise ValueError("Unknown facing direction")
    if count is not None and (type(count) is not int or not 1<=count<=64):
        raise ValueError("Expected count in 1..64")
    style = options.get("backStyle","spindles")
    if kind=="chair" and style not in ("spindles","horizontal","solid"):
        raise ValueError("Unknown chair backStyle")
    for value in [color]+([accent] if accent is not None else []):
        if not isinstance(value,str) or not re.fullmatch("#[0-9a-fA-F]{6}",value):
            raise ValueError("Expected an sRGB #rrggbb color")
    return _Item(name,kind,size,color,facing,accent,count,style).create(center)
