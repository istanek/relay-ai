"""Editable interior props for a photo draft. Each mesh fits its requested world XYZ bounds.
Facing selects the visible side, not a permutation of the world dimensions.
"""
from math import cos, sin, tau, pi, isfinite
import re
import bpy
from mathutils import Vector
from photo_context import _Mesh, _Z, _radial

KINDS = {"drape", "art", "pendant", "sconce", "floor_lamp", "vase", "rug", "wreath"}


def _material(hex_color, gain, finish, glow):
    key = f"Relay.Decor.{hex_color[1:]}.{gain}.{finish}.{glow}"
    mat = bpy.data.materials.get(key)
    if mat and mat.get("relay_decor"):
        return mat
    mat = bpy.data.materials.new(key)
    mat["relay_decor"] = True
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    wire = mat.node_tree.links.new
    shader = nodes.get("Principled BSDF")
    rgb = [int(hex_color[i:i+2],16)/255 for i in (1,3,5)]
    rgba = (*[min(1, gain*(v/12.92 if v <= .04045 else ((v+.055)/1.055)**2.4)) for v in rgb],1)
    mat.diffuse_color = rgba
    shader.inputs["Base Color"].default_value = rgba
    shader.inputs["Roughness"].default_value = {"metal":.28, "glaze":.23, "cloth":.88}.get(finish,.65)
    if finish == "metal":
        shader.inputs["Metallic"].default_value = .86
    if finish == "glaze":
        shader.inputs["Coat Weight"].default_value = .32
    if glow:
        shader.inputs["Emission Color"].default_value = (1,.56,.25,1)
        shader.inputs["Emission Strength"].default_value = glow
    if finish in ("cloth", "glaze", "paper"):
        cloth = finish == "cloth"
        if cloth:
            shader.inputs["Sheen Weight"].default_value = .32
        coord = nodes.new("ShaderNodeTexCoord")
        noise = nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 380 if cloth else 140
        noise.inputs["Detail"].default_value = 3
        wire(coord.outputs["Object"], noise.inputs["Vector"])
        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = .28 if cloth else .11
        bump.inputs["Distance"].default_value = .00095 if cloth else .0003
        wire(noise.outputs["Fac"], bump.inputs["Height"])
        wire(bump.outputs["Normal"], shader.inputs["Normal"])
    return mat


class _Decor(_Mesh):
    def __init__(self, name, color, options):
        super().__init__(name,color)
        self.accent = options.get("accent", "#c79a5a")
        self.lights = []

    def paint(self, color=None, gain=1, finish="matte", glow=0):
        key = (color or self.color, gain, finish, glow)
        return self.slots.setdefault(key, len(self.slots))

    def patch(self, points, shade):
        start = len(self.verts)
        self.verts.extend(points)
        self.face(tuple(range(start, len(self.verts))), shade)

    def lathe(self, x, y, profile, shade, sides=32, flutes=0, caps=True):
        """Profile travels up the outer wall, optionally curling back inside the rim."""
        start = len(self.verts)
        for z,r in profile:
            for j in range(sides):
                a = j*tau/sides
                radius = r*(1+.024*cos(a*flutes)) if flutes else r
                self.verts.append((x+radius*cos(a), y+radius*sin(a), z))
        self.skin(start, sides, len(profile), shade, True, caps)

    def bend(self, path, radius, shade, sides=10, closed=False):
        """Round section swept along a path in a YZ plane, including sharp elbows."""
        start = len(self.verts)
        path = [Vector(p) for p in path]
        for i,p in enumerate(path):
            before = path[i-1] if i or closed else p
            after = path[(i+1)%len(path)] if i+1<len(path) or closed else p
            tangent = ((p-before).normalized()+(after-p).normalized()).normalized()
            normal = tangent.cross(Vector((1,0,0)))
            for j in range(sides):
                angle = tau*j/sides
                self.verts.append(p+(Vector((cos(angle),0,0))+normal*sin(angle))*radius)
        self.skin(start, sides, len(path), shade, True, not closed)
        if closed:
            end = len(self.verts)-sides
            for j in range(sides):
                k = (j+1)%sides
                self.face((end+j,end+k,start+k,start+j), shade, True)

    def finish(self, name, center, size, facing):
        def rotate(x,y,z):
            if facing == "away": return (-x,-y,z)
            if facing == "left": return (y,-x,z)
            if facing == "right": return (-y,x,z)
            return (x,y,z)
        verts = [rotate(*v) for v in self.verts]
        bounds = [(min(axis),max(axis)) for axis in zip(*verts)]
        mid = Vector([(a+b)/2 for a,b in bounds])
        scale = Vector([s/(b-a) for s,(a,b) in zip(size,bounds)])
        def local(v):
            return (Vector(v)-mid)*scale
        data = bpy.data.meshes.new(name)
        data.from_pydata([local(v) for v in verts], [], self.faces)
        for key in self.slots:
            data.materials.append(_material(*key))
        data.polygons.foreach_set("material_index", self.ids)
        data.polygons.foreach_set("use_smooth", self.smooth)
        data.update()
        obj = bpy.data.objects.new(name, data)
        obj.location = center
        bpy.context.collection.objects.link(obj)
        for pos, watts, radius, *axis in self.lights:
            light = bpy.data.lights.new(name+".Light", "SPOT" if axis else "POINT")
            light.color = (1,.58,.30)
            light.energy = watts
            light.shadow_soft_size = max(.002, min(.25, min(scale.x,scale.y)*radius))
            source = bpy.data.objects.new(light.name, light)
            if axis:
                light.spot_size = 1.94
                light.spot_blend = .62
                source.rotation_euler.x = pi if axis[0] > 0 else 0
            source.parent = obj
            source.location = local(rotate(*pos))
            bpy.context.collection.objects.link(source)
        return obj


