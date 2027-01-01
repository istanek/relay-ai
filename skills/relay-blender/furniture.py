"""Static parametric furniture for SceneKit. Coordinates are bottom centres in metres.
The catalogue and placement checks work in standard Python. Only build() needs Blender.
"""
from itertools import combinations
from math import cos, sin, radians, pi, isfinite
import re


DEFAULTS = {
    "sofa": (2.20, .90, .88), "armchair": (.90, .86, .94), "chair": (.48, .52, .90),
    "bench": (1.60, .47, .86), "stool": (.40, .40, .69), "table": (1.80, .90, .75),
    "coffee_table": (1.05, .60, .42), "desk": (1.40, .70, .75), "office_chair": (.66, .66, 1.10),
    "bed": (1.80, 2.10, 1.05), "nightstand": (.50, .45, .55), "wardrobe": (1.80, .60, 2.26),
    "dresser": (1.30, .50, .80), "bookshelf": (1.10, .36, 2.00), "kitchen": (2.40, .62, .91),
    "island": (1.80, .92, .91), "fridge": (.72, .70, 1.92), "oven": (.60, .60, .90),
    "sink": (.90, .62, 1.12), "floor_lamp": (.46, .46, 1.62), "pendant": (.42, .42, .86),
    "table_lamp": (.29, .29, .48), "rug": (2.40, 1.65, .015), "plant": (.55, .55, .88),
    "vase": (.18, .18, .32), "picture": (.80, .04, .55),
}
_LAMPS = {"floor_lamp": 12, "table_lamp": 6, "pendant": 18}
_PALETTE = {
    "oak": ((.44, .222, .086), dict(rough=.41, bump=.0005)),
    "steel": ((.032, .039, .05), dict(metal=.74, rough=.35)),
    "seat": ((.043, .103, .17), dict(bump=.0014, rough=.78)),
    "linen": ((.78, .68, .55), dict(bump=.001, rough=.76)),
    "brass": ((.59, .34, .12), dict(metal=.82, rough=.33)),
    "ceramic": ((.9, .88, .8), dict(rough=.23)),
    "stone": ((.22, .23, .216), dict(rough=.34, bump=.0005)),
    "glass": ((.13, .2, .24), dict(rough=.16, opacity=.43)),
    "sage": ((.116, .225, .111), dict(rough=.55)),
    "diffuser": ((1, .77, .5), dict(emit=2, rough=.42)),
}


def _number(value, low, high):
    return type(value) in (float, int) and low <= value <= high and isfinite(value)


def validate(items):
    """Validate item schema and apply defaults. Contact tests are separate, allowing layout repairs."""
    if not isinstance(items, list) or len(items) > 256:
        raise ValueError("Expected up to 256 furniture items")
    seen, result = set(), []
    for item in items:
        if not isinstance(item, dict) or set(item) - {"id", "kind", "at", "size", "yaw", "materials", "watts"}:
            raise ValueError("Unsupported furniture item or field")
        name, kind, pos = item.get("id"), item.get("kind"), item.get("at")
        if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,31}", name) or name.lower() in seen:
            raise ValueError("Use a unique ASCII furniture id (1 to 32 characters)")
        seen.add(name.lower())
        if not isinstance(kind, str) or kind not in DEFAULTS:
            raise ValueError(name + ": unknown furniture kind")
        if not isinstance(pos, (list, tuple)) or len(pos) != 3 or not all(_number(x, -1000, 1000) for x in pos):
            raise ValueError(name + ": expected at [x, y, z] in metres")
        yaw, size = item.get("yaw", 0), item.get("size", DEFAULTS[kind])
        if not _number(yaw, -360, 360):
            raise ValueError(name + ": expected yaw between -360 and 360 degrees")
        if not isinstance(size, (list, tuple)) or len(size) != 3 or not all(
                _number(x, .25*ref, 4*ref) for x, ref in zip(size, DEFAULTS[kind])):
            raise ValueError(name + ": each dimension must be within 0.25 to 4 times its catalogue size")
        mats = item.get("materials", {})
        if not isinstance(mats, dict) or set(mats) - _PALETTE.keys() or not all(
                isinstance(k, str) and k.isprintable() and 1 <= len(k.encode("utf8")) <= 63 for k in mats.values()):
            raise ValueError(name + ": invalid material mapping")
        spec = dict(id=name, kind=kind, at=list(pos), size=list(size), yaw=yaw, materials=dict(mats))
        if kind in _LAMPS:
            watts = item.get("watts", _LAMPS[kind])
            if not _number(watts, 0, 200):
                raise ValueError(name + ": expected watts from 0 to 200")
            spec["watts"] = watts
        elif "watts" in item:
            raise ValueError(name + ": only lamp items take watts")
        result.append(spec)
    return result


