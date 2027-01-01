"""Editable architectural components, in metres. Call only in a working copy.
The signed-off dimensions live in the independent scene-reference.json.
"""
import json
import math
from mathutils import Vector
import bpy
import bmesh


def positive(value):
    if type(value) not in (int, float) or not math.isfinite(value) or not 0 < value < 1000:
        raise ValueError("Invalid metric dimension")
    return value


def wall_data(spec):
    """Build a local +X wall with real holes. The inner face lies at Y=0."""
    length, height, depth = [positive(spec[k]) for k in ("length", "height", "depth")]
    verts, faces, seen = [], [], set()

    def panel(x0, x1, z0, z1):
        if x1 == x0 or z1 == z0:
            return
        if not (0 <= x0 < x1 <= length and 0 <= z0 < z1 <= height):
            raise ValueError("Overlapping or out-of-range opening")
        start = len(verts)
        verts.extend((x, y, z) for z in (z0, z1) for y in (0, depth) for x in (x0, x1))
        faces.extend(tuple(start + i for i in f) for f in
                     ((0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)))

    last = 0
    for gap in sorted(spec["openings"], key=lambda g: g["offsetMm"]):
        if gap["id"] in seen or not isinstance(gap["id"], str) or not gap["id"]:
            raise ValueError("Each opening needs a unique ID")
        seen.add(gap["id"])
        a, b = gap["offsetMm"] / 1000, gap["sillMm"] / 1000
        right = a + positive(gap["widthMm"] / 1000)
        head = b + positive(gap["heightMm"] / 1000)
        if not (last <= a < right <= length and 0 <= b < head <= height):
            raise ValueError("Opening violates wall bounds or overlaps a neighbor")
        panel(last, a, 0, height)
        panel(a, right, 0, b)
        panel(a, right, head, height)
        last = right
    panel(last, length, 0, height)
    if not verts:
        raise ValueError("An opening cannot consume the whole wall")
    return verts, faces


def apply_patch(patch, dry_run=True):
    """Change one owned wall in memory. Dependent components must be rebuilt before delivery."""
    fields = {"op", "baseRevision", "wallId", "openingId", "sourceId", "offsetMm", "widthMm"}
    if set(patch) != fields or patch["op"] != "setOpening" or not patch["sourceId"]:
        raise ValueError("Expected an exact setOpening operation and a source")
    for field in ("baseRevision", "offsetMm", "widthMm"):
        if type(patch[field]) is not int or patch[field] < 0:
            raise ValueError("Use integer revision and millimetres")
    obj = bpy.context.scene.objects[patch["wallId"]]
    spec = json.loads(obj["relay_wall"])
    if obj.get("relay_id") != patch["wallId"] or spec["revision"] != patch["baseRevision"]:
        raise ValueError("Stale revision or object identity")
    opening, = [g for g in spec["openings"] if g["id"] == patch["openingId"]]
    delta = (patch["offsetMm"] - opening["offsetMm"]) / 1000
    opening.update({k: patch[k] for k in ("offsetMm", "widthMm", "sourceId")})
    verts, faces = wall_data(spec)
    spec["revision"] += 1
    if not dry_run:
        mesh = bpy.data.meshes.new(obj.name)
        mesh.from_pydata(verts, [], faces)
        mesh.update()
        for mat in obj.data.materials:
            mesh.materials.append(mat)
        obj.data = mesh
        obj["relay_wall"] = json.dumps(spec)
        obj["relay_needs_rebuild"] = patch["openingId"]
    return {"revision": spec["revision"], "dryRun": dry_run, "dx": delta, "rebuild": patch["openingId"], "wall": spec}


