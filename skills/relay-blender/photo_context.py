"""Bounded procedural props, one editable mesh per call. No external data or scene reset.

build(kind, name, center, size, color, options) uses metres and a centre pivot.
X spans the view, +Y recedes, +Z is up. Count controls lawn tufts, bush stems
or rocks within a single volume. Camera-facing furniture looks towards -Y.
Tree foliage needs leafy=True. canopy=True is for cropped, overhanging crowns.
For bushes, flowering=True adds blossoms to the outermost twigs.
"""
from math import cos, sin, tau, sqrt, isfinite
from random import Random
import re

import bpy
from mathutils import Vector


_Z = Vector((0, 0, 1))


def _radial(angle):
    return Vector((cos(angle), sin(angle), 0))


def _material(hex_color, gain, roughness, metal, plant=None):
    key = f"Relay.Prop.{hex_color[1:]}.{gain}.{roughness}.{metal}"
    if plant:
        key += "."+plant
    material = bpy.data.materials.get(key)
    if material and material.get("relay_prop"):
        return material
    m = bpy.data.materials.new(key)
    m["relay_prop"] = True
    rgb = [int(hex_color[i:i+2], 16)/255 for i in (1, 3, 5)]
    linear = [c/12.92 if c <= .04045 else ((c+.055)/1.055)**2.4 for c in rgb]
    rgba = (*[min(1., c*gain) for c in linear], 1.)
    m.diffuse_color = rgba
    m.use_nodes = True
    shader = m.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = rgba
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = metal
    if plant:
        m["relay_foliage"] = plant
        shader.inputs["Specular IOR Level"].default_value = .22
        shader.inputs["Sheen Weight"].default_value = .045
        # Object space keeps turf and leaves attached to the mesh in orbit views.
        n = m.node_tree.nodes
        link = m.node_tree.links.new
        coord = n.new("ShaderNodeTexCoord")
        noise = n.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 1.8 if plant=="Turf" else 6.
        noise.inputs["Detail"].default_value = 5.
        noise.inputs["Roughness"].default_value = .7
        link(coord.outputs["Object"],noise.inputs["Vector"])
        ramp = n.new("ShaderNodeValToRGB")
        for stop,pos,level in zip(ramp.color_ramp.elements,(.26,.74),(.58,1.52)):
            stop.position = pos
            stop.color = (*[min(1.,level*v) for v in rgba[:3]],1.)
        link(noise.outputs["Fac"],ramp.inputs["Fac"])
        link(ramp.outputs["Color"],shader.inputs["Base Color"])
        if plant=="Turf":
            bump = n.new("ShaderNodeBump")
            bump.inputs["Strength"].default_value = .34
            bump.inputs["Distance"].default_value = .018
            link(noise.outputs["Fac"],bump.inputs["Height"])
            link(bump.outputs["Normal"],shader.inputs["Normal"])
    return m


