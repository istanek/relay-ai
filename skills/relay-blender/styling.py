"""Optional window dressings and place settings. All dimensions in metres."""
import json
from math import cos, exp, pi, radians, sin, tau


def _strip(rows, closed=True):
    """Connect equal-length sections of a surface with quads."""
    n = len(rows[0])
    faces = []
    for j in range(len(rows)-1):
        for i in range(n if closed else n-1):
            a, b = j*n+i, j*n+(i+1)%n
            faces.append((a, b, b+n, a+n))
    return [v for row in rows for v in row], faces


def _curtains(kit, wall, win, ceiling):
    group = "Curtains." + win["id"]
    axis, normal = wall["axis"], wall["normal"]
    a, w, sill = win["offset"], win["width"], win["sill"]
    head = sill + win["height"]
    top = min(head+.115, ceiling-.028)
    over = min(.169, a-.027, wall["length"]-a-w-.027)
    span = min(.37, .22*w+.76*over)
    length = top-.02-sill-.026
    tie = .68

    def point(u, depth, z):
        return tuple(v + u*t - depth*n + h
                     for v, t, n, h in zip(wall["origin"], axis, normal, (0, 0, z)))

    kit.bar(group, group+".Pole", point(a-over,.102,top), point(a+w+over,.102,top),
            .012, "brass", sides=12)
    for sign, edge, side in ((1,a,"L"),(-1,a+w,"R")):
        name = group+"."+side+"."
        outer = edge-sign*over
        kit.ball(group, name+"Finial", point(outer,.102,top), (.023,)*3, "brass", segments=10)
        post = outer+sign*min(.038, over*.4)
        kit.bar(group, name+"Bracket", point(post,.001,top), point(post,.102,top), .008, "brass")
        start = outer+sign*min(.059, over*.6)
        for i in range(5):
            p = start+sign*(i+.5)*span/5
            kit.bar(group, name+"Ring"+str(i), point(p-.005,.102,top), point(p+.005,.102,top),
                    .021, "brass", sides=12)

        def cloth(u, t):
            # Compress the pleats at the tieback and let the inner edge hang loose above it.
            gather = exp(-((t-tie)/.225)**2)
            width = span*(1-.63*gather-.24*t)
            phase = tau*(5*u+.095*sin(t*pi)*sin(tau*u+sign))
            fold = cos(phase)+.17*cos(2*phase)
            amplitude = min(.027, span*.085)*(.14+.86*sin(min(1,t*5)*pi/2))*(1-.61*gather)
            x = start+sign*(width*u + .14*span*gather + .019*sin(pi*t/tie)*u)
            y = .102 + amplitude*fold + .033*u*sin(pi*t)
            z = top-.019-length*t + .005*fold*t - .018*sin(pi*u)*sin(t*pi)
            return point(x,y,z)

        nx, nz = 40, 23
        rows = [[cloth(i/nx,j/nz) for i in range(nx+1)] for j in range(nz+1)]
        vertices, faces = _strip(rows, False)
        if sign*(axis[0]*normal[1]-axis[1]*normal[0]) > 0:
            faces = [f[::-1] for f in faces]
        panel = kit.mesh(group, name+"Linen", vertices, faces, "linen", smooth=True)
        # Keep the weave continuous across every pleat when materials.finalize runs.
        tex = json.loads(kit.materials["linen"].get("relay_pbr", "{}")).get("scale", .25)
        uv = panel.data.uv_layers.new(name="Linen")
        for loop in panel.data.loops:
            j, i = divmod(loop.vertex_index, nx+1)
            uv.data[loop.index].uv = (i/nx*span*1.6/tex, (1-j/nz)*length/tex)
        panel["relay_keep_uv"] = True

        band = []
        for dz in (-.016, .016):
            row = []
            for i in range(20):
                v = tau*i/20
                x = start+sign*span*.243
                row.append(point(x+span*.126*cos(v), .116+.032*sin(v),
                                 top-.027-length*tie+dz+.006*cos(v)))
            band.append(row)
        kit.mesh(group, name+"Tieback", *_strip(band), "brass", smooth=True)


