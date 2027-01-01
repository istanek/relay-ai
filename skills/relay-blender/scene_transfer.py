"""Export a saved, static Relay scene for scene_sync.py. No Blender file is modified.
Use -b --factory-startup --disable-autoexec FILE --python-exit-code 1 --python scene_transfer.py -- ID
The manifest and camera receipt are written beside the saved file. Only packed or local textures are used.
"""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile

import bpy
from mathutils import Vector


def packed(value):
    return json.dumps(value, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def write(path, raw):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        handle.write(raw)
    os.replace(handle.name, path)


def convert(point, k=100):
    return [round(x*k, 5) for x in (point.x, -point.y, point.z)]


def export_texture(image, folder):
    ext = {"JPEG": ".jpg", "PNG": ".png"}.get(image.file_format)
    if not ext:
        raise ValueError("Only JPEG and PNG textures are supported")
    if image.packed_file:
        raw = image.packed_file.data
    else:
        path = Path(bpy.path.abspath(image.filepath)).resolve(strict=True)
        if not path.is_relative_to(folder):
            raise ValueError("Pack external textures into the saved .blend or stage them in its folder")
        raw = path.read_bytes()
    name = digest(raw) + ext
    write(folder / name, raw)
    return name


def data_texture(socket, normal):
    """Only direct linear maps using UV0. Other shader combinations retain the approximation warning."""
    if not socket.is_linked:
        return
    link = socket.links[0]
    if normal:
        mapper = link.from_node
        if (mapper.type != "NORMAL_MAP" or mapper.space != "TANGENT" or mapper.uv_map
                or mapper.inputs["Strength"].is_linked or mapper.inputs["Strength"].default_value != 1
                or not mapper.inputs["Color"].is_linked):
            return
        link = mapper.inputs["Color"].links[0]
    node = link.from_node
    if (node.type == "TEX_IMAGE" and node.image and node.image.colorspace_settings.name == "Non-Color"
            and link.from_socket.name == "Color" and node.projection == "FLAT"
            and not node.inputs["Vector"].is_linked and node.extension == "REPEAT"):
        return node.image


def pbr(material, folder, warnings):
    if not material:
        raise ValueError("Empty material slot")
    nodes = material.node_tree.nodes if material.node_tree else []
    shaders = [node for node in nodes if node.type == "BSDF_PRINCIPLED"]
    proxies = [node for node in shaders if node.name == "Relay.PBR"]
    if proxies:
        p = proxies[0]
        warnings.append(material.name + ": using the explicit Relay.PBR export approximation")
    elif len(shaders) == 1:
        p = shaders[0]
    else:
        raise ValueError("Use one Principled shader or mark a Relay.PBR export shader: " + material.name)
    base = p.inputs["Base Color"]
    result = {"id": material.name, "color": list(base.default_value[:3]),
              "roughness": p.inputs["Roughness"].default_value, "metallic": p.inputs["Metallic"].default_value,
              "emission": p.inputs["Emission Strength"].default_value, "opacity": p.inputs["Alpha"].default_value}
    if base.is_linked:
        node = base.links[0].from_node
        if node.type != "TEX_IMAGE" or not node.image:
            raise ValueError("Bake base color before exporting: " + material.name)
        result["texture"] = export_texture(node.image, folder)
        result["color"] = [1, 1, 1]
    if result["emission"] and not p.inputs["Emission Color"].is_linked:
        tint = list(p.inputs["Emission Color"].default_value[:3])
        if tint != result["color"]:
            result["emissionColor"] = tint
    for channel in ("Normal", "Roughness", "Metallic", "Alpha", "Emission Strength"):
        if p.inputs[channel].is_linked:
            if channel in ("Normal", "Roughness"):
                image = data_texture(p.inputs[channel], channel == "Normal")
                if image:
                    result[channel.lower() + "Texture"] = export_texture(image, folder)
                    continue
            warnings.append(material.name + ": linked " + channel + " approximated")
    return result


def buffers(obj, world, data, materials, folder, warnings, scale):
    geo = obj.to_mesh()
    try:
        geo.calc_loop_triangles()
        normals = world.to_3x3().inverted().transposed()
        active = geo.uv_layers.active
        slots = {}
        for face in geo.loop_triangles:
            slot = face.material_index
            if slot not in slots:
                mat = obj.material_slots[slot].material
                if mat is None:
                    raise ValueError("Missing material on " + obj.name)
                if mat.name not in materials:
                    materials[mat.name] = pbr(mat, folder, warnings)
                name = obj.get("relay_group", obj.get("relay_id", obj.name))
                solid = bool(obj.get("relay_collision", False))
                uid = f"{name}.{mat.name}." + ("solid" if solid else "detail")
                slots[slot] = data.setdefault(uid, dict(id=uid, material=mat.name, collision=solid,
                    vertices=[], normals=[], uv0=[], triangles=[], cache={}))
            part = slots[slot]
            indices = []
            for index in face.loops:
                v = geo.loops[index].vertex_index
                point = convert(world @ geo.vertices[v].co, 100*scale)
                normal = convert((normals @ geo.corner_normals[index].vector).normalized(), 1)
                u, vcoord = active.data[index].uv if active else (0, 0)
                uv = [round(u, 6), round(1-vcoord, 6)]
                key = (*point, *normal, *uv)
                if key not in part["cache"]:
                    part["cache"][key] = len(part["vertices"])
                    for name, value in (("vertices", point), ("normals", normal), ("uv0", uv)):
                        part[name].append(value)
                indices.append(part["cache"][key])
            if len(set(indices)) == 3:
                part["triangles"].append(indices[::-1] if world.is_negative else indices)
    finally:
        obj.to_mesh_clear()


def export(scene_id):
    if not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_]{0,47}", scene_id):
        raise ValueError("Use an ASCII scene ID")
    if not bpy.app.background or not bpy.data.filepath or bpy.data.is_dirty:
        raise RuntimeError("Run on a clean saved copy in background Blender")
    source = Path(bpy.data.filepath).resolve(strict=True)
    file_hash = digest(source.read_bytes())
    folder = source.parent
    scene = bpy.context.scene
    graph = bpy.context.evaluated_depsgraph_get()
    scale = scene.unit_settings.scale_length
    meshes, materials, lights, warnings = {}, {}, [], []
    for inst in graph.object_instances:
        obj = inst.object
        if obj.hide_render or obj.get("relay_skip_export", False):
            continue
        if obj.get("relay_needs_rebuild"):
            raise ValueError("Rebuild opening dependents before export: " + obj.name)
        if obj.type in ("MESH", "CURVE", "FONT", "SURFACE"):
            buffers(obj, inst.matrix_world, meshes, materials, folder, warnings, scale)
        if obj.type == "LIGHT":
            light = obj.data
            if light.type not in ("POINT", "SPOT"):
                warnings.append(obj.name + ": converted to point")
            lights.append(dict(id=obj.name, location=convert(inst.matrix_world.translation, 100*scale),
                               color=list(light.color), lumens=obj.get("relay_lumens", light.energy*35),
                               radius=obj.get("relay_radius_cm", getattr(light, "shadow_soft_size", .1)*100*scale)))
            if light.type == "SPOT":
                outer = math.degrees(light.spot_size)/2
                if not 0 < outer <= 89:
                    raise ValueError("Spotlight cone out of range: " + obj.name)
                direction = inst.matrix_world.to_quaternion() @ Vector((0, 0, -1))
                lights[-1].update(type="spot", direction=convert(direction, 1),
                                  outerAngle=outer, innerAngle=outer*(1-light.spot_blend))
    for part in meshes.values():
        del part["cache"]
        part["hash"] = digest(packed(part))
    cam = scene.camera
    if not cam or cam.data.type != "PERSP" or cam.data.shift_x or cam.data.shift_y:
        raise ValueError("Use a centered perspective camera")
    render = scene.render
    if render.resolution_x < render.resolution_y or cam.data.sensor_fit == "VERTICAL" or render.pixel_aspect_x != render.pixel_aspect_y:
        raise ValueError("This adapter expects landscape, horizontal fit, square pixels")
    origin = cam.matrix_world.translation
    forward = cam.matrix_world.to_quaternion() @ Vector((0, 0, -1))
    camera = dict(id=cam.name, location=convert(origin, 100*scale), target=convert(origin+forward, 100*scale),
                  fov=math.degrees(cam.data.angle_x), width=render.resolution_x, height=render.resolution_y)
    start = scene.objects.get("Relay.PlayerStart")
    if not start:
        raise ValueError("Add Relay.PlayerStart at the capsule center, local +X forward")
    player = dict(location=convert(start.matrix_world.translation, 100*scale),
                  yaw=-math.degrees(start.matrix_world.to_euler().z))
    data = dict(version=1, sceneId=scene_id, camera=camera, player=player, lights=lights,
                materials=list(materials.values()), meshes=list(meshes.values()), warnings=warnings)
    data["revision"] = digest(packed(data))
    if digest(source.read_bytes()) != file_hash:
        raise ValueError("Saved file changed during export")
    payload = packed(data)
    write(folder / "scene.json", payload)
    receipt = dict(version=1, sceneId=scene_id, revision=data["revision"], camera=camera, blend=source.name, sha256=file_hash)
    receipt["manifestSha256"] = digest(payload)
    write(folder / "view.json", packed(receipt))
    print("RELAY_EXPORT", json.dumps(dict(receipt, meshes=len(meshes), materials=len(materials),
                                          triangles=sum(len(p["triangles"]) for p in meshes.values()), warnings=warnings)))


if __name__ == "__main__":
    export(sys.argv[sys.argv.index("--")+1])
