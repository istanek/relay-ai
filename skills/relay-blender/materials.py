"""Seamless, deterministic PBR finishes for SceneKit. All images are packed into the blend."""
import hashlib
import json
import math
import re
import struct
import zlib

# sRGB, roughness, metallic, repeat in metres, relief, opacity, emission
PRESETS = {
    "oak":           ("#ac7946", .44, 0, 1.65,  .55, 1, 0),
    "walnut":        ("#73503a", .38, 0, 1.75,  .48, 1, 0),
    "pine":          ("#d5a96f", .51, 0, 1.80,  .62, 1, 0),
    "planks":        ("#b58a5c", .43, 0, 2.40,  .62, 1, 0),
    "fabric":        ("#b9ae98", .77, 0, .19,   .70, 1, 0),
    "velvet":        ("#25334b", .74, 0, .23,   .38, 1, 0),
    "leather":       ("#7b4734", .54, 0, .32,   .42, 1, 0),
    "plaster":       ("#ede5d7", .82, 0, .68,   .48, 1, 0),
    "concrete":      ("#999889", .77, 0, 1.50,  .76, 1, 0),
    "brushed_metal": ("#a9acae", .38, 1, .52,   .42, 1, 0),
    "steel":         ("#34383b", .43, .83, .67, .21, 1, 0),
    "brass":         ("#d7ad64", .31, 1, .77,   .28, 1, 0),
    "stone":         ("#a59785", .66, 0, 1.47,  .66, 1, 0),
    "marble":        ("#d7d2c8", .23, 0, 1.84,  .14, 1, 0),
    "tile":          ("#b7b2aa", .38, 0, 1.20,  .78, 1, 0),
    "slate":         ("#434951", .64, 0, 1.60,  .77, 1, 0),
    "brick":         ("#ac6245", .81, 0, 1.12,  .95, 1, 0),
    "glass":         ("#e0f6ff", .055, 0, 1,      0, .09, 0),
    "paint":         ("#d5d3c8", .48, 0, .47,   .14, 1, 0),
    "ceramic":       ("#faf5ed", .23, 0, .47,   .09, 1, 0),
    "plastic":       ("#cdcccc", .34, 0, .28,   .11, 1, 0),
    "light":         ("#fff0d4", .38, 0, 1,       0, 1, 5),
}
_FIELDS = ("color", "roughness", "metallic", "scale", "normal", "opacity", "emission")
_UNIFORM = {"glass", "light"}


def validate(palette):
    """Validate the entire palette before creating Blender data. No model-supplied paths or expressions."""
    if type(palette) is not dict or len(palette) > 128:
        raise ValueError("Provide up to 128 named finishes")
    result, pixels, seen = {}, 0, set()
    for name, spec in palette.items():
        if type(name) is not str or not re.fullmatch(r"[A-Za-z][A-Za-z0-9._-]{0,47}", name) or name.lower() in seen:
            raise ValueError("Duplicate or invalid material name " + str(name))
        seen.add(name.lower())
        if type(spec) is not dict or type(spec.get("preset")) is not str or spec["preset"] not in PRESETS:
            raise ValueError("Unknown material preset for " + name)
        if set(spec).difference(_FIELDS, ("preset", "resolution", "seed")):
            raise ValueError("Unknown material field in " + name)
        kind = spec["preset"]
        param = dict(zip(_FIELDS, PRESETS[kind]))
        param.update(resolution=512, seed=int(hashlib.sha256(name.encode()).hexdigest()[:7], 16))
        param.update(spec)
        if type(param["color"]) is not str or not re.fullmatch(r"#[a-fA-F0-9]{6}", param["color"]):
            raise ValueError("Expected #rrggbb in " + name)
        if type(param["resolution"]) is not int or param["resolution"] not in (128, 256, 512, 1024, 2048):
            raise ValueError("Texture resolution must be a power of two in 128..2048")
        if type(param["seed"]) is not int or not 0 <= param["seed"] < 2**31:
            raise ValueError("Invalid seed for " + name)
        for field in _FIELDS[1:]:
            v = param[field]
            low, high = {"normal": (0, 3), "scale": (.01, 100), "emission": (0, 10000)}.get(field, (0, 1))
            if type(v) not in (int, float) or not low <= v <= high or not math.isfinite(v):
                raise ValueError("Invalid " + field + " for " + name)
        if kind not in _UNIFORM:
            pixels += param["resolution"] ** 2
        result[name] = param
    if pixels > 16 * 1024 * 1024:
        raise ValueError("Use smaller textures or split this palette (16 megapixels per channel)")
    return result