def _axes(spec):
    theta = radians(spec["yaw"])
    return ((cos(theta), sin(theta)), (-sin(theta), cos(theta)))


def bounds(item):
    """Conservative world-space envelope, including yaw and all visible details."""
    spec, = validate([item])
    (c, s), _ = _axes(spec)
    x, y, z = spec["at"]
    w, d, h = spec["size"]
    rx, ry = (abs(c)*w + abs(s)*d)/2, (abs(s)*w + abs(c)*d)/2
    return [[x-rx, y-ry, z], [x+rx, y+ry, z+h]]


def supports(parent, child, tolerance=.001):
    """Test whether a child's whole footprint fits a level rectangular top, including yaw."""
    if not _number(tolerance, 0, .1):
        raise ValueError("Invalid contact tolerance")
    a,b = validate([parent,child])
    dx,dy,dz = (c-p for c,p in zip(b["at"],a["at"]))
    if abs(dz-a["size"][2]) > tolerance+1e-8:
        return False
    for (u,v),dim in zip(_axes(a),a["size"]):
        distance = abs(dx*u+dy*v)
        extent = sum(abs(c*u+s*v)*side/2 for (c,s),side in zip(_axes(b),b["size"]))
        if distance+extent > dim/2+tolerance+1e-8:
            return False
    return True


def _overlap(a, b, clearance):
    z0, z1 = a["at"][2], b["at"][2]
    if min(z0+a["size"][2], z1+b["size"][2]) <= max(z0, z1) + 1e-8:
        return False
    if ("rug" == a["kind"]) != ("rug" == b["kind"]) and abs(z0-z1) <= 1e-8:
        return False
    # Separating-axis test on the two yawed rectangles. Tangency is allowed.
    dx, dy = a["at"][0]-b["at"][0], a["at"][1]-b["at"][1]
    aa, bb = _axes(a), _axes(b)
    for ux, uy in aa + bb:
        span = sum(abs(c*ux + s*uy)*width/2 for axes, spec in ((aa,a), (bb,b))
                   for (c,s), width in zip(axes, spec["size"]))
        if abs(dx*ux + dy*uy) >= span + clearance - 1e-8:
            return False
    return True


def conflicts(items, clearance=0):
    """Pairs requiring relocation, in input order. Clearance is a horizontal margin in metres."""
    if not _number(clearance, 0, 10):
        raise ValueError("Invalid horizontal clearance")
    return [[a["id"], b["id"]] for a,b in combinations(validate(items), 2) if _overlap(a, b, clearance)]