def _drape(m, opts):
    folds = min(20,max(3,opts.get("count",8)))
    tied = opts.get("tied",False)
    fabric = m.paint(finish="cloth")
    selvedge = m.paint(gain=.78, finish="cloth")
    braid = m.paint(m.accent, finish="cloth")
    brass = m.paint("#b88c52", finish="metal")
    rod = m.paint("#4d392f", finish="metal")
    m.tube([(-.55,0,.979),(.55,0,.979)],[.009,.009],rod,16,True)
    for sign in (-1,1):
        m.tube([(sign*x,0,.979) for x in (.524,.529,.54,.555,.571,.579)],
               [.015,.02,.012,.021,.017,.004],brass,16,True)
    for j in range(folds+1):
        x = j/folds-.5
        ring = [(x,.022*cos(i*tau/16),.979+.019*sin(i*tau/16)) for i in range(16)]
        m.bend(ring,.0035,brass,6,True)
    def drape(u,t):
        gather = (1-abs(t-.425)/(.425 if t < .425 else .575))**1.65 if tied else 0
        wave = tau*(folds*u+.12*sin(7*u+4*t)*(1-t)+.025*sin(4*pi*u))
        x = (u-.5)*(1-.73*gather)+.15*gather
        y = (.071*sin(wave)+.011*sin(2*wave+.8)+.016*cos(8*u-3*t))*(1-.5*gather)*(1-t**16)
        z = .963*t+(1-t)**4*(.004*cos(wave)+.009*sin(8*u)**2)
        return (x,y,z)
    rows, cols = 30, folds*10
    for j in range(rows+1):
        for i in range(cols+1):
            m.verts.append(drape(i/cols,j/rows))
            if i and j:
                p = len(m.verts)-1
                shade = selvedge if i in (1,cols) or j in (1,rows) else fabric
                m.face((p-cols-2,p-cols-1,p,p-1), shade, True)
    if tied:
        for i in range(48):
            a,b = i*tau/48,(i+1)*tau/48
            def loop(t,z):
                return (.148+.19*cos(t),.063*sin(t),z+.009*cos(t))
            m.patch([loop(a,.406),loop(b,.406),loop(b,.444),loop(a,.444)],braid)
        for sign in (-1,1):
            x = .18+.032*sign
            m.tube([(.18,-.067,.43),(x,-.074,.36),(x,-.09,.31)],[.007,.006,.005],braid,8)
            m.lathe(x,-.09,[(.259,.024),(.30,.011),(.313,.014),(.32,.006)],braid,18,6)


