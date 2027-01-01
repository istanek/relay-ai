"""Deterministic landscaping around a completed rectangular architecture plan, in metres."""
import math
from random import Random


_PALETTE = {
    "Haze": ((.165,.241,.222), .61), "Forest": ((.082,.159,.119), .41),
    "Flower": ((.91,.54,.27), .1), "Brick": ((.31,.088,.051), 0),
    # Linear RGB. The three ridges lighten with distance.
    "Lawn": ((.124,.186,.047), 0), "Grass": ((.234,.306,.075), 0),
    "Fern": ((.087,.162,.042), 0), "Stone": ((.346,.316,.291), 0),
    "Trunk": ((.131,.064,.035), 0), "Pine": ((.033,.088,.041), 0),
    "Spruce": ((.055,.133,.079), 0), "Larch": ((.099,.185,.084), 0),
    "Near": ((.084,.163,.127), .17), "Mid": ((.167,.260,.263), .42),
    "Far": ((.256,.367,.454), .84), "Sky": ((.574,.777,.966), 2.4),
}


def _mesh(kit, key, vertices, faces, material):
    return kit.mesh("Site."+material, "Site."+key, vertices, faces, "Site."+material)


def _sky(kit, x, y, radius):
    # Inward faces for the UE camera. The Blender world remains the source of ambient light.
    verts, faces = [], []
    count = 64
    for j in range(12):
        phi = -.11 + j*.14
        r = radius*math.cos(phi)
        for i in range(count):
            angle = i*math.tau/count
            verts.append((x+r*math.cos(angle), y+r*math.sin(angle), radius*math.sin(phi)))
            if j:
                a, b = (j-1)*count+i, (j-1)*count+(i+1)%count
                faces.append((a,a+count,b+count,b))
    verts.append((x,y,radius))
    for i in range(count):
        faces.append((11*count+i,len(verts)-1,11*count+(i+1)%count))
    sky = _mesh(kit, "Sky", verts, faces, "Sky")
    sky.visible_shadow = sky.visible_diffuse = False
    sky.data.materials[0].cycles.emission_sampling = 'NONE'


def _hills(kit, rng, x, y, radius):
    for j, material in enumerate(("Near", "Mid", "Far")):
        verts, faces = [], []
        count = 288
        for i in range(count):
            a = math.tau*i/count
            r = radius*(.48+j*.13)
            h = r*(.043+.045*j + .028*math.sin(a*7+j) + .014*math.cos(a*16+j) + rng.uniform(-.01,.01))
            for z in (-2,h):
                verts.append((x+r*math.cos(a), y+r*math.sin(a), z))
            n = 2*i
            faces.append((n,n+1,(n+3)%(count*2),(n+2)%(count*2)))
        obj = _mesh(kit, material, verts, faces, material)
        obj.visible_shadow = False
        obj.data.materials[0].cycles.emission_sampling = 'NONE'


def _spray(geometry, rng, x, y, z, angle, length, spread, drop):
    # A branch carries alternating tapered sprays on either side of the spine.
    verts, faces = geometry
    a = len(verts)
    u, v = math.cos(angle), math.sin(angle)
    verts.extend(((x,y,z), (x+length*u,y+length*v,z-drop)))
    for sign in (-1,1):
        for j in range(5):
            f = .19+j*.153
            s = spread*sign*(1-.45*f)*rng.uniform(.68,1.3)
            verts.append((x+length*f*u-s*v,y+length*f*v+s*u,z-drop*f-abs(s)*rng.uniform(.3,.95)))
            if j:
                b = len(verts)-1
                tri = (a,b,b-1) if j==1 else (a+1,b,b-1)
                faces.append(tri if sign==1 else tri[::-1])
        faces.append((a,a+1,a+3) if sign==1 else (a,a+8,a+1))


def _fir(kit, rng, i, x, y, h):
    kit.bar("Site.Trunk", "Site.Trunk."+str(i), (x,y,-.26), (x,y,h*.96), h*.011, "Site.Trunk", sides=8)
    base = rng.choice(("Pine","Spruce","Larch"))
    foliage = {base: ([], []), "Spruce" if base=="Pine" else "Pine": ([], [])}
    for tier in range(13):
        phase = rng.random()*math.tau
        for n in range(10):
            z = h*(.13+tier*.067+rng.uniform(-.024,.024))
            radius = h*(.215-.015*tier)*rng.uniform(.61,1.22)
            spray = foliage[rng.choice([base, *foliage])]
            _spray(spray, rng, x,y,z, phase+n*math.tau/10, radius, radius*.42, radius*rng.uniform(.02,.42))
    # Connect the highest whorls to the central leader without an exposed trunk tip.
    verts,faces = foliage[base]
    for j in range(3):
        apex = len(verts)
        z = h*(.926+j*.042)
        verts.append((x,y,z))
        for n in range(12):
            angle = n*math.tau/12+j
            r = h*(.064-j*.018)*(.6 if n%2 else 1)
            verts.append((x+r*math.cos(angle),y+r*math.sin(angle),z-h*.082-.36*r))
            faces.append((apex,apex+n+1,apex+(n+1)%12+1))
    for tone, (verts, faces) in foliage.items():
        if verts:
            _mesh(kit, f"Fir{i}.{tone}", verts, faces, tone)