class _Mesh:
    """Collect all parts in memory. Fit the completed silhouette once, including thin extremities."""
    def __init__(self, name, color):
        self.rng = Random(name)
        self.color = color
        self.verts, self.faces, self.ids, self.smooth = [], [], [], []
        self.slots = {}

    def shade(self, gain=1., color=None, rough=.71, metal=0.):
        key = (color or self.color, gain, rough, metal)
        return self.slots.setdefault(key, len(self.slots))

    def foliage(self, color=None):
        red,green,blue = (int((color or self.color)[i:i+2],16) for i in (1,3,5))
        slots = []
        for i,k in enumerate((.52,.72,.95,1.14,1.47,1.86)):
            # New growth tends towards a warmer yellow-green.
            tint = "#"+"".join(f"{min(255,round(value)):02x}" for value in
                              (red*(.84+.07*i),green,blue*(1.12-.062*i)))
            key = (tint,k,.69,0.,"Leaf")
            slots.append(self.slots.setdefault(key,len(self.slots)))
        return slots

    def face(self, indices, shade, smooth=False):
        self.faces.append(indices)
        self.ids.append(shade)
        self.smooth.append(smooth)

    def skin(self, start, sides, rows, shade, smooth=False, caps=True):
        if caps:
            self.face(tuple(range(start+sides-1, start-1, -1)), shade)
        for i in range(rows-1):
            j = start+i*sides
            for k in range(sides):
                a, b = j+k, j+(k+1)%sides
                self.face((a, b, b+sides, a+sides), shade, smooth)
        if caps:
            end = start+(rows-1)*sides
            self.face(tuple(range(end, end+sides)), shade)

    def tube(self, points, radii, shade, sides=5, caps=False):
        points = [Vector(p) for p in points]
        v = (points[-1]-points[0]).normalized()
        u = v.orthogonal().normalized()
        w = v.cross(u)
        ring = [u*cos(i*tau/sides)+w*sin(i*tau/sides) for i in range(sides)]
        start = len(self.verts)
        for p, r in zip(points, radii):
            self.verts.extend(p+d*r for d in ring)
        self.skin(start, sides, len(points), shade, True, caps)

    def plank(self, a, b, width, thickness, shade):
        """Long bevelled timber or trim. Local width is horizontal, perpendicular to the span."""
        a, b = Vector(a), Vector(b)
        v = (b-a).normalized()
        u = _Z.cross(v).normalized() if abs(v.z) < .9999 else Vector((1, 0, 0))
        w = v.cross(u)
        x, y = width/2, thickness/2
        k = min(x, y)*.22
        corners = [(x-k,y),(-x+k,y),(-x,y-k),(-x,-y+k),(-x+k,-y),(x-k,-y),(x,-y+k),(x,y-k)]
        start = len(self.verts)
        self.verts.extend(p+u*dx+w*dy for p in (a,b) for dx,dy in corners)
        self.skin(start, 8, 2, shade)

    def finish(self, name, center, size):
        lo = [min(v[i] for v in self.verts) for i in range(3)]
        hi = [max(v[i] for v in self.verts) for i in range(3)]
        mx,my,mz = [(a+b)*.5 for a,b in zip(lo,hi)]
        sx,sy,sz = [s/(b-a) for s,a,b in zip(size,lo,hi)]
        points = [((x-mx)*sx, (y-my)*sy, (z-mz)*sz) for x,y,z in self.verts]
        data = bpy.data.meshes.new(name)
        data.from_pydata(points, [], self.faces)
        for key in self.slots:
            data.materials.append(_material(*key))
        data.polygons.foreach_set("material_index", self.ids)
        data.polygons.foreach_set("use_smooth", self.smooth)
        data.update()
        obj = bpy.data.objects.new(name, data)
        obj.location = center
        bpy.context.collection.objects.link(obj)
        return obj


def _leaf(m, stem, direction, length, width, shade):
    """Bent blade with a central crease and asymmetrically twisted sides."""
    r = m.rng.uniform
    axis = direction.normalized()
    lateral = _Z.cross(axis).normalized()
    up = axis.cross(lateral)
    side = (lateral+up*r(-.85,.85)).normalized()*(length*width)
    bend = up*(length*r(.055,.15))
    span = axis*length
    a = stem+span*.31+bend*.42
    b = stem+span*.68+bend*.29
    ridge = stem+span*.51+bend
    tip = stem+span-up*(length*r(.015,.24))
    j = len(m.verts)
    m.verts.extend((stem,a-side,b-side*.72,tip,b+side*.83,a+side*.95,ridge))
    for i in range(6):
        m.face((j+i,j+(i+1)%6,j+6),shade)


def _twig(m, base, tip, angle, bark, tones, scale, light, density):
    r = m.rng.uniform
    m.tube((base,tip),(.024*scale,.007*scale),bark,3)
    for k in range(density):
        f = (k+r(.25,.95))/density
        outward = _radial(angle+2.4*k+r(-.32,.32))
        direction = outward+_Z*r(-.68,.7)
        tone = tones[min(5,light+int(f*1.65)+m.rng.randrange(3))]
        _leaf(m,base.lerp(tip,f),direction,scale*r(.57,1.08),r(.18,.31),tone)