def _art(m):
    """Layered landscape print, linen mount, gilded inner fillet and deep frame."""
    frame = m.paint(finish="glaze")
    gold = m.paint("#b79558", finish="metal")
    mount = m.paint("#ece3d1", finish="paper")
    m.plank((-.5,.015,.5),(.5,.015,.5),.05,1,mount)
    for sign in (-1,1):
        for outer,w,y,d,shade in ((.471,.058,-.03,.095,frame),(.438,.01,-.039,.044,gold)):
            m.plank((-.5,y,.5+sign*outer),(.5,y,.5+sign*outer),d,w,shade)
            m.plank((sign*outer,y,.5-outer+w/2),(sign*outer,y,.5+outer-w/2),w,d,shade)
    def print_layer(points, depth, shade):
        m.patch([(x,-.012-depth*.0017,z) for x,z in points],shade)
    print_layer([(-.37,.14),(.37,.14),(.37,.87),(-.37,.87)],0,m.paint("#b5c5c6",finish="paper"))
    print_layer([(.164+.084*cos(i*tau/40),.692+.084*sin(i*tau/40)) for i in range(40)],1,m.paint(m.accent))
    for j,ink in enumerate(("#a4aaa2","#777e76","#596566","#354748")):
        ridge = []
        for i in range(51):
            u = i/50
            z = .59-.085*j+.063*sin(u*6+j*2)+.026*sin(14*u+j)+m.rng.uniform(-.017,.017)
            ridge.append((.37-.74*u,z))
        print_layer([(-.37,.14),(.37,.14)]+ridge,2+j,m.paint(ink,finish="paper"))
    ink = m.paint("#242e2e")
    for x,z,h in [(-.30,.26,.24),(-.226,.245,.37),(-.15,.22,.21),(.28,.155,.31),(.22,.15,.18)]:
        print_layer([(x-.005,z),(x+.005,z),(x,z+h)],7,ink)
        for j in range(6):
            w = h*(.19-.023*j)
            y = z+h*(.12+.13*j)
            print_layer([(x-w,y),(x+w,y),(x,y+.23*h)],8+j,ink)


def _arc_lamp(m, opts, size, facing):
    """Elliptical overarm in the plane between base and globe. Work in metres to keep the globe round."""
    w,d,h = size
    if facing in ("left","right"):
        w,d = d,w
    watts = opts.get("watts",26)
    metal = m.paint(finish="metal")
    collar = m.paint(m.accent,finish="metal")
    opal = m.paint("#fff2df",finish="glaze",glow=3 if watts else 0)
    base = min(.49*d,.42*w,.132*h)
    # The span of the curved stem determines the footprint, not the bulb size.
    r = min(.40*d,.36*w,.045*h,.06)
    rod = min(.0058*h,.114*r)
    reach = Vector((w-base-r,-(d-base-r),0))
    across = reach.cross(_Z).normalized()
    m.lathe(0,0,[(0,.96*base),(.004*h,base),(.018*h,base),(.023*h,.93*base),
                 (.026*h,.42*base)],metal,48)
    m.lathe(0,0,[(.022*h,3*rod),(.033*h,3*rod),(.039*h,1.56*rod)],collar)
    z = .805*h
    m.lathe(0,0,[(.03*h,1.27*rod),(.59*h,1.27*rod),(.595*h,rod),(z,rod)],metal,16)
    m.lathe(0,0,[(.58*h,1.45*rod),(.595*h,1.45*rod)],collar,16)
    start = len(m.verts)
    for i in range(41):
        a = i*pi/40
        p = reach*(.5-.5*cos(a))+_Z*(z+(.195*h-rod)*sin(a))
        tangent = (reach*(.5*sin(a))+_Z*((.195*h-rod)*cos(a))).normalized()
        normal = tangent.cross(across)
        for j in range(12):
            b = j*tau/12
            m.verts.append(p+(across*cos(b)+normal*sin(b))*rod)
    m.skin(start,12,41,metal,True,False)
    x,y = reach.x,reach.y
    m.lathe(x,y,[(z-.44*r,.31*r),(z-.34*r,.30*r),(z-.29*r,.23*r),(z+.02*r,.22*r)],collar)
    middle = z-1.38*r
    m.lathe(x,y,[(middle+r*sin(i*pi/24),r*cos(i*pi/24)) for i in range(-11,12)],opal,36)
    if watts:
        m.lights.append(((x,y,middle-1.04*r),watts,.44*r))


def _box_sconce(m, opts):
    watts = opts.get("watts",16)
    shell = m.paint(finish="metal")
    diffuser = m.paint("#fff2da",finish="glaze",glow=4 if watts else 0)
    trim = m.paint(m.accent,finish="metal")
    m.plank((-.39,.44,.5),(.39,.44,.5),.12,.84,shell)
    for sign in (-1,1):
        z = .5+sign*.257
        m.plank((-.50,-.05,z),(.50,-.05,z),.9,.482,shell)
        m.plank((-.445,-.05,.5+sign*.48),(.445,-.05,.5+sign*.48),.75,.044,trim)
        m.plank((-.39,-.05,.5+sign*.50),(.39,-.05,.5+sign*.50),.61,.012,diffuser)
        if watts:
            m.lights.append(((0,-.013,.5+sign*.52),watts/2,.095,sign))
    m.plank((-.485,-.049,.5),(.485,-.049,.5),.89,.034,diffuser)