def _woods(kit, rng, x, y, radius):
    # Soft layers of distant forest against the ridges. Silhouettes face inward.
    for j, material in enumerate(("Forest","Haze")):
        verts, faces = [], []
        for i in range(355):
            a = (i+rng.random())*math.tau/355
            u, v = math.cos(a),math.sin(a)
            r = radius*(.325+.103*j+rng.uniform(-.035,.035))
            h = r*(.126+j*.041+.038*math.sin(11*a)+rng.uniform(-.042,.045))
            cx,cy = x+r*u,y+r*v
            for k in range(14):
                b = len(verts)
                w = h*.22*(1-k/13)**.81*(.56 if k%2 else 1.1)
                z = h*k/13-.12
                q = w*rng.uniform(.73,1.33)
                verts.extend(((cx+w*v,cy-w*u,z),(cx-q*v,cy+q*u,z)))
                if k==13:
                    verts.pop()
                    faces.append((b-2,b,b-1))
                elif k:
                    faces.append((b-2,b,b+1,b-1))
        obj = _mesh(kit, "Woods"+str(j), verts, faces, material)
        obj.visible_shadow = False
        obj.data.materials[0].cycles.emission_sampling = 'NONE'


def _shrubs(kit,rng,w,d,t,path):
    plants = {k:([],[]) for k in ("Fern","Grass","Larch","Flower")}
    for i in range(21):
        x,y = (-t-.55,rng.uniform(.15,d+.7)) if i<9 else (rng.uniform(.1,w),-t-.62)
        if path and abs(x-path["x"]) < path["width"]/2+.61:
            continue
        radius = rng.uniform(.26,.55)
        leaf = rng.choice(("Fern","Larch"))
        for j in range(65):
            angle = j*2.4
            f = (j/65)**.65
            z = radius*(1-f*f)*1.21-.11
            _spray(plants[rng.choice([leaf,leaf,"Grass"])],rng,x,y,z,angle,radius*f+.08,.16,-rng.uniform(.02,.21))
        for j in range(15):
            a, f = rng.random()*math.tau, rng.uniform(.3,.87)
            cx,cy = x+math.cos(a)*radius*f,y+math.sin(a)*radius*f
            z = radius*(1-f*f)*1.21+.047
            verts,faces = plants["Flower"]
            b = len(verts)
            verts.append((cx,cy,z))
            for k in range(6):
                verts.append((cx+.048*math.cos(k*math.pi/3),cy+.048*math.sin(k*math.pi/3),z+rng.uniform(.01,.04)))
                faces.append((b,b+k+1,b+(k+1)%6+1))
    for tone,(verts,faces) in plants.items():
        _mesh(kit,"Shrubs."+tone,verts,faces,tone)


def _chimney(kit,plan):
    w,d,t = plan["width"],plan["depth"],plan["wall"]
    slope = math.tan(math.radians(plan["pitch"]))
    ridge = plan["levels"]*plan["height"]+(w/2+t)*slope
    center = w*.38
    base = ridge-(w*.12+.33)*slope
    height = ridge+.38-base
    def box(name, z, size, material):
        kit.box("Site.Chimney","Site.Chimney."+name,(center,d*.66,z),size,"Site."+material)
    box("Stack", base+height/2,(.62,.68,height),"Brick")
    box("Cap",ridge+.43,(.76,.82,.1),"Stone")
    box("Vent",ridge+.59,(.33,.36,.23),"Trunk")
    box("Lid",ridge+.73,(.45,.48,.055),"Trunk")
    for j in range(int(height/.095)):
        box(f"Mortar{j}",base+(j+.5)*.095,(.623,.683,.009),"Stone")
    for i, side in enumerate((-1,1)):
        eave = w/2+side*(w/2+t+.36)
        height = ridge-(w/2+t+.36)*slope
        for j in range(math.ceil(d/.65)+1):
            y = d*j/math.ceil(d/.65)
            beam = kit.box("Site.Trunk",f"Site.Rafter{i}.{j}",(eave-side*.19,y,height+.19*slope-.065),
                           (.36*math.hypot(slope,1),.115,.135),"Site.Trunk")
            beam.rotation_euler.y = side*math.atan(slope)


