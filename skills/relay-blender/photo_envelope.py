"""Exterior finishes in the local metric plane of a measured surface.

The original contour is the backing of each closed assembly. Details only
occupy its first few millimetres. No projection map or reference pixels.
"""
import math
from random import Random

import bpy

import materials
import photo_shapes as shapes
import photo_space as space


def _material(kind, color):
    """Weathering in object coordinates, independent of the viewing camera."""
    key = "Envelope." + kind + "." + color[1:].lower()
    existing = bpy.data.materials.get(key)
    if existing and existing.get("relay_photo") == key:
        return existing
    mat = bpy.data.materials.new(key)
    mat["relay_photo"] = key
    mat.use_nodes = True
    node, wire = mat.node_tree.nodes.new, mat.node_tree.links.new
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = .89 if kind == "thatch" else .78
    base = materials._linear(color)
    mat.diffuse_color = (*base,1)
    local = node("ShaderNodeTexCoord").outputs["Object"]

    def noise(coords, scale, detail):
        tex = node("ShaderNodeTexNoise")
        tex.inputs["Scale"].default_value = scale
        tex.inputs["Detail"].default_value = detail
        tex.inputs["Roughness"].default_value = .68
        wire(coords,tex.inputs["Vector"])
        return tex.outputs["Fac"]

    def multiply(left,right):
        blend = node("ShaderNodeVectorMath")
        blend.operation = "MULTIPLY"
        wire(left,blend.inputs[0])
        wire(right,blend.inputs[1])
        return blend.outputs[0]

    def range_map(value,lo,hi):
        ramp = node("ShaderNodeMapRange")
        ramp.inputs[1].default_value = .24
        ramp.inputs[2].default_value = .76
        ramp.inputs[3].default_value = lo
        ramp.inputs[4].default_value = hi
        wire(value,ramp.inputs[0])
        return ramp.outputs[0]

    stain = noise(local,1.7,5)
    if kind=="thatch":
        # The long axis of a sheaf follows the roof slope. Low frequency
        # distortion breaks up the grain without warping the actual rim.
        scale = node("ShaderNodeVectorMath")
        scale.operation = "MULTIPLY"
        wire(local,scale.inputs[0])
        scale.inputs[1].default_value = (109,7,43)
        grain = noise(scale.outputs[0],1.,3.5)
        rough = range_map(grain,.35,1.95)
    else:
        grain = noise(local,48,4)
        rough = range_map(grain,.64,1.39)
    if kind=="brick-field":
        # Distant elevations can contain tens of thousands of bricks. Keep
        # brick scale and relief rather than inflating the modules to fit a cap.
        tex = node("ShaderNodeTexBrick")
        tex.offset = .5
        tex.offset_frequency = 2
        tex.inputs["Scale"].default_value = 1.
        tex.inputs["Brick Width"].default_value = .225
        tex.inputs["Row Height"].default_value = .076
        tex.inputs["Mortar Size"].default_value = .0045
        tex.inputs["Mortar Smooth"].default_value = .46
        tex.inputs["Color1"].default_value = (*[x*.72 for x in base],1)
        tex.inputs["Color2"].default_value = (*[x*1.35 for x in base],1)
        tex.inputs["Mortar"].default_value = (*_mortar(base),1)
        wire(local,tex.inputs["Vector"])
        pigment = tex.outputs["Color"]
        joint = node("ShaderNodeMath")
        joint.operation = "MULTIPLY_ADD"
        wire(tex.outputs["Fac"],joint.inputs[0])
        joint.inputs[1].default_value = -1.6
        wire(grain,joint.inputs[2])
        grain = joint.outputs[0]
    else:
        tint = node("ShaderNodeAttribute")
        tint.attribute_name = "EnvelopeTint"
        pigment = tint.outputs["Color"]
    wire(multiply(pigment,multiply(rough,range_map(stain,.57,1.34))),shader.inputs["Base Color"])
    bump = node("ShaderNodeBump")
    bump.inputs["Strength"].default_value = .53
    bump.inputs["Distance"].default_value = .009 if kind=="thatch" else .005
    wire(grain,bump.inputs["Height"])
    wire(bump.outputs["Normal"],shader.inputs["Normal"])
    return mat