def _crown(m, cropped):
    """Outer shoots share branch junctions so the crown reads from the sides too."""
    r = m.rng.uniform
    bark = m.shade(.87,"#5d4630")
    twig = m.shade(.92,"#574835")
    tones = m.foliage()
    if cropped:
        # A visible branch segment does not imply a trunk rooted in midair.
        spine = [Vector((i*.109-.49,.11*sin(i*.43),.47+.14*cos(i*.65))) for i in range(10)]
    else:
        spine = [Vector((.037*sin(i*.7),.032*cos(i*.6),.105*i)) for i in range(10)]
    m.tube(spine,[.043*(1-i/10)**1.31+.001 for i in range(10)],bark,8,True)
    for i in range(16):
        tier = i//2
        angle = i*2.4+r(-.4,.4)
        if cropped:
            root = spine[tier+1]
            angle = (1 if i%2 else -1)*r(.74,2.38)
            reach,lift = r(.17,.33),r(-.26,.25)
        else:
            root = spine[tier+2]
            reach = r(.30,.46)*(1-(tier/8)**2*.81)
            lift = r(.08,.27)*(1-.065*tier)
        axis = _radial(angle)
        joint = root+axis*reach+_Z*lift
        elbow = root.lerp(joint,.56)+_Z.cross(axis)*r(-.052,.052)+_Z*r(-.03,.067)
        m.tube((root,elbow,joint),(.016,.01,.004),bark,5)
        for j in range(5):
            start = elbow.lerp(joint,(j+1)/5)
            heading = angle+(1 if j%2 else -1)*r(.48,1.93)
            end = start+_radial(heading)*r(.075,.164)+_Z*r(-.055,.129)
            m.tube((start,end),(.005,.0015),twig,4)
            for k in range(5):
                turn = heading+k*2.4
                origin = start.lerp(end,.36+.16*k)
                tip = origin+_radial(turn)*r(.05,.134)+_Z*r(-.106,.094)
                _twig(m,origin,tip,turn,twig,tones,.087,1+int(tip.z>.71),10)


def _spray(m, a, b, lateral, shade):
    """Folded, serrated fans represent short evergreen shoots with visible gaps between tips."""
    v = b-a
    j = len(m.verts)
    mid = a+v*.49+_Z*(v.length*.06)
    m.verts.extend((a, mid, b))
    for sign in (-1, 1):
        wing = lateral*(sign*v.length*m.rng.uniform(.23,.36))
        k = len(m.verts)
        m.verts.extend((a+v*.35+wing, a+v*.38+wing*.44, a+v*.73+wing*.91, a+v*.74+wing*.34))
        for tri in ((j,k,j+1),(k,k+1,j+1),(k+1,k+2,j+1),(k+2,k+3,j+1),(k+3,j+2,j+1)):
            m.face(tri if sign<0 else tri[::-1], shade)