class SceneKit:
    def __init__(self):
        self.groups = {}
        self.materials = {}

    def material(self, name, rgb, rough=.55, metal=0, texture=None, bump=0, emit=0, opacity=1):
        if name in self.materials:
            raise ValueError("Duplicate material " + name)
        m = bpy.data.materials.new(name)
        m.diffuse_color = (*rgb, opacity)
        m.use_nodes = True
        nodes, links = m.node_tree.nodes, m.node_tree.links
        p = nodes.get("Principled BSDF")
        p.inputs["Base Color"].default_value = (*rgb, 1)
        p.inputs["Metallic"].default_value = metal
        p.inputs["Roughness"].default_value = rough
        p.inputs["Alpha"].default_value = opacity
        if emit:
            p.inputs["Emission Color"].default_value = (*rgb, 1)
            p.inputs["Emission Strength"].default_value = emit
        if texture:
            tex = nodes.new("ShaderNodeTexImage")
            tex.image = bpy.data.images.load(str(texture), check_existing=True)
            tex.location = (-640, 280)
            links.new(tex.outputs["Color"], p.inputs["Base Color"])
        if bump:
            n = nodes.new("ShaderNodeTexNoise")
            n.inputs["Scale"].default_value = 140
            n.location = (-670, -200)
            b = nodes.new("ShaderNodeBump")
            b.location = (-390, -80)
            b.inputs["Strength"].default_value = .3
            b.inputs["Distance"].default_value = bump
            links.new(tex.outputs["Color"] if texture else n.outputs["Fac"], b.inputs["Height"])
            links.new(b.outputs["Normal"], p.inputs["Normal"])
        self.materials[name] = m
        return m

    def mesh(self, group, name, verts, faces, mat, *, collision=False, bevel=0, smooth=False, uv_scale=None):
        data = bpy.data.meshes.new(name)
        data.from_pydata(verts, [], faces)
        data.update()
        obj = bpy.data.objects.new(name, data)
        if group not in self.groups:
            col = self.groups[group] = bpy.data.collections.new(group)
            bpy.context.scene.collection.children.link(col)
        self.groups[group].objects.link(obj)
        obj["relay_group"] = group
        obj["relay_id"] = obj.name
        obj["relay_collision"] = collision
        data.materials.append(self.materials[mat])
        if smooth:
            for poly in data.polygons:
                poly.use_smooth = True
        if bevel:
            mod = obj.modifiers.new("Edge radius", "BEVEL")
            mod.width = bevel
            mod.segments = 3
            mod.harden_normals = True
            obj.modifiers.new("Face normals", "WEIGHTED_NORMAL")
        if uv_scale:
            uv = data.uv_layers.new(name="UVMap")
            for poly in data.polygons:
                axes = [i for i in range(3) if i != max(range(3), key=lambda j: abs(poly.normal[j]))]
                axes.sort(key=lambda i: -max(abs(v[i]) for v in verts))
                for i in poly.loop_indices:
                    v = data.vertices[data.loops[i].vertex_index].co
                    uv.data[i].uv = (v[axes[0]] / uv_scale + .117 * len(self.groups[group].objects),
                                     v[axes[1]] / uv_scale + .293 * len(self.groups[group].objects))
        return obj

    def wall(self, name, spec, mat, origin=(0, 0, 0), yaw=0):
        obj = self.mesh(name, name, *wall_data(spec), mat, collision=True)
        obj.location = origin
        obj.rotation_euler.z = math.radians(yaw)
        obj["relay_wall"] = json.dumps(spec)
        return obj

    def box(self, group, name, center, size, mat, **opts):
        x, y, z = [positive(v) / 2 for v in size]
        verts = [(a, b, c) for c in (-z, z) for b in (-y, y) for a in (-x, x)]
        faces = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
        obj = self.mesh(group, name, verts, faces, mat, **opts)
        obj.location = center
        return obj

    def bar(self, group, name, a, b, radius, mat, sides=12, **opts):
        diff = Vector(b) - Vector(a)
        h = positive(diff.length) / 2
        verts = [(radius * math.cos(i*math.tau/sides), radius * math.sin(i*math.tau/sides), z)
                 for z in (-h, h) for i in range(sides)]
        faces = [(i, (i+1)%sides, (i+1)%sides+sides, i+sides) for i in range(sides)]
        faces += [tuple(reversed(range(sides))), tuple(range(sides, sides*2))]
        obj = self.mesh(group, name, verts, faces, mat, **opts)
        obj.location = (Vector(a)+Vector(b))*.5
        obj.rotation_euler = diff.to_track_quat("Z", "Y").to_euler()
        return obj

    def ball(self, group, name, center, radii, mat, segments=12, **opts):
        bm = bmesh.new()
        try:
            bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=max(4, segments//2), radius=1)
            bm.verts.index_update()
            verts = [tuple(v.co[i]*radii[i] for i in range(3)) for v in bm.verts]
            obj = self.mesh(group, name, verts, [tuple(v.index for v in f.verts) for f in bm.faces],
                            mat, smooth=True, **opts)
        finally:
            bm.free()
        obj.location = center
        return obj

    def camera(self, name, location, target, fov):
        data = bpy.data.cameras.new(name)
        data.lens = data.sensor_width / (2 * math.tan(math.radians(fov) / 2))
        obj = bpy.data.objects.new(name, data)
        bpy.context.scene.collection.objects.link(obj)
        obj.location = location
        obj.rotation_euler = (Vector(target)-Vector(location)).to_track_quat("-Z", "Y").to_euler()
        return obj