class _Piece:
    """One named collection and editable pivot. Geometry uses local, physical dimensions."""
    def __init__(self, kit, spec):
        import bpy
        self.kit, self.spec = kit, spec
        self.w, self.d, self.h = spec["size"]
        self.kind = spec["kind"]
        self.group = "F." + spec["id"]
        self.parts = 0
        self.root = bpy.data.objects.new(self.group, None)
        self.root.location = spec["at"]
        self.root.rotation_euler.z = radians(spec["yaw"])
        self.root.empty_display_size = .08
        self.root["relay_id"] = self.group
        self.root["relay_kind"] = self.kind

    def _name(self, part):
        self.parts += 1
        return f"{self.group}.{part}.{self.parts:03d}"

    def mat(self, key):
        return self.spec["materials"].get(key, key)

    def attach(self, obj):
        obj.parent = self.root
        return obj

    def box(self, part, center, size, color="oak", radius=.003, solid=True):
        return self.attach(self.kit.box(self.group, self._name(part), center, size, self.mat(color),
                           bevel=min(radius, .46*min(size)), collision=solid, uv_scale=1.6))

    def rod(self, part, a, b, radius, color="steel", solid=False):
        return self.attach(self.kit.bar(self.group, self._name(part), a, b, radius, self.mat(color),
                           sides=16, collision=solid, uv_scale=1.6))

    def mesh(self, part, vertices, faces, color, solid=False):
        return self.attach(self.kit.mesh(self.group, self._name(part), vertices, faces,
                           self.mat(color), smooth=True, collision=solid, uv_scale=1.6))

    def lathe(self, part, profile, color, solid=False, open_ends=False):
        """Profile of elliptical rings in (width, depth, elevation). End caps are explicit."""
        n = 32
        verts = [(w*cos(i*pi*2/n)/2, d*sin(i*pi*2/n)/2, z) for w,d,z in profile for i in range(n)]
        faces = [(j+i, j+(i+1)%n, j+n+(i+1)%n, j+n+i)
                 for j in range(0, len(verts)-n, n) for i in range(n)]
        if not open_ends:
            faces += [tuple(reversed(range(n))), tuple(range(len(verts)-n, len(verts)))]
        return self.mesh(part, verts, faces, color, solid)

    def trim(self, center, size, radius, thickness, color):
        """Continuous rounded piping around a cushion or rug."""
        width, depth = size
        verts, faces = [], []
        for i, (sx,sy) in enumerate(((1,1),(-1,1),(-1,-1),(1,-1))):
            for j in range(6):
                a = (i+j/5)*pi/2
                for m in range(6):
                    r = radius + thickness*cos(m*pi/3)
                    verts.append(((width/2-radius)*sx+r*cos(a), (depth/2-radius)*sy+r*sin(a),
                                  thickness*sin(m*pi/3)))
        for j in range(0, len(verts), 6):
            k = (j+6) % len(verts)
            for i in range(6):
                u = (i+1)%6
                faces.append((j+i, k+i, k+u, j+u))
        self.mesh("welt", verts, faces, color).location = center

    def feet(self, height, color="oak"):
        w, d = self.w, self.d
        r = min(.029, .042*w, .042*d)
        for sx in (-1,1):
            for sy in (-1,1):
                self.rod("foot", (.4*w*sx, .4*d*sy, 0), (.4*w*sx, .4*d*sy, height),
                         r, color, True)

    def panel(self, part, x, y, z, width, depth, height, color, pull=True):
        self.box(part, (x,y,z), (width,depth,height), color)
        if pull:
            self.box("pull", (x,y-depth,z), (.32*width,depth,.08*height), "brass", .004, False)

    def lounge(self):
        w,d,h = self.w, self.d, self.h
        count = 1 if self.kind == "armchair" else max(2, min(5, round(w/.72)))
        self.feet(.16*h)
        self.box("base", (0,0,.225*h), (.96*w,.96*d,.17*h), "seat", .045)
        self.box("back", (0,.404*d,.615*h), (.95*w,.192*d,.77*h), "seat", .065)
        arm = min(.16*w, .18*d)
        for sign in (-1,1):
            self.box("arm", (sign*(w-arm)/2,-.035*d,.445*h), (arm,.93*d,.58*h), "seat", .071)
        pitch = (w-2*arm)/count
        for i in range(count):
            x = pitch*(i-(count-1)/2)
            self.box("seat", (x,-.09*d,.409*h), (.991*pitch,.807*d,.206*h), "seat", .048)
            self.trim((x,-.09*d,.426*h), (.983*pitch,.803*d), min(.043,.13*d,.1*pitch),
                      min(.0022,.004*d), "linen")
            self.box("pillow", (x,.243*d,.735*h), (.986*pitch,.195*d,.5*h), "seat", .083)
            if i in (0, count-1):
                shift = .151*pitch*(1 if i else -1)
                self.box("bolster", (x+shift,.065*d,.673*h), (.60*pitch,.18*d,.337*h),
                         "linen" if not i else "sage", .067, False)

    def table(self):
        w,d,h = self.w, self.d, self.h
        self.box("slab", (0,0,.972*h), (w,d,.056*h), "stone" if self.kind == "coffee_table" else "oak", .01)
        for sign in (-1,1):
            x = .39*w*sign
            for y in (-.38*d,.38*d):
                self.box("post", (x,y,.472*h), (.042*w,.064*d,.944*h), "steel")
            for z in (.026*h,.918*h):
                self.box("sled", (x,0,z), (.042*w,.816*d,.052*h), "steel")
        if self.kind == "desk":
            self.box("drawer", (.21*w,0,.858*h), (.32*w,.87*d,.17*h))
            self.panel("drawerFace", .21*w, -.45*d, .858*h, .32*w, .027*d, .16*h, "linen")
        else:
            self.box("stretcher", (0,0,.89*h), (.79*w,.078*d,.105*h), "oak")

    def chair(self):
        w,d,h = self.w, self.d, self.h
        stool = self.kind == "stool"
        top = h if stool else .514*h
        self.feet(.91*top)
        self.box("apron", (0,-.015*d,.858*top), (.94*w,.867*d,.135*top), "oak")
        self.box("seat", (0,-.049*d,.949*top), (w,.902*d,.102*top), "seat", .036)
        if stool:
            for y in (-.401*d,.401*d):
                self.rod("rest", (-.41*w,y,.34*h), (.41*w,y,.34*h), min(.016,.043*d), "brass")
            return
        columns = max(2, min(5, round(w/.73)+1))
        for i in range(columns):
            x = (i/(columns-1)-.5)*.775*w
            self.box("stile", (x,.424*d,.702*h), (min(.08*w,.044),.103*d,.53*h), "oak")
        # A shallow, bent plywood back with rounded vertical edges.
        verts, faces = [], []
        for i in range(19):
            u = (i-9)/9
            for z in (.772, 1):
                verts.append((.471*w*u, (.445-.037*u*u)*d, (z-.017*u*u)*h))
            if i:
                v = i*2
                faces.append((v-2,v,v+1,v-1))
        back = self.mesh("back", verts, faces, "oak", True)
        back.modifiers.new("Plywood", "SOLIDIFY").thickness = min(.052*d,.028*w)
        edge = back.modifiers.new("Edge", "BEVEL")
        edge.width, edge.segments = .012*min(w,d), 3
        for sign in (-1,1):
            self.rod("dowel", (sign*.387*w,.475*d,.889*h), (sign*.387*w,.484*d,.889*h),
                     min(.008,.04*h), "brass")

    def office(self):
        w,d,h = self.w, self.d, self.h
        self.rod("piston", (0,0,.06*h), (0,0,.41*h), .057*min(w,d), "steel", True)
        for i in range(5):
            a = i*2*pi/5
            x,y = .411*w*cos(a), .411*d*sin(a)
            self.rod("spoke", (0,0,.125*h), (x,y,.081*h), min(.019,.032*w,.032*d))
            self.box("wheel", (x,y,.039*h), (.096*w,.112*d,.078*h), "steel", .025)
        self.box("seat", (0,-.042*d,.421*h), (.83*w,.77*d,.086*h), "seat", .046)
        self.box("spine", (0,.38*d,.62*h), (.135*w,.142*d,.43*h), "steel", .024)
        self.box("back", (0,.329*d,.711*h), (.767*w,.168*d,.432*h), "seat", .077)
        self.box("head", (0,.327*d,.947*h), (.51*w,.184*d,.106*h), "seat", .051)
        for sign in (-1,1):
            self.box("brace", (.44*w*sign,0,.49*h), (.067*w,.09*d,.181*h), "steel")
            self.box("arm", (.44*w*sign,0,.586*h), (.115*w,.469*d,.041*h), "steel", .016)

    def bed(self):
        w,d,h = self.w, self.d, self.h
        self.feet(.155*h)
        self.box("foundation", (0,0,.215*h), (w,d,.175*h), "oak", .024)
        self.box("headboard", (0,.467*d,.62*h), (w,.066*d,.76*h), "oak", .028)
        self.box("tufted", (0,.42*d,.659*h), (.931*w,.061*d,.573*h), "seat", .047)
        self.box("mattress", (0,-.047*d,.41*h), (.958*w,.89*d,.237*h), "linen", .067)
        self.box("duvet", (0,-.145*d,.551*h), (.984*w,.68*d,.154*h), "linen", .085)
        self.box("quilt", (0,-.33*d,.612*h), (.978*w,.248*d,.074*h), "sage", .042)
        n = 2 if w > 1.25 else 1
        for i in range(n):
            x = (i-(n-1)/2)*.94*w/n
            self.box("pillow", (x,.296*d,.584*h), (.878*w/n,.196*d,.143*h), "linen", .069, False)

    def storage(self):
        w,d,h = self.w, self.d, self.h
        if self.kind == "bookshelf":
            self.box("lining", (0,.466*d,.50*h), (.96*w,.068*d,h), "stone")
            for sign in (-1,1):
                self.box("side", (.485*w*sign,0,.50*h), (.03*w,d,h))
            rows = max(2, min(8, round(h/.349)))
            pitch = .98*h/rows
            for i in range(rows+1):
                self.box("shelf", (0,0,.01*h+i*pitch), (.94*w,d,.02*h))
                if i == rows:
                    break
                for j in range(5+i%4):
                    height = pitch*(.65+.045*((i+j*2)%4))
                    x = w*(-.41+.065*j)*(1 if i%2 else -1)
                    self.box("volume", (x,-.06*d,.02*h+i*pitch+height/2), (.056*w,.66*d,height),
                             ("sage","seat","linen","oak","steel")[(i+j)%5], .003, False)
            return
        self.box("toe", (0,0,.044*h), (.84*w,.84*d,.088*h), "steel")
        self.box("carcase", (0,.046*d,.53*h), (w,.908*d,.903*h))
        self.box("cap", (0,0,.983*h), (w,d,.034*h), "oak", .006)
        if self.kind == "wardrobe":
            columns = max(2, min(8, round(w/.5)))
            for i in range(columns):
                x = (i-(columns-1)/2)*.963*w/columns
                self.panel("door", x, -.429*d, .526*h, .948*w/columns, .042*d, .868*h, "linen", False)
                self.box("pull", (x+.348*w/columns*(1 if i%2 == 0 else -1),-.464*d,.46*h),
                         (.016*w/columns,.043*d,.205*h), "brass", .004, False)
        else:
            rows, columns = (3,2) if self.kind == "dresser" else (2,1)
            for i in range(columns):
                for j in range(rows):
                    x = .97*w*(i-(columns-1)/2)/columns
                    self.panel("drawer", x, -.43*d, (.095+.862*(j+.5)/rows)*h, .957*w/columns,
                               .043*d, .838*h/rows, "oak")

    def kitchen(self):
        w,d,h = self.w, self.d, self.h
        sink = self.kind == "sink"
        top = h*.80 if sink else h
        self.box("kick", (0,0,.059*top), (.93*w,.798*d,.118*top), "steel")
        self.box("frame", (0,.029*d,.532*top), (.969*w,.869*d,.837*top))
        count = 2 if sink else max(2,min(8,round(w/.60)))
        for i in range(count):
            x = .965*w*(i-(count-1)/2)/count
            rows = 1 if sink or i%2 else 3
            for j in range(rows):
                self.panel("door", x,-.43*d,(.123+.827*(j+.5)/rows)*top,.957*w/count,.042*d,
                           .801*top/rows,"sage" if self.kind != "island" else "oak")
        if not sink:
            self.box("counter", (0,0,.975*top), (w,d,.05*top), "stone", .007)
            return
        for sign in (-1,1):
            self.box("counter", (sign*.396*w,0,.975*top), (.208*w,d,.05*top), "stone")
            self.box("counter", (0,sign*.391*d,.975*top), (.584*w,.218*d,.05*top), "stone")
        self.box("basin", (0,0,.952*top), (.584*w,.563*d,.014*top), "steel")
        for p,q in (((0,.365*d,top),(0,.365*d,.989*h)),
                    ((0,.365*d,.989*h),(0,.075*d,.989*h)),
                    ((0,.075*d,.989*h),(0,.075*d,.93*h))):
            self.rod("tap", p,q, min(.01*h,.03*d), "brass")

    def appliance(self):
        w,d,h = self.w, self.d, self.h
        self.box("housing", (0,.05*d,.5*h), (w,.90*d,h), "steel", .015)
        if self.kind == "fridge":
            for z, height in ((.172,.33),(.67,.65)):
                self.panel("door", 0,-.425*d,z*h,.984*w,.053*d,height*h,"ceramic",False)
                self.box("handle", (-.389*w,-.476*d,z*h), (.041*w,.048*d,.54*height*h), "steel", .012, False)
            return
        self.panel("drawer", 0,-.425*d,.139*h,.97*w,.048*d,.252*h,"steel")
        self.box("ovenDoor", (0,-.425*d,.538*h), (.97*w,.052*d,.51*h), "stone")
        self.box("glaze", (0,-.453*d,.503*h), (.83*w,.006*d,.348*h), "glass", .002, False)
        self.box("pull", (0,-.475*d,.738*h), (.896*w,.048*d,.042*h), "steel", .007, False)
        self.box("controls", (0,-.425*d,.882*h), (.969*w,.051*d,.144*h), "stone")
        for i in range(4):
            x = (.232*i-.348)*w
            self.rod("control", (x,-.448*d,.885*h), (x,-.473*d,.885*h), min(.034*w,.046*h), "brass")
        for sx in (-1,1):
            for sy in (-1,1):
                self.rod("hob", (sx*.22*w,sy*.225*d,.994*h), (sx*.22*w,sy*.225*d,h),
                         .162*min(w,d), "stone")

    def linear_pendant(self):
        """A low-profile timber and steel bar suspended between two cable grips."""
        import bpy
        w,d,h = self.w, self.d, self.h
        body = min(.085, .68*d, .2*h)
        cap = min(.03, .065*h)
        watts = self.spec["watts"]
        self.box("canopy", (0,0,h-cap/2), (.72*w,.61*d,cap), "steel", .004, False)
        for sign in (-1,1):
            x = sign*.308*w
            self.rod("cord", (x,0,body), (x,0,h-cap), min(.0022,.02*d))
            for z in (body,h-cap-.18*body):
                self.rod("grip", (x,0,z), (x,0,z+.18*body), .084*body, "brass")
        self.box("frame", (0,0,.92*body), (w,d,.16*body), "steel", .003, False)
        self.box("trim", (0,0,.626*body), (.994*w,.97*d,.428*body), "oak", .003, False)
        self.box("rim", (0,0,.36*body), (w,d,.104*body), "steel", .002, False)
        self.box("diffuser", (0,0,.184*body), (.96*w,.89*d,.248*body),
                 "diffuser" if watts else "ceramic", .005, False)
        for sign in (-1,1):
            self.box("endcap", (sign*.49*w,0,.154*body), (.02*w,d,.308*body), "steel", .002, False)
        # A row of emitters preserves the footprint when exporting to point-light-only targets.
        if watts:
            for x in (-w*.32,0,w*.32):
                name = self._name("key")
                light = bpy.data.lights.new(name, "POINT")
                light.energy = watts/3
                light.color = (1,.717,.461)
                light.shadow_soft_size = .21*d
                obj = self.attach(bpy.data.objects.new(name, light))
                self.kit.groups[self.group].objects.link(obj)
                obj.location = (x,0,.01*body)
                obj["relay_id"] = name
                obj["relay_lumens"] = watts*38/3

    def lamp(self):
        import bpy
        w,d,h = self.w, self.d, self.h
        pendant = self.kind == "pendant"
        if pendant and w >= 2.5*d:
            return self.linear_pendant()
        z0,z1 = (0,.39*h) if pendant else ((.78*h,h) if self.kind=="floor_lamp" else (.54*h,h))
        thickness = min(w,d)*.012
        if pendant:
            self.rod("cord", (0,0,z1), (0,0,.988*h), thickness)
            self.rod("canopy", (0,0,.968*h), (0,0,h), .114*min(w,d))
        else:
            self.lathe("plinth", [(.69*w,.69*d,0),(.69*w,.69*d,.028*h),(.602*w,.602*d,.038*h)], "steel", True)
            self.rod("stem", (0,0,.034*h), (0,0,z1), .032*min(w,d), "brass", True)
        self.lathe("shade", [(w,d,z0),(.711*w,.711*d,z1),(.681*w,.681*d,z1),
                              (.97*w,.97*d,z0)], "linen", not pendant, open_ends=True)
        self.rod("hub", (0,0,z1-(z1-z0)*.155), (0,0,z1), .072*min(w,d), "brass")
        for sign in (-1,1):
            self.rod("brace", (0,0,z1-.035*(z1-z0)), (sign*.35*w,0,z1-.035*(z1-z0)),
                     min(thickness*.54,.032*(z1-z0)))
        lamp = self.spec["watts"]
        self.rod("bulb", (0,0,z0+.195*(z1-z0)), (0,0,z0+.245*(z1-z0)), .436*min(w,d), "diffuser" if lamp else "ceramic")
        if lamp:
            name = self._name("key")
            light = bpy.data.lights.new(name, "POINT")
            obj = self.attach(bpy.data.objects.new(name, light))
            self.kit.groups[self.group].objects.link(obj)
            light.energy = lamp
            light.shadow_soft_size = .118*min(w,d)
            light.color = (1,.717,.461)
            obj.location = (0,0,z0+.05*(z1-z0))
            obj["relay_id"] = name
            obj["relay_lumens"] = lamp*38

    def rug(self):
        w,d,h = self.w,self.d,self.h
        self.box("carpet", (0,0,.4*h), (w,d,.8*h), "linen", .012, False)
        self.box("field", (0,0,.845*h), (.933*w,.892*d,.14*h), "seat", .004, False)
        for i in range(3):
            self.trim((0,0,(.81 if not i else .928)*h), ((.975-i*.051)*w,(.966-i*.069)*d),
                      .017*min(w,d),.072*h,"sage" if i<2 else "linen")

    def decor(self):
        w,d,h = self.w,self.d,self.h
        if self.kind == "picture":
            for sign in (-1,1):
                self.box("stile",(.48*w*sign,0,.5*h),(.04*w,d,h),"oak", .003, False)
                self.box("rail",(0,0,(.5+.48*sign)*h),(.92*w,d,.04*h),"oak", .003, False)
            self.box("mat",(0,-.23*d,.5*h),(.92*w,.29*d,.92*h),"linen", .002, False)
            for i, tone in enumerate(("stone", "sage", "seat", "brass")):
                vert = []
                for n in range(42):
                    x = n/41
                    z = .72-.118*i+.061*sin(8*x+i*2)+.023*sin(14*x)
                    y = -(.38+i*.018)*d
                    vert.extend([((x-.5)*.8*w,y,.14*h),((x-.5)*.8*w,y,z*h)])
                self.mesh("ridge", vert, [(n,n+2,n+3,n+1) for n in range(0,82,2)], tone)
        elif self.kind == "vase":
            self.lathe("vessel", [(a*w,a*d,b*h) for a,b in (
                (.51,0),(.71,.02),(.922,.17),(1,.41),(.907,.559),(.436,.76),(.387,.86),
                (.387,.976),(.433,.986),(.433,1),(.323,1),(.323,.72),(.393,.55),(.393,.29))], "ceramic")
        else:
            self.lathe("cachepot", [(a*w,a*d,b*h) for a,b in (
                (.489,0),(.732,.291),(.766,.291),(.766,.343),(.706,.343),(.706,.288))], "ceramic", True)
            self.rod("soil",(0,0,.287*h),(0,0,.311*h),.328*min(w,d),"stone")
            for i in range(19):
                a, t = i*2.39996, i/18
                u,v = cos(a),sin(a)
                x,y = u*w*(.424-.35*t),v*d*(.424-.35*t)
                z = (.522+.475*t)*h
                self.rod("stem",(0,0,.309*h),(x*.4,y*.4,z*.784),min(w,d)*.004,"sage")
                verts, faces = [],[]
                for j in range(9):
                    f = j/8
                    half = max(.001, .084*sin(pi*f))
                    for side in (-1,0,1):
                        verts.append((x*(.4+.6*f)-v*w*half*side,y*(.4+.6*f)+u*d*half*side,
                                      z*(.784+.216*f)+h*half*(1.02-.71*t-.2*abs(side))))
                    if j:
                        n = j*3
                        faces += [(n-3,n,n+1,n-2),(n-2,n+1,n+2,n-1)]
                leaf = self.mesh("leaf", verts, faces, "sage")
                leaf.modifiers.new("Leaf thickness", "SOLIDIFY").thickness = min(w,d,h)*.001

    def create(self):
        render = {
            "sofa": self.lounge, "armchair": self.lounge, "chair": self.chair, "bench": self.chair,
            "stool": self.chair, "table": self.table, "coffee_table": self.table, "desk": self.table,
            "office_chair": self.office, "bed": self.bed, "nightstand": self.storage, "dresser": self.storage,
            "wardrobe": self.storage, "bookshelf": self.storage, "island": self.kitchen,
            "kitchen": self.kitchen, "sink": self.kitchen, "oven": self.appliance, "fridge": self.appliance,
            "pendant": self.lamp, "floor_lamp": self.lamp, "table_lamp": self.lamp, "rug": self.rug,
            "plant": self.decor, "vase": self.decor, "picture": self.decor,
        }
        render[self.kind]()
        self.kit.groups[self.group].objects.link(self.root)
        return dict(**self.spec, group=self.group, parts=self.parts, bounds=bounds(self.spec))


def build(kit, items):
    """Emit the whole set into fresh collections. Reject invalid requests before touching Blender."""
    import bpy
    specs = validate(items)
    overlaps = conflicts(specs)
    if overlaps:
        raise ValueError(f"Furniture overlap: {overlaps[:5]}")
    occupied = {name.casefold() for name in kit.groups}
    for collection in (bpy.data.collections,bpy.data.objects):
        occupied.update(".".join(obj.name.casefold().split(".")[:2]) for obj in collection
                        if obj.name[:2].lower() == "f.")
    for item in specs:
        group = "F." + item["id"]
        if group.casefold() in occupied:
            raise ValueError("Existing furniture group: " + group)
        for key in item["materials"].values():
            if key not in kit.materials and key not in _PALETTE:
                raise ValueError("Unknown material: " + key)
    if not specs:
        return []
    for key, (rgb, kwargs) in _PALETTE.items():
        if key not in kit.materials:
            kit.material(key, rgb, **kwargs)
    result = [_Piece(kit, item).create() for item in specs]
    bpy.context.view_layer.update()
    return result