def _settings(kit, table):
    group = "Settings."+table["id"]
    w, d, h = table["size"]
    scale = min(1., w/1.3, d/.79)
    yaw = radians(table["yaw"])
    x, y, z = table["at"]
    for k, (side, end) in enumerate(((1,-1),(1,1),(-1,1),(-1,-1))):
        name = group+"."+str(k+1)+"."
        px, py = end*w*.29, -side*(d/2-.186*scale)

        def point(u, v, height):
            a, b = px+side*scale*u, py+side*scale*v
            return (x+cos(yaw)*a-sin(yaw)*b, y+sin(yaw)*a+cos(yaw)*b, z+h+scale*height)

        def turned(part, u, v, profile, mat="ceramic", count=32, cap=True):
            rows = [[point(u+r*cos(tau*i/count),v+r*sin(tau*i/count),height)
                     for i in range(count)] for r, height in profile]
            verts, faces = _strip(rows)
            if cap:
                faces += [tuple(reversed(range(count))),tuple(range(len(verts)-count,len(verts)))]
            return kit.mesh(group, name+part, verts, faces, mat, smooth=True)

        def block(part, u, v, height, size, mat="brass"):
            obj = kit.box(group, name+part, point(u,v,height), [n*scale for n in size], mat)
            obj.rotation_euler.z = yaw

        turned("China",0,0,[(.063,.0005),(.064,.003),(.091,.005),(.122,.017),(.126,.020),
                            (.125,.023),(.117,.022),(.096,.012),(.087,.009),(.079,.008)])
        turned("Gilt",0,0,[(.122,.0228),(.123,.0232),(.119,.0226)], "brass", cap=False)
        # A folded linen napkin under the fork, a knife to the right.
        block("Napkin",-.163,0,.003,(.062,.224,.005),"linen")
        block("Fold",-.182,0,.0065,(.024,.224,.002),"linen")
        block("Fork",-.157,-.037,.009,(.011,.133,.005))
        block("Shoulder",-.157,.036,.01,(.022,.023,.005))
        for i in range(4):
            block("Tine"+str(i),-.166+.006*i,.069,.011,(.0032,.044,.003))
        block("Knife",.152,-.057,.005,(.016,.107,.009))
        block("Blade",.148,.051,.003,(.018,.11,.003),"steel")
        # Coffee cup and saucer sit above the knife, with clearance for the centrepiece.
        u,v = .174,.178
        turned("Saucer",u,v,[(.036,.0005),(.062,.007),(.072,.012),(.071,.014),(.056,.010),(.034,.005)])
        turned("Cup",u,v,[(.026,.005),(.027,.01),(.036,.021),(.044,.045),(.045,.074),
                           (.044,.076),(.041,.076),(.040,.049),(.034,.024),(.025,.014)])
        turned("Coffee",u,v,[(.0398,.064),(.0404,.066),(.039,.066)], "oak")
        handle = []
        for i in range(13):
            t = -.59*pi+i*1.18*pi/12
            handle.append([point(u+.042+(.024+.004*cos(j*tau/8))*cos(t),
                                 v+.004*sin(j*tau/8),.046+(.022+.004*cos(j*tau/8))*sin(t))
                           for j in range(8)])
        kit.mesh(group, name+"Handle", *_strip(handle), "ceramic", smooth=True)


def _mount(wall, spec):
    def point(dx, depth, dz):
        return tuple(v + (spec["offset"]+dx)*t - depth*n + h
                     for v,t,n,h in zip(wall["origin"],wall["axis"],wall["normal"],(0,0,spec["z"]+dz)))
    return point


def _sconce(kit, group, point):
    import bpy
    # A short brass elbow, scalloped steel bell and warm opal lens.
    def rod(part, a, b, r, mat="brass"):
        kit.bar(group, group+"."+part, point(*a), point(*b), r, mat, sides=18)

    rod("Back", (0,0,.088), (0,.017,.088), .067, "steel")
    rod("Bezel", (0,.017,.088), (0,.023,.088), .058)
    rod("Plate", (0,.023,.088), (0,.03,.088), .052, "steel")
    rod("Arm", (0,.03,.088), (0,.143,.163), .009)
    kit.ball(group,group+".Knuckle", point(0,.143,.163), (.017,)*3, "brass", segments=10)
    rod("Neck", (0,.143,.165), (0,.143,.115), .011)
    rod("Cap", (0,.143,.121), (0,.143,.107), .033)
    profiles = [(.087,.004),(.086,.015),(.064,.037),(.048,.092),(.033,.114),(.009,.114)]
    shell = [[point(r*cos(i*tau/32),.143+r*sin(i*tau/32),z) for i in range(32)] for r,z in profiles]
    vertices, faces = _strip(shell)
    from mathutils import Vector
    origin = Vector(point(0,0,0))
    if (Vector(point(1,0,0))-origin).cross(Vector(point(0,1,0))-origin).z < 0:
        faces = [f[::-1] for f in faces]
    kit.mesh(group, group+".Bell", vertices, faces, "steel", smooth=True)
    rod("Lip", (0,.143,.002), (0,.143,.011), .088)
    kit.ball(group, group+".Opal", point(0,.143,.004), (.078,.078,.016), "diffuser", segments=20)
    name = group+".Light"
    data = bpy.data.lights.new(name, "SPOT")
    data.spot_size, data.spot_blend, data.shadow_soft_size = radians(135), .75, .045
    data.energy, data.color = 3.2, (1.,.616,.343)
    lamp = bpy.data.objects.new(name, data)
    kit.groups[group].objects.link(lamp)
    lamp.location = point(0,.143,-.016)
    lamp["relay_id"], lamp["relay_lumens"], lamp["relay_radius_cm"] = name, 110, 4.5
    lamp.visible_camera = lamp.visible_transmission = False


