"""Visible camera bounds for named Blender mesh groups. Import in background Blender.

Uses evaluated meshes and a perspective camera in the active scene. All mesh triangles
are opaque. Inspect render-only modifiers, transparency, volumes, curves and motion
blur separately. Names must come from inspected geometry, never photo captions.
"""
from bisect import bisect_right
from math import ceil, floor

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils.bvhtree import BVHTree


def _geometry(scene, camera, width, height, groups, material_map=None):
    """Project actual evaluated mesh vertices. Use the same triangles for first-hit tests."""
    graph = bpy.context.evaluated_depsgraph_get()
    names, ends, verts, triangles = [], [], [], []
    envelopes = {}
    prefixes = tuple(p for group in groups for p in group)
    near, far = camera.data.clip_start, camera.data.clip_end
    for instance in graph.object_instances:
        obj = instance.object
        if obj.type != "MESH" or obj.hide_render or not obj.visible_camera:
            continue
        name, matrix, data = obj.name, instance.matrix_world.copy(), obj.data
        start = len(verts)
        verts.extend(matrix @ v.co for v in data.vertices)
        data.calc_loop_triangles()
        triangles.extend((start+a,start+b,start+c) for a,b,c in (tri.vertices for tri in data.loop_triangles))
        if material_map is not None:
            ids, layers = material_map
            slots = [ids.setdefault(s.material.name, len(ids)) if s.material else -1 for s in obj.material_slots]
            if len(slots)<=1:
                layers.extend((slots or [-1])*len(data.loop_triangles))
            else:
                import numpy as np
                indices=np.empty(len(data.loop_triangles),dtype=np.int32)
                data.loop_triangles.foreach_get("polygon_index",indices)
                faces=np.empty(len(data.polygons),dtype=np.int32)
                data.polygons.foreach_get("material_index",faces)
                layers.extend(np.take(slots+[-1],faces[indices],mode="clip").tolist())
        ends.append(len(triangles))
        names.append(name)
        if name.startswith(prefixes):
            rect = envelopes.setdefault(name,[width,height,0,0])
            outside_near = outside_far = True
            clipped = False
            for point in verts[start:]:
                u, v, depth = world_to_camera_view(scene,camera,point)
                outside_near &= depth <= near
                outside_far &= depth >= far
                if not near < depth < far:
                    clipped = True
                    continue
                x,y = u*width,(1-v)*height
                rect[0],rect[1] = min(rect[0],x),min(rect[1],y)
                rect[2],rect[3] = max(rect[2],x),max(rect[3],y)
            # A floor often surrounds the camera. Its projected vertices alone cannot
            # bound a clipped face. Use conservative search bounds and let the existing
            # near/far-limited first-hit rays find the exact visible pixel centres.
            if clipped and not (outside_near or outside_far):
                rect[:]=[0,0,width,height]
    tree = BVHTree.FromPolygons(verts,triangles,all_triangles=True)
    return envelopes, names, ends, tree


def _first_hit(scene, camera, width, height, names, ends, tree, layers=None):
    """Construct camera rays from the saved sensor gate, including aspect and lens shift."""
    right_top, _, left_bottom, left_top = camera.data.view_frame(scene=scene)
    pose = camera.matrix_world.normalized()
    eye, axes = pose.translation,pose.to_3x3()
    corner = axes @ left_top
    dx = axes @ ((right_top-left_top)/width)
    dy = axes @ ((left_bottom-left_top)/height)
    near = camera.data.clip_start/(-left_top.z)
    far = camera.data.clip_end/(-left_top.z)

    def sample(x,y):
        ray = corner+dx*(x+.5)+dy*(y+.5)
        index = tree.ray_cast(eye+near*ray,ray,(far-near)*ray.length)[2]
        if layers is not None:
            return layers[index] if index is not None else -1
        return names[bisect_right(ends,index)] if index is not None else None
    return sample


def material_ownership(scene):
    """First visible material per normalized cell. The camera gate retains its aspect."""
    graph = bpy.context.evaluated_depsgraph_get()
    camera = scene.camera.evaluated_get(graph)
    ids, layers = {}, []
    side = 256
    _, names, ends, tree = _geometry(scene, camera, side, side, (), (ids, layers))
    sample = _first_hit(scene, camera, side, side, names, ends, tree, layers)
    return {"names": list(ids), "indices": [sample(x,y) for y in range(side) for x in range(side)]}


def _visible_rectangle(rects, sample, width, height, prefixes):
    """Find each outermost visible pixel. Interior pixels cannot change the four extrema.

    The projected vertex bounds only limit the search. An occluded vertex does not imply
    that its entire edge is hidden. Test every pixel center in candidate spans until the
    first visible hit for each side, even when the visible part has no mesh vertex.
    """
    targets = {name for name in rects if name.startswith(prefixes)}
    if not targets:
        return None
    boxes = [(max(0,floor(a)),max(0,floor(b)),min(width,ceil(c)),min(height,ceil(d)))
             for a,b,c,d in (rects[name] for name in targets)]

    def edge(axis, reverse):
        start = min(row[axis] for row in boxes)
        end = max(row[axis+2] for row in boxes)
        lines = range(end-1,start-1,-1) if reverse else range(start,end)
        other = 1-axis
        for line in lines:
            spans = sorted((b[other],b[other+2]) for b in boxes if b[axis]<=line<b[axis+2])
            previous = 0
            for lo,hi in spans:
                for pos in range(max(previous,lo),hi):
                    name = sample(pos,line) if axis else sample(line,pos)
                    if name in targets:
                        return line+int(reverse)
                previous = max(previous,hi)
        return None
    left = edge(0,False)
    if left is None:
        return None
    return [left,edge(1,False),edge(0,True),edge(1,True)]


def project_marks(camera_id, width, height, groups):
    """Return {id: [left,top,right,bottom] or None} for up to 48 prefix groups.

    Rectangles cover visible pixel centers on the reference grid, with exclusive
    right and bottom edges. Hidden or missing geometry produces a null mark.
    """
    if any(type(n) is not int or n < 1 or n > 10000 for n in (width, height)) or width * height > 40000000:
        raise ValueError("Invalid reference grid")
    if not isinstance(groups, dict) or not 1 <= len(groups) <= 48:
        raise ValueError("Expected 1 to 48 groups")
    normalized = {}
    for key, names in groups.items():
        if not isinstance(key, str) or not key or not isinstance(names, (list, tuple)) or not 1 <= len(names) <= 64:
            raise ValueError("Expected an ID and a list of mesh name prefixes")
        if not all(isinstance(s, str) and s.strip() and len(s) <= 255 for s in names):
            raise ValueError("Invalid mesh name prefix")
        normalized[key] = tuple(names)
    scene = bpy.context.scene
    camera = scene.objects.get(camera_id)
    if not camera or camera.type != "CAMERA" or camera.data.type != "PERSP":
        raise ValueError("Expected a perspective camera in the active scene")
    render = scene.render
    ratio = (render.resolution_x * render.pixel_aspect_x) / (render.resolution_y * render.pixel_aspect_y)
    if abs(ratio * height / width - 1) > .005 or render.use_border:
        raise ValueError("Match render aspect and use the full camera frame")
    bpy.context.view_layer.update()
    camera = camera.evaluated_get(bpy.context.evaluated_depsgraph_get())
    rects, names, ends, tree = _geometry(scene, camera, width, height, normalized.values())
    sample = _first_hit(scene, camera, width, height, names, ends, tree)
    return {key: _visible_rectangle(rects, sample, width, height, prefixes) for key, prefixes in normalized.items()}