def _spruce(m):
    r = m.rng.uniform
    bark = m.shade(1, "#513c2b")
    greens = m.foliage()
    spine = [Vector((.008*sin(i*.32), .007*sin(i*.67), i/18)) for i in range(19)]
    m.tube(spine, [.019*(1-i/19)**1.35+.0007 for i in range(19)], bark, 8, True)
    phase = r(0,tau)
    for i in range(2,18):
        t = i/18
        count = m.rng.randint(7,8)
        phase += r(1.0,2.4)
        for j in range(count):
            if m.rng.random()<.045:
                continue
            d = _radial(phase+(j+r(-.31,.31))*tau/count)
            side = _Z.cross(d)
            root = spine[i]+_Z*r(-.016,.016)
            length = (.011+.307*(1-t)**.81)*r(.74,1.14)
            drop = r(.05,.30)*(1-t)
            sweep = r(-.19,.19)
            def along(f):
                rise = .13*f*f*f + (.16*t-drop)*f - .105*sin(f*3.14)
                return root+length*(d*f+side*(sweep*f*f)+_Z*rise)
            branch = [along(f) for f in (0,.29,.61,.83,1)]
            m.tube(branch, [length*k for k in (.022,.017,.011,.006,.003)], bark, 4)
            for k in range(11):
                f = (k+r(1.6,2.3))/13
                anchor = along(f)
                turn = side if k%2 else -side
                span = length*(.51-.27*f)*r(.78,1.22)
                shoot = anchor+span*(d*.67+turn*.72+_Z*r(-.91,.37))
                tone = greens[int(f*2)+m.rng.randrange(3)]
                _spray(m, anchor, shoot, (d-turn).normalized(), tone)
                if k%2 == 0:
                    _spray(m, anchor, anchor+span*(d+r(.36,.84)*_Z), side, greens[m.rng.randrange(1,5)])
                else:
                    mid = anchor.lerp(shoot,.53)
                    droop = mid+span*(d*.33+turn*.22-_Z*r(.5,.94))
                    _spray(m, mid, droop, side, greens[m.rng.randrange(3)])
            _spray(m, branch[-3], branch[-1]+d*(length*.16), side, greens[m.rng.choice((3,4,5))])
    for i in range(8):
        d = _radial(i*2.39)
        _spray(m, spine[-2], spine[-1]+d*r(.004,.026)-_Z*r(.0,.026), _Z.cross(d), greens[3])


def _tree(m):
    r = m.rng.uniform
    bark = m.shade()
    twigs = m.shade(.74)
    stem = [Vector((.023*sin(i*.89),.019*cos(i),i*.107)) for i in range(9)]
    m.tube(stem,[.038,.031,.026,.022,.017,.013,.010,.007,.004],bark,9,True)

    def fork(root, angle, reach, lift, radius, depth):
        d = _radial(angle)
        side = _Z.cross(d)
        bend = side*r(-.21,.21)
        knee = root+reach*(d*.46+bend)+_Z*(lift*r(.29,.64))
        tip = root+reach*(d+bend*.57)+_Z*lift
        m.tube((root,knee,tip),(radius,radius*.72,radius*.4), bark if depth else twigs, 5 if depth>1 else 3)
        if depth:
            for n in (-1,1):
                fork(tip, angle+n*r(.31,1.21), reach*r(.53,.83), lift*r(.48,.83), radius*.54, depth-1)
            if depth>1:
                fork(knee, angle+r(1.38,4.55), reach*r(.35,.68), lift*r(.56,.78), radius*.46, depth-1)
        else:
            for n in (-1,1):
                end = tip+_radial(angle+n*r(.45,1.44))*reach*.59+_Z*r(.017,.051)
                m.tube((tip,end),(radius*.46,radius*.10),twigs,3)

    for i in range(14):
        tier = 2+i//2
        root = stem[tier]
        fork(root, i*2.40+r(-.34,.34), (.235-.021*tier)*r(.64,1.23),
             (.31-root.z*.295)*r(.65,1.15), .012*(1-root.z*.75), 3 if tier<=6 else 2)