class _Mesh:
    def __init__(self,name,color):
        self.name = name
        self.random = Random(name)
        self.color = color
        self.rgb = materials._linear(color)
        self.clear()

    def clear(self):
        self.verts,self.faces,self.colors = [],[],[]
        self.count = 0

    def shell(self,front,back,tint):
        """Two corresponding rings, front counterclockwise in local XY."""
        i,n = len(self.verts),len(front)
        self.verts.extend(front)
        self.verts.extend(back)
        self.colors.extend([(*tint,1)]*(2*n))
        self.faces.append(tuple(range(i,i+n)))
        self.faces.append(tuple(reversed(range(i+n,i+2*n))))
        for j in range(n):
            a,b = i+j,i+(j+1)%n
            self.faces.append((a,a+n,b+n,b))
        self.count += 1

    def slab(self,ring,front,back,tint):
        self.shell([(x,y,-front) for x,y in ring],[(x,y,-back) for x,y in ring],tint)

    def emit(self,transform,kind):
        label = self.name+"."+kind
        data = bpy.data.meshes.new(label)
        data.from_pydata(self.verts,[],self.faces)
        tint = data.color_attributes.new(name="EnvelopeTint",type="FLOAT_COLOR",domain="POINT")
        tint.data.foreach_set("color",[c for rgba in self.colors for c in rgba])
        data.materials.append(_material(kind,self.color))
        data.update()
        obj = bpy.data.objects.new(label,data)
        obj.matrix_world = transform
        obj["relay_id"],obj["relay_group"] = obj.name,self.name
        obj["photo_kind"],obj["photo_parts"] = kind,self.count
        bpy.context.collection.objects.link(obj)
        return [obj]


def _mortar(base):
    grey = .12+.42*sum(base)/3
    return grey*1.06,grey,grey*.89


def _masonry(mesh,region,t,brick):
    """Running bond for fired brick, unequal split courses for rubble stone."""
    r = mesh.random
    a,b,c,d = region.bounds
    if brick and math.ceil(region.w/.225)*math.ceil(region.h/.076)>720:
        mesh.slab(region.outline,0,t,mesh.rgb)
        return "brick-field"
    joint = min(t*.44,.007 if brick else .016)
    mesh.slab(region.outline,joint,t,_mortar(mesh.rgb))
    w,h = (.225,.076) if brick else (.32,.142)
    factor = max(1.,math.sqrt(region.w*region.h/(w*h*430)),region.w/(w*74),region.h/(h*74)) if not brick else 1.
    pitch = min(w*factor,region.w)
    rows = min(96,max(1,round(region.h/(h*factor))))
    heights = [1. if brick else r.uniform(.62,1.41) for _ in range(rows)]
    scale = region.h/sum(heights)
    gap = min(.009 if brick else .014,scale*.15,pitch*.11)
    y = b
    for i,weight in enumerate(heights):
        top = y+scale*weight
        x = a-pitch*(.5 if i%2 else 0)
        while x<c:
            end = x+pitch*(1. if brick else r.uniform(.52,1.48))
            for block in region.cut(x+gap/2,y+gap/2,end-gap/2,top-gap/2):
                if not brick:
                    block = shapes._chipped(block,r)
                if len(mesh.verts)+len(block)*2>14000:
                    # Preserve the whole surface on pathological concave cuts.
                    mesh.clear()
                    mesh.slab(region.outline,0,t,mesh.rgb)
                    return "brick-field" if brick else "stone"
                gain = r.uniform(.71,1.28) if brick else r.uniform(.63,1.35)
                warm = r.uniform(-.11,.11)
                tint = [max(0.,x*gain*k) for x,k in zip(mesh.rgb,(1+warm,1,1-warm))]
                inset = joint*r.uniform(.02,.42)
                mesh.slab(block,inset,joint,tint)
            x = end
        y = top
    return "brick" if brick else "stone"


def _nearer(ring,point,other):
    """Clip to the side of the perpendicular bisector containing point."""
    dx,dy = other[0]-point[0],other[1]-point[1]
    mx,my = (other[0]+point[0])*.5,(other[1]+point[1])*.5
    distances = [(u-mx)*dx+(v-my)*dy for u,v in ring]
    out = []
    for i,b in enumerate(ring):
        x,y = distances[i-1],distances[i]
        if x*y<0:out.append(shapes._lerp(ring[i-1],b,x/(x-y)))
        if y<=0:out.append(b)
    return out