def _lamp(m, kind, opts):
    n = min(5,opts.get("count",1)) if kind == "pendant" else 1
    watts = min(300,opts.get("watts",16 if kind=="sconce" else 26))/n
    metal = m.paint(m.accent,finish="metal")
    dark = m.paint("#342e2a",finish="metal")
    fabric = m.paint(finish="cloth",glow=.18 if watts else 0)
    opal = m.paint("#fff2df",finish="glaze",glow=3 if watts else 0)
    if kind=="pendant" and opts.get("linear"):
        # A suspended rail has real suspension cables and one continuous diffuser.
        for x in (-.38,.38):
            m.lathe(x,0,[(.972,.014),(1,.014)],dark,20)
            m.tube([(x,0,.131),(x,0,.979)],[.0018,.0018],dark,10,True)
        m.plank((-.5,0,.105),(.5,0,.105),.095,.079,m.paint())
        m.plank((-.5,0,.049),(.5,0,.049),.1,.044,dark)
        m.plank((-.489,0,.016),(.489,0,.016),.081,.032,opal)
        if watts:
            for i in range(5):m.lights.append((((i-2)*.18,0,-.013),watts*n/5,.085))
        return
    if kind == "floor_lamp":
        m.lathe(0,0,[(0,.33),(.008,.37),(.022,.37),(.029,.34),(.035,.18),(.05,.08)],dark)
        m.lathe(0,0,[(.026,.255),(.032,.24),(.042,.095),(.064,.061)],metal)
        m.lathe(0,0,[(.05,.031),(.70,.023),(.72,.055),(.765,.066),(.81,.04)],metal)
        m.tube([(.085,0,.84),(.085,-.055,.66)],[.0035,.0035],metal,6)
        m.lathe(.085,-.055,[(.646,.014),(.654,.019),(.664,.008)],metal,12)
    elif kind == "sconce":
        m.tube([(0,y,.62) for y in (.16,.2,.29,.315)],[.186,.218,.221,.20],dark,36,True)
        m.tube([(0,.145,.62),(0,.17,.62)],[.148,.18],metal,32,True)
        arm = [(0,.157,.62),(0,.057,.62),(0,.008,.67),(0,.008,.804),
               (0,-.045,.855),(0,-.26,.855),(0,-.309,.815),(0,-.309,.736)]
        m.bend(arm,.027,metal,12)
    else:
        if n>1:
            m.plank((-.486,0,.983),(.486,0,.983),.16,.031,dark)
        else:
            m.lathe(0,0,[(.945,.065),(.967,.116),(.992,.122),(1,.117)],dark)
    for j in range(n):
        x = (j+.5)/n-.5
        y = -.309 if kind=="sconce" else 0
        r = (.43/n if n>1 else .5)
        if kind == "floor_lamp":
            z,h = .78,.22
        elif kind == "sconce":
            z,h,r = .095,.553,.385
        else:
            z,h = .053+.09*(j%2),.34
        if kind != "floor_lamp":
            m.lathe(x,y,[(z+h-.01,.161*r),(z+h+.067,.153*r),(z+h+.085,.103*r)],metal,24)
            if kind=="pendant":
                m.tube([(x,y,z+h+.08),(x,y,.98)],[.007,.007],dark,10,True)
                m.lathe(x,y,[(.934,.022),(.969,.035)],metal,16)
        top = .762 if kind=="floor_lamp" else .42
        profile = [(0,1),(.025,1),(.846,top+.033),(.97,top),(1,top)]
        m.lathe(x,y,[(z+a*h,b*r) for a,b in profile],fabric,84,28,False)
        for a,b in [(0,1),(1,top)]:
            m.lathe(x,y,[(z+(a+da)*h,(b+dr)*r) for da,dr in
                    [(-.018,.027),(.018,.027),(.018,-.029),(-.018,-.029)]],metal,48,0,False)
        for i in range(3):
            hub = Vector((x,y,z+h))
            m.tube([hub,hub+_radial(tau*i/3)*(r*top)],[r*.014,r*.014],metal,8)
        bulb = z+.29*h
        m.lathe(x,y,[(bulb+.295*h*sin(a*pi/14),.34*r*cos(a*pi/14)) for a in range(-6,7)],opal,28)
        m.lathe(x,y,[(z+.56*h,.11*r),(z+1.01*h,.106*r)],dark,18)
        if watts:
            m.lights.append(((x,y,z-.015*h),watts,r*.22))