def _bush(m, count, flowering):
    r = m.rng.uniform
    bark = m.shade(1, "#644a36")
    red,green,blue = (int(m.color[i:i+2],16) for i in (1,3,5))
    petal_color = flowering and (red>green*1.08 or blue>green*1.1 or min(red,green,blue)>165)
    greens = m.foliage("#537439" if petal_color else None)
    if flowering:
        petals = [m.shade(k,m.color if petal_color else "#f5e3d6",.63) for k in (.88,1.16,1.48)]
        pollen = m.shade(.93,"#eeae47",.75)
    for i in range(count):
        angle = i*2.4+r(-.42,.42)
        d = _radial(angle)
        base = d*r(0,.15)
        radius = r(.15,.55)
        end = base+d*radius+_Z*(r(.85,1.23)-radius*.73)
        elbow = base.lerp(end,.53)-d*r(.035,.122)
        m.tube((base,elbow,end),(.013,.007,.002),bark)
        for j in range(7):
            a = (base.lerp(elbow,.34+j*.22) if j<3 else elbow.lerp(end,(j-3)/3))
            turn = angle+j*2.39+r(-.38,.38)
            b = a+_radial(turn)*r(.14,.31)+_Z*r(-.022,.24)
            _twig(m,a,b,turn,bark,greens,.144,int(j>=2)+int(j>=5),14)
            if flowering and j>=3 and m.rng.random()<.78:
                axis = (_radial(turn)+_Z*r(.31,1.65)).normalized()
                side = _Z.cross(axis).normalized()
                cross = axis.cross(side)
                reach = r(.047,.094)
                for k in range(9):
                    theta = k*tau/6 if k<6 else k*tau/3+.26
                    petal = side*cos(theta)+cross*sin(theta)+axis*(.27 if k<6 else 1.1)
                    _leaf(m,b,petal,reach*(1 if k<6 else .56),.48,m.rng.choice(petals))
                m.tube((b,b+axis*(reach*.38)),(.24*reach,.15*reach),pollen,6,True)


def _rock(m, count):
    r = m.rng.uniform
    tones = [m.shade(k,rough=.89) for k in (.71,.9,1,1.24)]
    for i in range(count):
        center = _radial(i*2.4)*sqrt(i/max(1,count-1))
        radius = r(.36,.65)/sqrt(count*.16)
        high = radius*r(.53,1.34)
        tilt = _radial(r(0,tau))
        idx = len(m.verts)
        n = m.rng.randint(8,12)
        for z,scale in ((0,.84),(.37,1),(.82,.83),(1,.58)):
            for j in range(n):
                unit = _radial((j+r(-.19,.19))*tau/n)
                pos = center+unit*(radius*scale*r(.83,1.13))+tilt*(radius*z*.18)
                pos.z = high*z*(1+r(-.063,.063)+tilt.dot(unit)*.11)
                m.verts.append(pos)
        m.skin(idx,n,4,m.rng.choice(tones))


def _lawn(m, count, size):
    w,d,h = size
    r = m.rng.uniform
    root = m.slots.setdefault((m.color,.68,.86,0.,"Turf"),len(m.slots))
    tips = m.foliage()
    m.verts.extend(((0,0,0),(w,0,0),(w,d,0),(0,d,0)))
    m.face((0,1,2,3),root)
    for _ in range(count):
        x,y = r(0,w),r(0,d)
        patch = .5+.25*sin(2.1*x+y)+.25*sin(x-4.1*y)
        gust = .16*sin(x*5+y*3)+.23
        phase = r(0,tau)
        for j in range(4):
            angle = phase+j*2.4+r(-.23,.23)
            u,v = cos(angle),sin(angle)
            length = h*r(.4,1)*(.68+.32*patch)
            a,b = x+u*length*.14,y+v*length*.14
            dx,dy = (gust+u*.36)*length,v*.39*length
            width = min(h*.058,w*.023,d*.023)*r(.44,1)
            x1,y1 = v*width,-u*width
            k = len(m.verts)
            m.verts.extend(((a-x1,b-y1,0),(a+x1,b+y1,0),
                            (a+.24*dx+x1*.55,b+.24*dy+y1*.55,length*.62),
                            (a+.24*dx-x1*.55,b+.24*dy-y1*.55,length*.62),
                            (a+dx,b+dy,length)))
            tone = int(patch*1.7)+m.rng.randrange(3)
            m.face((k,k+1,k+2,k+3),tips[tone])
            m.face((k+3,k+2,k+4),tips[tone+m.rng.randint(1,2)])