def _lawn(kit):
    """Pack a seamless multi-scale grass and soil texture shared by both renderers."""
    import materials
    import numpy as np
    texture = kit.material("Site.Lawn", _PALETTE["Lawn"][0], rough=.89)
    n = 512
    rng = np.random.default_rng(601)
    axis = np.arange(n)/n
    def noise(size):
        i = (axis*size).astype(int)
        j = (i+1)%size
        t = axis*size-i
        grid = rng.normal(size=(size,size))
        samples = grid[:,i]*(1-t)+grid[:,j]*t
        return samples[i]*(1-t[:,None])+samples[j]*t[:,None]

    field = .45*noise(4)+.32*noise(14)+.33*noise(48)+.22*noise(119)+.6*noise(n)
    soil = np.maximum(0,noise(7)+noise(18)*.24-.4)
    rgb = [112+field*26+soil*21, 132+field*27-soil*9, 69+field*18+soil*5]
    packed = materials._png(np.clip(np.stack(rgb,axis=-1),0,255).astype(np.uint8))
    tree = texture.node_tree
    node,_ = materials._texture_node(tree,"base",packed,n)
    tree.links.new(node.outputs["Color"], tree.nodes["Principled BSDF"].inputs["Base Color"])


def _grass(kit, rng, w, d, offset, path):
    verts, faces = [], []
    for i in range(950):
        x, y = rng.uniform(-5,w+5),rng.uniform(-5,d+5)
        if -offset <= x <= w+offset and -offset <= y <= d+offset:
            continue
        if path and abs(x-path["x"]) <= path["width"]/2+.05 and y < 0:
            continue
        for j in range(7):
            a, height = rng.random()*math.tau,rng.uniform(.046,.22)
            u, v = math.sin(a),math.cos(a)
            x0, y0 = x+.046*u,y+.046*v
            start = len(verts)
            verts.extend(((x0-.008*v,y0+.008*u,-.10), (x0+.008*v,y0-.008*u,-.10),
                          (x0+.08*u,y0+.08*v,height-.09)))
            faces.append((start,start+1,start+2))
        if i in (315,630):
            if verts:
                _mesh(kit, "Grass"+str(i), verts, faces, "Grass")
            verts, faces = [], []
    if verts:
        _mesh(kit, "Thicket", verts, faces, "Fern")


def build(kit, plan):
    """Optional. Add once, in a fresh Site namespace. No lights or cameras are created."""
    import bpy
    if any(obj.name.startswith("Site.") for obj in bpy.data.objects) or any(k.startswith("Site.") for k in kit.groups):
        raise ValueError("Site namespace in use")
    rng = Random(829)
    w, d, t = plan["width"],plan["depth"],plan["wall"]
    cx, cy = w/2, d/2
    radius = max(72, 4*math.hypot(w,d))
    if "Site.Lawn" not in kit.materials:
        _lawn(kit)
    for name,(color, strength) in _PALETTE.items():
        key = "Site."+name
        if key not in kit.materials:
            kit.material(key, color, rough=.87, emit=strength)
    kit.box("Site.Lawn","Site.Lawn",(cx,cy,-.245),(radius*1.52,radius*1.52,.31),"Site.Lawn",collision=True,uv_scale=6.7)
    _sky(kit,cx,cy,radius)
    _hills(kit,rng,cx,cy,radius)
    _woods(kit,Random(148),cx,cy,radius)
    if plan["roof"]=="gable":
        _chimney(kit,plan)
    entry = next((o for o in plan["openings"] if o["side"]=="south" and o["kind"]=="door"), None)
    path = None
    if entry:
        path = {"x":entry["center"][0], "width":entry["width"]+.34}
        for j in range(16):
            y = -(t+1.23+.46*(j+.5))
            kit.box("Site.Stone",f"Site.Paver{j}",(path["x"],y,-.072),
                    (path["width"], .449, .108),"Site.Stone",collision=True,bevel=.012)
    _grass(kit,rng,w,d,t+.1,path)
    _shrubs(kit,Random(27),w,d,t,path)
    # Leave the approach from the south and the southwest exterior camera clear.
    for i in range(44):
        if i<17:
            x,y = rng.uniform(-7,w+7), d+rng.uniform(3.2,9)
        elif i<32:
            x,y = w+rng.uniform(3.4,8.5),rng.uniform(-5,d+6)
        elif i<38:
            x,y = -rng.uniform(4.5,8),rng.uniform(d*.6,d+7)
        else:
            x,y = rng.uniform(-12,w+9),rng.uniform(-20,-15.3)
        _fir(kit,rng,i,x,y,rng.uniform(3,8.2))
    for i in range(21):
        x,y = (-rng.uniform(1,2.1),rng.uniform(1,d+1.3)) if i<9 else (rng.uniform(.4,w-.3),-rng.uniform(.67,1.4))
        if path and abs(x-path["x"]) < path["width"]/2+.42:
            continue
        radius = rng.uniform(.095,.30)
        kit.ball("Site.Stone","Site.Boulder"+str(i),(x,y,-.08),(radius,radius*.7,radius*.78),"Site.Stone",8)
    return dict(objects=sorted(obj.name for obj in bpy.context.scene.objects if obj.name.startswith("Site.")),
                path=path, trees=44)