def _cobble(mesh,region,t):
    """Irregular stone crowns on a continuous, shallow gravel bed."""
    a,b,c,d = region.bounds
    r = mesh.random
    bed = min(.009,t*.62)
    mesh.slab(region.outline,bed,t,[v*.53 for v in mesh.rgb])
    pitch = max(.097,math.sqrt(region.w*region.h/465),region.w/75,region.h/75)
    cols,rows = math.ceil(region.w/pitch),math.ceil(region.h/pitch)
    sites = {(i,j):(a+pitch*(i+.22+.49*(j%2)+r.uniform(-.31,.31)),
                    b+pitch*(j+.5+r.uniform(-.36,.36)))
             for i in range(-1,cols+1) for j in range(-1,rows+1)}
    for (i,j),point in sites.items():
        x,y = point
        neighbors = [sites[k] for u in range(i-2,i+3) for v in range(j-2,j+3)
                     if (k:=(u,v)) in sites and k!=(i,j)]
        for cell in region.cut(x-pitch,y-pitch,x+pitch,y+pitch):
            # A concave cut cannot be inset around a single centre safely.
            if any(shapes._turn(cell[k-2],cell[k-1],p)<-1e-8 for k,p in enumerate(cell)):
                continue
            for other in neighbors:
                cell = _nearer(cell,point,other)
                if len(cell)<3:break
            cell = shapes._clean(cell)
            if not cell or shapes._area(cell)<.024*pitch*pitch:continue
            if len(mesh.verts)+len(cell)*2>14000:return "cobble"
            center = tuple(sum(axis)/len(cell) for axis in zip(*cell))
            crown = r.uniform(.63,.89)
            edge = r.uniform(.91,.995)
            z = -bed*r.uniform(.02,.34)
            upper = [(*shapes._lerp(center,p,crown),z) for p in cell]
            lower = [(*shapes._lerp(center,p,edge),-bed) for p in cell]
            warmth = r.uniform(-.21,.26)
            gain = r.uniform(.52,1.52)
            tint = [v*gain*k for v,k in zip(mesh.rgb,(1+warmth,1,1-warmth))]
            mesh.shell(upper,lower,tint)
    return "cobble"


def _thatch(mesh,region,t):
    """Tapered reed bundles accent the eave and add parallax to the coat."""
    a,b,c,d = region.bounds
    r = mesh.random
    depth = min(.034,t*.42)
    mesh.slab(region.outline,depth,t,mesh.rgb)
    rim = region.outline
    edges = list(zip(rim,rim[1:]+rim[:1]))
    count = min(2100,max(8,round(region.w*(166+region.h*64))))
    radius = min(.0043,region.w*.0025,region.h*.008)
    for j in range(count):
        x = a+(j+r.random())*region.w/count
        width = r.uniform(.38,1.09)*radius
        # Skip vertex crossings. The same edges then delimit a connected
        # interval on both sides of this stalk, even through a roof notch.
        if any(abs(x-u)<=width for u,v in rim):continue
        cuts = []
        for (u,v),(s,q) in edges:
            if min(u,s)<x<max(u,s):
                slope = (q-v)/(s-u)
                cuts.append((v+(x-u)*slope,abs(slope)*width))
        cuts.sort()
        if len(cuts)<2:continue
        i = r.randrange(len(cuts)//2)*2
        lower = cuts[i][0]+cuts[i][1]
        upper = cuts[i+1][0]-cuts[i+1][1]
        if upper-lower<.012:continue
        fringe = j%3==0
        # A scalloped, densely bound lower edge tapers towards the outer
        # cut. Keep exposed ends behind the specified front of the roof.
        end = .016+.012*math.sin(13*x)+r.random()*.018 if fringe else r.random()*(upper-lower)
        low = lower+min(end,.92*(upper-lower))
        high = min(upper,low+r.uniform(.09,.42))
        half = width*r.uniform(.22,.62)
        z = -depth*r.uniform(.03,.26 if fringe else .78)
        # Tip and root run across the slope. The triangular section catches
        # the sky on one side and darkens the opposite side.
        tip = [(x+half,low,z),(x-half,low,z),(x,low,z-min(depth*.18,width))]
        root = [(x+width,high,-depth),(x-width,high,-depth),(x,high,-depth*1.06)]
        gain = r.uniform(.35,1.88)*(1.22 if fringe else 1.)
        mesh.shell(tip,root,[v*gain for v in mesh.rgb])
    return "thatch"


def build(name, points, color, size, options, spec):
    """Build a bounded editable mesh using the requested face and thickness."""
    if not isinstance(name,str) or not name.strip() or not name.isprintable() or len(name.encode())>160:
        raise ValueError("Invalid exterior surface name")
    space.color(color)
    space.num(size,.002,8)
    if not isinstance(options,dict) or not isinstance(spec,dict):
        raise ValueError("Invalid exterior settings")
    kind = spec.get("finish")
    if kind not in ("thatch","stone","brick","cobble"):raise ValueError("Invalid exterior material")
    transform,rim = shapes._plane(points,"horizontal")
    region = shapes._Region(rim)
    mesh = _Mesh(name,color)
    if kind=="thatch":
        finish = _thatch(mesh,region,size)
    elif kind=="cobble":
        finish = _cobble(mesh,region,size)
    else:
        finish = _masonry(mesh,region,size,kind=="brick")
    return mesh.emit(transform,finish)