def _vase(m, opts):
    glaze = m.paint(finish="glaze")
    m.lathe(0,0,[(0,.122),(.012,.14),(.031,.14),(.063,.172),(.134,.193),(.221,.196),
                 (.284,.168),(.329,.119),(.378,.095),(.431,.10),(.45,.113),(.463,.108),
                 (.463,.092),(.436,.086),(.37,.079),(.321,.092)],glaze,64,16)
    m.lathe(0,0,[(.428,.103),(.437,.106)],m.paint("#c39a63",finish="metal"),40)
    stem = m.paint("#546237")
    leaves = [m.paint(c) for c in ("#445130","#647648","#87935b")]
    petals = [m.paint(m.accent,k,finish="paper") for k in (.72,1,1.26)]
    pollen = m.paint("#b3752b")
    n = min(opts.get("count",9),16)
    for i in range(n):
        direction = _radial(2.39996*i)
        side = _Z.cross(direction)
        t = i/max(n-1,1)
        root = direction*(t*.048)+_Z*.374
        head = direction*(t*.355)+_Z*(1-.21*t+m.rng.uniform(-.04,.04))
        def point(u):
            return root.lerp(head,u)-direction*(.068*sin(u*pi))
        m.tube([point(j/6) for j in range(7)],[.005]*7,stem,6)
        for j in range(3):
            start = point(.31+j*.16)
            d = (direction*.6+side*((-1)**j*.82)).normalized()
            axis = _Z.cross(d)
            end = start+d*m.rng.uniform(.09,.166)+_Z*m.rng.uniform(.035,.128)
            mid = start.lerp(end,.53)
            for s in (-1,1):
                m.patch([start,mid+axis*(s*.029),end,mid+_Z*.015],m.rng.choice(leaves))
        normal = (_Z+direction*m.rng.uniform(.4,1.7)).normalized()
        across = normal.cross(side)
        for j in range(11):
            a = j*2.39996
            d = side*cos(a)+across*sin(a)
            lateral = normal.cross(d)
            tip = head+d*(.066 if j<7 else .044)+normal*(.017 if j<7 else .039)
            mid = head.lerp(tip,.64)
            for s in (-1,1):
                m.patch([head,mid+lateral*(s*.024),tip,mid-normal*.009],petals[j%3])
        m.lathe(head.x,head.y,[(head.z-.01,.014),(head.z+.003,.019),(head.z+.017,.011)],pollen,9)


def _wreath(m, opts):
    """Interwoven willow hoops, overlapping leafy sprays and small berry clusters."""
    wood = [m.paint(c) for c in ("#5e3a23","#876449","#714a2d")]
    greens = [m.paint(gain=v) for v in (.58,.82,1,1.27)]
    fruit = m.paint(opts.get("accent","#b93d27"),finish="glaze")
    front = Vector((0,-1,0))
    rand = m.rng.uniform
    for k in range(3):
        start = len(m.verts)
        for i in range(65):
            a = tau*i/64
            radial = Vector((cos(a),0,sin(a)))
            twist = 7*a+tau*k/3
            axis = radial*(.365+.021*sin(twist)+.008*cos(a*3))+front*(.024*cos(twist))
            for j in range(6):
                b = tau*j/6
                m.verts.append(axis+.017*(radial*cos(b)-front*sin(b)))
        m.skin(start,6,65,wood[k],True,False)
    count = min(48,max(12,opts.get("count",31)))
    for i in range(count):
        a = tau*(i+rand(-.16,.16))/count
        radial = Vector((cos(a),0,sin(a)))
        tangent = Vector((-sin(a),0,cos(a)))
        sign = (-1)**i
        root = radial*.362+front*.016
        joint = root+tangent*.059+radial*(sign*.026)+front*rand(.024,.043)
        tip = joint+tangent*.057+radial*(sign*.019)
        m.tube([root,joint,tip],[.007,.004,.002],wood[i%3],5)
        for j in range(5):
            base = joint.lerp(root if j<2 else tip,abs(j-2)*.39)
            direction = tangent*rand(.045,.097)+radial*((-1)**j*rand(.038,.088))
            side = front.cross(direction).normalized()*rand(.016,.029)
            end = base+direction+front*rand(-.02,.049)
            mid = base.lerp(end,.53)
            ridge = mid+front*.013
            shade = m.rng.choice(greens)
            m.patch([base,ridge,end,mid+side],shade)
            m.patch([base,mid-side,end,ridge],shade)
        if i%3==0:
            for j in range(3):
                b = tau*j/3
                center = joint+.024*(radial*cos(b)+tangent*sin(b))+front*rand(.035,.058)
                m.tube([joint,center],[.003,.002],wood[0],4)
                r = rand(.014,.019)
                m.lathe(center.x,center.y,[(center.z+r*sin(b),r*cos(b))
                        for b in (-1.36,-.71,0,.71,1.36)],fruit,7)


