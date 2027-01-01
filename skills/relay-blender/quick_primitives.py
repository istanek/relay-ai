"""Blender 5.x. Direct data API primitives for dense, generated scenes.

Create one Primitives instance per build. Objects share template meshes by
shape, dimensions and material. Make the mesh single-user before editing it.
"""
import bpy
import bmesh
from mathutils import Matrix


class Primitives:
    def __init__(self):
        self.templates = {}

    def _object(self, collection, name, location, material, shape, create):
        key = (shape, material)
        mesh = self.templates.get(key)
        if mesh is None:
            bm = bmesh.new()
            try:
                create(bm)
                mesh = bpy.data.meshes.new(name)
                bm.to_mesh(mesh)
                mesh.update()
            finally:
                bm.free()
            if material is not None:
                mesh.materials.append(material)
            self.templates[key] = mesh
        obj = bpy.data.objects.new(name, mesh)
        collection.objects.link(obj)
        obj.location = location
        return obj

    def cube(self, collection, name, location, dimensions, material, bevel=0):
        def create(bm):
            bmesh.ops.create_cube(bm, size=1, matrix=Matrix.Diagonal((*dimensions, 1)))
        obj = self._object(collection, name, location, material, ("box", *dimensions), create)
        if bevel:
            mod = obj.modifiers.new("Soft edges", "BEVEL")
            mod.width = bevel
            mod.segments = 2
            obj.modifiers.new("Weighted normals", "WEIGHTED_NORMAL")
        return obj

    def uv_sphere(self, collection, name, location, scale, material, segments=16, rings=8):
        def create(bm):
            bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=rings, radius=1)
        obj = self._object(collection, name, location, material, ("sphere", segments, rings), create)
        obj.scale = scale
        return obj

    def cylinder(self, collection, name, location, radius, depth, material, rotation=(0, 0, 0), vertices=16):
        def create(bm):
            bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=vertices,
                                  radius1=radius, radius2=radius, depth=depth)
        key = ("cylinder", vertices, radius, depth)
        obj = self._object(collection, name, location, material, key, create)
        obj.rotation_euler = rotation
        return obj