def _furniture(m, bench):
    planks = [m.shade(k) for k in (.88,1.10,1,.95)]
    frame = m.shade(.71)
    metal = m.shade(1, "#45484a", .35, .63)
    boards, step, top = (3,.15,.44) if bench else (5,.175,.734)
    d = boards*step/2
    for i in range(boards):
        y = (i-(boards-1)*.5)*step
        m.plank((-.92,y,top),(.92,y,top),step-.005,.048,planks[i%4])
    for sign in (-1,1):
        x = sign*.69
        m.plank((x,-d,top-.062),(x,d,top-.062),.1,.08,frame)
        m.plank((x,-d*.78,.15),(x,d*.78,.15),.067,.073,frame)
        for side in (-1,1):
            m.plank((x,d*.87*side,0),(x,d*.62*side,top-.079),.078,.084,frame)
            for z in (.15,top-.06):
                y = d*.71*side
                m.tube(((x,y,z),(x+sign*.055,y,z)),(.014,.014),metal,6,True)
        if bench:
            m.plank((x,d*.78,.35),(x,d+.084,.89),.061,.071,frame)
        else:
            m.plank((x,0,.151),(x*.51,0,top-.04),.064,.066,frame)
    m.plank((-.72,0,.146),(.72,0,.146),.078,.077,frame)
    if bench:
        for i in range(3):
            y,z = d-.024+.028*i,.582+.117*i
            m.plank((-.92,y,z),(.92,y,z),.039,.109,planks[i])
            for x in (-.69,.69):
                m.tube(((x,y-.024,z),(x,y+.025,z)),(.009,.009),metal,8,True)


def _car(m):
    paint = m.shade(1,rough=.30,metal=.12)
    tyre = m.shade(1,"#18191d",.86)
    frame = m.shade(1,"#262830",.39)
    glass = m.shade(1,"#233247",.18,.36)
    alloy = m.shade(1,"#888b91",.3,.73)
    stop = m.shade(1,"#af2934",.23,.12)
    lens = m.shade(1,"#e9edf4",.24,.23)
    # Half widths and heights at sill, belt and roof, with cutouts around both axles.
    stations = [(-2.10,.74,.83,.68,.94),(-1.91,.85,.87,.689,1.04),(-1.65,.90,.899,.66,1.25),
                (-1.30,.906,.91,.65,1.404),(-.91,.901,.91,.649,1.484),(-.29,.89,.904,.654,1.508),
                (.26,.90,.89,.658,1.48),(.49,.90,.89,.66,1.42),(.91,.91,.88,.707,1.095),
                (1.13,.91,.864,.779,.971),(1.60,.91,.802,.77,.893),(1.95,.832,.749,.74,.819),
                (2.12,.675,.66,.59,.719)]
    axles = (-1.282,1.314)
    xs = {s[0] for s in stations} | {-.45,-.37,.154,.228}
    for center in axles:
        xs.update(center+.388*cos(t*tau/32) for t in range(17))
        xs.update((center-.401,center+.401))
    last = None
    for x in sorted(xs):
        a,b = next((a,b) for a,b in zip(stations,stations[1:]) if x<=b[0])
        f = (x-a[0])/(b[0]-a[0])
        width, belt, roof, h = [left+(right-left)*f for left,right in zip(a[1:],b[1:])]
        dx = min(abs(x-center) for center in axles)
        z = .338+sqrt(max(0,.388**2-dx**2)) if dx<=.389 else .178
        half = [(0,h),(.79*roof,h-.013),(roof,h-.042),
                (width-.101,belt+.054),(width-.045,belt+.021),
                (width,belt-.023),(width-.028,.7*z+.3*belt),(width-.018,z),
                (width-.22,z),(0,z)]
        ring = half+[(-y,v) for y,v in reversed(half[1:-1])]
        n,j = len(ring),len(m.verts)
        m.verts.extend((x,y,v) for y,v in ring)
        if last is None:
            m.face(tuple(range(n)),paint)
        else:
            mid = (x+last)/2
            for i in range(n):
                u,v = j+i,j+(i+1)%n
                strip = min(i,n-i-1)
                tone = paint
                if strip<=1 and (-1.91<mid<-1.30 or .49<mid<1.13):
                    tone = glass
                if strip in (2,3) and -1.65<mid<.91:
                    tone = frame if strip==3 or -.45<mid<-.37 or .154<mid<.228 else glass
                if strip>6:
                    tone = frame
                m.face((u-n,u,v,v-n),tone,True)
        last=x
    m.face(tuple(reversed(range(j,j+n))),paint)
    for x,sign in ((-2.084,-1),(2.087,1)):
        m.plank((x,-.747,.409),(x,.747,.409),.165,.192,paint)
        m.plank((x,-.736,.24),(x,.736,.24),.135,.098,frame)
        m.plank((x+sign*.082,-.326,.433),(x+sign*.082,.326,.433),.025,.132,alloy)
    for side in (-1,1):
        m.plank((-2.107,side*.37,.733),(-2.104,side*.774,.733),.065,.104,stop)
        m.plank((-2.105,side*.741,.733),(-1.76,side*.884,.718),.071,.103,stop)
        m.plank((2.12,side*.385,.627),(2.036,side*.767,.669),.069,.104,lens)
        m.plank((2.028,side*.762,.669),(1.896,side*.877,.704),.052,.101,lens)
        m.plank((-.843,side*.865,.192),(.879,side*.865,.192),.082,.071,frame)
        for x in (-.68,.349):
            m.plank((x-.08,.899*side,.794),(x+.08,.899*side,.794),.018,.025,alloy)
        m.plank((.746,side*.77,.948),(.781,side*.94,1.005),.054,.049,frame)
        m.plank((.754,side*.911,1.013),(.788,side*1.066,1.013),.127,.083,paint)
        for x in axles:
            def hub(y, radius=0, angle=0):
                return (x+radius*cos(angle),side*y,.34+radius*sin(angle))
            m.tube([hub(y) for y in (.63,.683,.839,.877,.887)],(.298,.34,.34,.302,.231),tyre,24,True)
            m.tube((hub(.885),hub(.9)),(.23,.229),alloy,24,True)
            m.tube((hub(.899),hub(.902)),(.206,.206),frame,24,True)
            for k in range(8):
                m.tube((hub(.908),hub(.908,.211,k*tau/8)),(.027,.011),alloy,5)
            m.tube((hub(.903),hub(.932)),(.055,.055),alloy,10,True)