def _wreath(kit, group, point):
    from random import Random
    rand = Random(group)
    kit.bar(group, group+".Peg",point(0,0,.156),point(0,.063,.156), .006, "brass")
    kit.ball(group, group+".Knob",point(0,.065,.156),(.014,)*3,"brass",segments=10)
    # Twisted willow stems, each sharing a common circular path.
    for j in range(3):
        rings = []
        for i in range(81):
            t = i*tau/80
            braid = t*6+j*tau/3
            row = []
            for k in range(6):
                r = .173+.009*cos(braid)+.005*cos(k*tau/6)
                row.append(point(r*cos(t), .037+.009*sin(braid)+.005*sin(k*tau/6), r*sin(t)))
            rings.append(row)
        kit.mesh(group, group+".Willow"+str(j), *_strip(rings), "door" if j else "oak", smooth=True)
    leaves, faces = [], []
    for i in range(38):
        t = i*tau/38+rand.uniform(-.035,.035)
        r = rand.uniform(.169,.18)
        x,z = r*cos(t), r*sin(t)
        for side in (-1,1):
            angle = t+pi/2+side*rand.uniform(.51,1.05)
            ux,uz = cos(angle),sin(angle)
            length, width = rand.uniform(.048,.081),rand.uniform(.010,.016)
            rise = rand.uniform(.009,.032)
            # Raised midrib and rolled edges catch light from the fixture above.
            n = len(leaves)
            for u,v,h in ((0,0,0),(.39,-1,.3),(.55,0,.92),(.42,1,.4),(1,0,1)):
                leaves.append(point(x+u*length*ux-v*width*uz, .043+rise*h, z+u*length*uz+v*width*ux))
            for a,b in ((0,1),(1,4),(4,3),(3,0)):
                faces.append((n+a,n+b,n+2))
        if i%5 == 0:
            kit.bar(group, group+".Sprig"+str(i),point(x,.043,z),
                    point(x+.022*cos(t),.077,z+.022*sin(t)),.0023,"door",sides=6)
            for j in range(3):
                q = t+j*tau/3
                p = point(x+.022*cos(t)+.011*cos(q), .078+j*.002, z+.022*sin(t)+.011*sin(q))
                kit.ball(group, group+f".Berry{i}.{j}",p,(.009,.009,.010),
                         "oak" if j else "brass",segments=8)
    kit.mesh(group, group+".Foliage",leaves,faces,"sage")


def _fixtures(style, plan):
    walls = {w["side"]:w for w in plan["walls"] if w["exterior"] and w["level"] == 0}
    out = []
    for key, fn, half, low, high in (("sconces",_sconce,.09,.02,.185),("wreaths",_wreath,.26,.26,.26)):
        specs = style.get(key, [])
        if type(specs) is not list or len(specs) > 32:
            raise ValueError(f"Expected up to 32 {key}")
        for i,spec in enumerate(specs):
            if (type(spec) is not dict or set(spec) != {"side","offset","z"} or
                    type(spec["side"]) is not str or spec["side"] not in walls or
                    any(type(spec[k]) not in (int,float) for k in ("offset","z"))):
                raise ValueError(f"Invalid placement in style.{key}")
            wall = walls[spec["side"]]
            if not (half <= spec["offset"] <= wall["length"]-half and low <= spec["z"] <= plan["clearHeight"]-high):
                raise ValueError(f"Out of wall bounds in style.{key}")
            out.append((fn, f"{key}.{i+1}", _mount(wall,spec)))
    return out


def build(kit, plan, fitted, style):
    """Apply validated lists of window and table IDs to the final, fitted layout."""
    if not isinstance(style, dict) or set(style)-{"curtains","settings","sconces","wreaths"}:
        raise ValueError("Unknown style field")
    fixtures = _fixtures(style, plan)
    walls = {row["id"]:row for row in plan["walls"]}
    windows = {row["id"]:row for row in plan["openings"] if row["kind"] == "window"}
    tables = {row["id"]:row for row in fitted if row["kind"] in ("table","coffee_table")}
    for key, lookup in (("curtains",windows),("settings",tables)):
        ids = style.get(key, [])
        if (not isinstance(ids,list) or any(type(i) is not str or i not in lookup for i in ids)
                or len(set(ids)) != len(ids)):
            raise ValueError(f"Expected unique valid IDs in style.{key}")
    curtains, settings = style.get("curtains", []), style.get("settings", [])
    for key in curtains:
        win = windows[key]
        _curtains(kit, walls[win["wall"]], win, plan["clearHeight"])
    for key in settings:
        _settings(kit, tables[key])
    for fn, group, point in fixtures:
        fn(kit, group, point)
    return dict(curtains=curtains, settings=settings, panels=2*len(curtains), places=4*len(settings),
                **{k:len(style[k]) for k in ("sconces", "wreaths") if k in style})