def _rug(m, opts):
    field = m.paint(finish="cloth")
    trim = m.paint(m.accent,finish="cloth")
    border = m.paint(gain=.43,finish="cloth")
    ivory = m.paint("#e5d5b9",finish="cloth")
    m.plank((-.5,0,.33),(.5,0,.33),.908,.66,field)
    def inset(x,y,w,d,z,shade,diamond=False):
        corners = [(0,-1),(1,0),(0,1),(-1,0)] if diamond else [(-1,-1),(1,-1),(1,1),(-1,1)]
        m.patch([(x+w*a,y+d*b,z) for a,b in corners],shade)
    for j,(edge,shade) in enumerate(((.012,trim),(.024,border),(.078,trim),(.088,field))):
        inset(0,0,.5-edge,.454-edge,.675+.015*j,shade)
    n = min(14,max(2,opts.get("count",6)))
    for i in range(n):
        x = (i+.5)/n-.5
        for sign in (-1,1):
            inset(.78*x,sign*.402,.31/n,.019,.78,ivory,True)
            inset(sign*.448,.69*x,.019,.26/n,.78,trim,True)
        for j in range(3):
            cx,cy = .782*x,(j-1)*.233
            for k,shade in enumerate((border,trim,ivory if (i+j)%2 else field)):
                inset(cx,cy,(.36-.108*k)/n,.108-.031*k,.75+.016*k,shade,True)
    for s in (-1,1):
        for i in range(88):
            x = (i-43.5)/90
            m.tube([(x,.44*s,.38),(x,.46*s,.35),(x+m.rng.uniform(-.009,.009),s*m.rng.uniform(.481,.506),.23)],
                   [.004,.004,.0028],ivory,5)


def build(kind, name, center, size, color, options=None):
    if not isinstance(kind,str) or kind not in KINDS:
        raise ValueError("Unknown decor kind")
    if not isinstance(name,str) or not name or not name.isprintable() or len(name.encode())>63:
        raise ValueError("Expected a printable mesh name")
    opts = {} if options is None else options
    if not isinstance(opts,dict):
        raise ValueError("Expected decor options")
    for col in (color,opts.get("accent",color)):
        if not isinstance(col,str) or not re.fullmatch("#[0-9a-fA-F]{6}",col):
            raise ValueError("Expected sRGB #rrggbb")
    for xyz,low,high in ((center,-1e5,1e5),(size,.0001,1000)):
        if not isinstance(xyz,(tuple,list,Vector)) or len(xyz)!=3 or not all(
                type(x) in (float,int) and low<=x<=high and isfinite(x) for x in xyz):
            raise ValueError("Expected a finite centre and positive metric dimensions")
    facing = opts.get("facing","toward")
    count,watts = opts.get("count",1),opts.get("watts",0)
    if facing not in ("toward","away","left","right") or type(opts.get("tied",False)) is not bool:
        raise ValueError("Invalid decor orientation or tie")
    if type(count) is not int or count < 1 or type(watts) not in (int,float) or not 0<=watts<=300:
        raise ValueError("Invalid decor count or power")
    m = _Decor(name,color,opts)
    if kind=="floor_lamp" and opts.get("lampStyle")=="arc":
        _arc_lamp(m,opts,size,facing)
    elif kind=="sconce" and opts.get("lampStyle")=="box":
        _box_sconce(m,opts)
    elif kind in {"floor_lamp","pendant","sconce"}:
        _lamp(m,kind,opts)
    elif kind == "art":
        _art(m)
    else:
        {"vase":_vase,"rug":_rug,"drape":_drape,"wreath":_wreath}[kind](m,opts)
    obj = m.finish(name,center,size,facing)
    obj["relay_kind"] = kind
    obj["relay_id"] = name
    return obj