_KINDS = ("spruce","tree","bush","car","table","bench","rock","lawn")


def build(kind, name, center, size, color, options=None):
    """Build and return one local-space Blender mesh with the requested world-space bounds."""
    if kind not in _KINDS:
        raise ValueError("Unsupported outdoor asset")
    if not isinstance(name,str) or not name.isprintable() or not name.strip() or len(name.encode("utf8"))>63:
        raise ValueError("Use a printable Blender object name up to 63 UTF-8 bytes")
    if not isinstance(color,str) or not re.fullmatch("#[0-9a-fA-F]{6}",color):
        raise ValueError("Expected sRGB #rrggbb")
    for xyz,low,high in ((center,-1e5,1e5),(size,.0001,1000)):
        if not isinstance(xyz,(tuple,list,Vector)) or len(xyz)!=3 or not all(
                type(x) in (float,int) and low<=x<=high and isfinite(x) for x in xyz):
            raise ValueError("Expected a finite centre and positive metric dimensions")
    if options is None:
        options = {}
    if not isinstance(options,dict):
        raise ValueError("Expected an options object")
    count = options.get("count")
    if count is not None and (type(count) is not int or count < 1):
        raise ValueError("Expected a positive integer count")
    m = _Mesh(name,color.lower())
    if kind=="spruce":
        _spruce(m)
    elif kind=="tree":
        if options.get("leafy") is True:
            _crown(m,options.get("canopy") is True)
        else:
            _tree(m)
    elif kind=="bush":
        _bush(m,min(count or 14,24),options.get("flowering") is True)
    elif kind=="rock":
        _rock(m,min(count or 1,96))
    elif kind=="lawn":
        _lawn(m,min(count or max(240,round(size[0]*size[1]*250)),2200),size)
    elif kind=="car":
        _car(m)
    else:
        _furniture(m,kind=="bench")
    obj = m.finish(name,center,size)
    obj["relay_kind"] = kind
    obj["relay_id"] = name
    return obj