def _linear(color):
    def decode(v):
        return v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4
    return tuple(decode(int(color[n:n+2], 16) / 255) for n in (1, 3, 5))


def _png(rgb):
    """RGB8 rows, top to bottom. No file or timestamp metadata."""
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    height, width, _ = rgb.shape
    body = b"".join(b"\0" + row.tobytes() for row in rgb)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">2I5B", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(body, 3)) + chunk(b"IEND", b""))


def _surface(spec):
    """Return linear albedo multiplier, unitless surface height and roughness offset on a torus."""
    import numpy as np
    n, kind = spec["resolution"], spec["preset"]
    rng = np.random.default_rng(spec["seed"])
    u = (np.arange(n, dtype=np.float32)[None, :] + .5) / n
    v = u.T
    tau = math.tau

    def axis(t, count):
        coord = t * count
        i = coord.astype(np.int32)
        f = coord - i.astype(np.float32)
        return i, (i + 1) % count, f*f*(3-2*f)

    def noise(nx, ny=None):
        nx, ny = min(nx, n), min(ny or nx, n)
        grid = rng.standard_normal((ny, nx), dtype=np.float32)
        x, xx, a = axis(u, nx)
        y, yy, b = axis(v, ny)
        return (grid[y, x]*(1-a) + grid[y, xx]*a)*(1-b) + (grid[yy, x]*(1-a) + grid[yy, xx]*a)*b

    grit = rng.standard_normal((n, n), dtype=np.float32)
    clouds = .64*noise(4) + .36*noise(9) + .19*noise(18) + .10*noise(37) + .05*noise(77)
    if kind in {"oak", "walnut", "pine", "planks"}:
        # Long fibres bend around periodic knots. Ring count is integral across the tile.
        shift = .011*noise(3, 6) + .002*noise(8, 16)
        knots = np.zeros_like(shift)
        for x, y in rng.random((4, 2), dtype=np.float32):
            dx = np.sin(math.pi*(u-x))
            dy = np.sin(math.pi*(v-y))
            r = dx*dx*24 + dy*dy*175
            shift += .058*dy*np.exp(-r*.125)
            knots += np.exp(-r*1.7)
        phase = v + shift
        rings = np.cos(tau*phase*{"pine": 24, "oak": 31, "walnut": 38, "planks": 44}[kind])
        bands = ((1+rings)*.5)**3
        fibres = noise(9, n//2)
        pores = np.maximum(0, noise(53, n) - .95)
        tone = 1.08 + .125*noise(3, 17) + .09*fibres + .039*grit - .20*bands - .39*knots - .18*pores
        relief = .042*fibres + .09*rings - .135*pores + .022*grit
        rough = .051*fibres + .038*grit
        if kind == "planks":
            # Stagger the short end joints by a third of a board between courses.
            row = (v*12).astype(int)
            along = 2*u + (row%3)/3
            board = rng.standard_normal((12, 2), dtype=np.float32)[row, along.astype(int)%2]
            edge = np.minimum((.5-np.abs(along%1-.5))/2, (.5-np.abs((v*12)%1-.5))/12)
            seam = np.clip(1 - edge/max(.0014, 1.25/n), 0, 1)
            tone *= np.clip(1 + .095*board - .59*seam, .22, 1.4)
            relief -= .46*seam
            rough += .25*seam
        return tone, relief, rough
    if kind in {"fabric", "velvet"}:
        # Cross-woven warp and weft. Keep enough samples per thread at preview resolution.
        period = n//8
        a, b = tau*period*u, tau*period*v
        warp = np.cos(a) * (.55 + .45*np.cos(b))
        weft = np.sin(b) * (.55 - .45*np.cos(a))
        weave = (warp+weft) * (.31 if kind == "velvet" else 1)
        return 1+.115*weave+.061*clouds+.092*grit, .22*weave+.066*grit, .08*grit
    if kind in {"brushed_metal", "brass", "steel"}:
        scratch = .71*noise(5, n) + .33*noise(44, n//2)
        return 1+.064*scratch+.017*grit, .14*scratch+.04*grit, .066*scratch+.024*clouds
    if kind in {"brick", "tile", "slate"}:
        brick = kind == "brick"
        cols, rows = (4, 12) if brick else ((4, 6) if kind == "slate" else (2, 2))
        y = v*rows
        x = u*cols + (.5*(np.floor(y)%2) if brick else 0)
        edge = np.minimum((.5-np.abs(x%1-.5))/cols, (.5-np.abs(y%1-.5))/rows)
        bevel = max(1.45/n, .004)
        body = np.clip((edge - (.004 if brick else .0012) + (clouds*.0019 if brick else 0))/bevel, 0, 1)
        body = body*body*(3-2*body)
        tile = rng.standard_normal((rows, cols), dtype=np.float32)[y.astype(int), x.astype(int)%cols]
        variation = .14 if brick else .07
        color = 1 + variation*(tile + clouds) + (.078 if brick else .02)*grit
        return color*body+(1-body)*.48, .62*body+.029*grit+.18*clouds, .23*(1-body)+.042*grit
    if kind in {"marble", "stone", "concrete"}:
        vein = np.exp(-np.abs(clouds+.23*np.sin(tau*(u+v)))*31)
        pores = np.maximum(grit-1.42, 0)
        marble = kind == "marble"
        tone = 1+.105*clouds - (.35 if marble else .06)*vein - (.019 if marble else .26)*pores
        return tone, .31*clouds-.19*pores-.11*vein, .057*clouds+.033*grit
    relief = noise(n//3)
    if kind == "leather":
        ridge = np.exp(-np.abs(noise(48)) * 6)
        return 1+.08*clouds-.13*ridge, .056*relief-.33*ridge, .052*relief
    return 1+.026*clouds+.017*grit, .095*relief+.043*grit, .039*relief+.02*clouds


def textures(spec):
    """Return ready-to-pack PNG byte streams. The +Y normal uses Blender's tangent convention."""
    import numpy as np
    if spec["preset"] in _UNIFORM:
        return
    tone, height, offset = _surface(spec)

    def rgb8(rgb):
        return np.rint(np.clip(rgb, 0, 1)*255).astype(np.uint8)

    linear = np.maximum(tone[:, :, None], .03)*np.asarray(_linear(spec["color"]), dtype=np.float32)
    color = np.where(linear <= .0031308, linear*12.92, 1.055*linear**(1/2.4)-.055)
    yield "base", _png(rgb8(color))
    del color, linear, tone
    rough = rgb8(spec["roughness"] + offset)
    yield "roughness", _png(np.repeat(rough[:, :, None], 3, axis=2))
    if spec["normal"] > 0:
        # Central differences wrap at the seam. Raster rows grow in the opposite direction to UV V.
        dx = (np.roll(height, 1, 1) - np.roll(height, -1, 1)) * spec["normal"]
        dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * spec["normal"]
        inv = .5 / np.sqrt(1 + dx*dx + dy*dy)
        yield "normal", _png(rgb8(np.stack((dx*inv+.5, dy*inv+.5, inv+.5), axis=-1)))


def _texture_node(tree, role, raw, size):
    import bpy
    digest = hashlib.sha256(raw).hexdigest()
    name = "Relay-" + role + "-" + digest[:24]
    image = bpy.data.images.new(name, width=size, height=size, alpha=False)
    image.filepath_raw = "//" + name + ".png"
    image.source = "FILE"
    image.pack(data=raw, data_len=len(raw))
    image.colorspace_settings.name = "sRGB" if role == "base" else "Non-Color"
    node = tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    node.label = "Relay " + role
    node.location = (-750, {"base": 350, "roughness": 30, "normal": -290}[role])
    return node, digest


def install(kit, palette):
    """Instantiate all materials after validation. The return value can be stored with the scene receipt."""
    specs = validate(palette)
    if {name.casefold() for name in kit.materials}.intersection(name.casefold() for name in specs):
        raise ValueError("Material already installed")
    result = {}
    for name, spec in specs.items():
        base = _linear(spec["color"])
        mat = kit.material(name, base, rough=spec["roughness"], metal=spec["metallic"],
                           emit=spec["emission"], opacity=spec["opacity"])
        mat["relay_pbr"] = json.dumps(spec, sort_keys=True)
        tree = mat.node_tree
        p = tree.nodes["Principled BSDF"]
        maps = {}
        for role, raw in textures(spec):
            node, maps[role] = _texture_node(tree, role, raw, spec["resolution"])
            if role == "normal":
                normal = tree.nodes.new("ShaderNodeNormalMap")
                normal.location = (-330, -290)
                tree.links.new(node.outputs["Color"], normal.inputs["Color"])
                tree.links.new(normal.outputs["Normal"], p.inputs["Normal"])
            else:
                tree.links.new(node.outputs["Color"], p.inputs["Base Color" if role == "base" else "Roughness"])
        result[name] = {"parameters": spec, "maps": maps}
    return result


def finalize(kit):
    """Apply real-scale box UVs to generated meshes only. Preserve authored mappings on explicit opt-out."""
    import bpy
    bpy.context.view_layer.update()
    units = bpy.context.scene.unit_settings.scale_length
    projected = kept = 0
    params = {m.name: json.loads(m["relay_pbr"]) for m in kit.materials.values() if m.get("relay_pbr")}
    for collection in kit.groups.values():
        for obj in collection.objects:
            if obj.type != "MESH":
                continue
            mesh = obj.data
            if len(mesh.materials) != 1 or not mesh.materials[0]:
                continue
            spec = params.get(mesh.materials[0].name)
            if not spec or spec["preset"] in _UNIFORM:
                continue
            if obj.get("relay_keep_uv") and mesh.uv_layers.active:
                kept += 1
                continue
            if mesh.users > 1:
                obj.data = mesh = mesh.copy()
            uv = mesh.uv_layers.get("Relay.PBR")
            if uv is None:
                uv = mesh.uv_layers.new(name="Relay.PBR")
            if uv is None:
                raise ValueError("No UV slot left on " + obj.name)
            mesh.uv_layers.active = uv
            uv.active_render = True
            scale = [abs(c)*units/spec["scale"] for c in obj.matrix_world.to_scale()]
            dims = [max(v[i] for v in obj.bound_box)-min(v[i] for v in obj.bound_box) for i in range(3)]
            grain = spec["preset"] in {"oak", "walnut", "pine", "brushed_metal", "steel", "brass"}
            planar = spec["preset"] in {"tile", "slate", "planks"}
            # Offset timber planks reproducibly while keeping masonry courses aligned.
            offset = hashlib.sha256(obj.get("relay_id", obj.name).encode()).digest() if grain else [0, 0]
            for poly in mesh.polygons:
                if planar and abs(poly.normal.z) > .999:
                    for index in poly.loop_indices:
                        co = obj.matrix_world @ mesh.vertices[mesh.loops[index].vertex_index].co
                        uv.data[index].uv = (co.x*units/spec["scale"], co.y*units/spec["scale"])
                    continue
                omit = max(range(3), key=lambda i: abs(poly.normal[i]))
                axes = [i for i in range(3) if i != omit]
                if grain:
                    axes.sort(key=lambda i: -dims[i]*scale[i])
                a, b = axes
                for index in poly.loop_indices:
                    co = mesh.vertices[mesh.loops[index].vertex_index].co
                    uv.data[index].uv = (co[a]*scale[a] + offset[0]/256, co[b]*scale[b] + offset[1]/256)
            projected += 1
    return {"projected": projected, "kept": kept}
