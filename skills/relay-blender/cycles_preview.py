"""Run in background Blender on a saved file. Writes fresh PNGs only, never saves the scene."""
import argparse
import pathlib
import sys
import time
import bpy
import json
from array import array
from mathutils import Vector


def inspect_camera(scene, camera):
    # Approximate viewport geometry only. Glass, cutouts and render visibility still need a pixel check.
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    active = camera.evaluated_get(graph)
    if active.data.type != "PERSP":
        return
    corners = active.data.view_frame(scene=scene)
    middle = sum(corners, Vector((0, 0, 0))) / 4
    rotation = active.matrix_world.to_quaternion()
    eye = active.matrix_world.translation
    hits = []
    for y in (0, -0.65, 0.65):
        for x in (0, -0.65, 0.65):
            point = middle + Vector((x * (corners[0].x - middle.x), y * (corners[0].y - middle.y), 0))
            ray = rotation @ point.normalized()
            start = eye + (rotation @ point) * (active.data.clip_start / max(0.000001, -point.z))
            found, location, _, _, obj, _ = scene.ray_cast(graph, start, ray)
            distance = (location - eye).length * scene.unit_settings.scale_length
            hits.append([obj.name[:80], round(distance, 3)] if found and obj else None)
    near = sum(1 for hit in hits if hit and hit[1] < 0.45)
    print("SIGHTLINES", camera.name, json.dumps(dict(center=hits[0], nearOf9=near, hitsMetres=hits)), flush=True)


def inspect_light(output):
    image = bpy.data.images.load(str(output), check_existing=False)
    try:
        w, h = image.size
        count = len(image.pixels)
        if not w or not h or count != w * h * 4 or count > 20000000:
            return
        rgba = array("f", [0.0]) * count
        image.pixels.foreach_get(rgba)
        samples = []
        for y in range(10):
            for x in range(10):
                i = 4 * (min(h-1, (2*y+1)*h//20) * w + min(w-1, (2*x+1)*w//20))
                samples.append(max(rgba[i:i+3]) * rgba[i+3])
        if sorted(samples)[94] < 0.003:
            print("DARK_PREVIEW", output.name, "Check wall occlusion, camera clipping and lighting.", flush=True)
    finally:
        bpy.data.images.remove(image)



def select_device(scene, exclude=()):
    addon = bpy.context.preferences.addons.get("cycles")
    prefs = addon.preferences if addon else None
    if prefs:
        for backend in ("OPTIX", "CUDA", "METAL", "HIP", "ONEAPI"):
            if backend in exclude:
                continue
            try:
                prefs.compute_device_type = backend
                prefs.refresh_devices()
                devices = [d for d in prefs.devices if d.type == backend]
                if not devices:
                    continue
                for device in prefs.devices:
                    device.use = device.type == backend
                scene.cycles.device = "GPU"
                return backend, [d.name for d in devices]
            except (TypeError, ValueError, RuntimeError):
                continue
    scene.cycles.device = "CPU"
    return "CPU", []


def render_still(scene, device):
    """Retry a failed GPU backend once per available alternative, in this background process only."""
    excluded = set()
    while True:
        backend, names = device
        try:
            result = bpy.ops.render.render(write_still=True)
            if "FINISHED" not in result:
                raise RuntimeError("Render was cancelled")
            print("RELAY_RENDER_DEVICE", json.dumps(dict(backend=backend, devices=names)), flush=True)
            return device
        except RuntimeError as err:
            message = str(err).lower()
            if backend == "CPU" or any(token in message for token in
                    ("permission denied","no space left","failed to write","cannot open file","read-only file")):
                raise
            if not any(token in message for token in
                    ("optix","cuda","gpu","hip error","metal","oneapi","device error","device lost","out of memory")):
                raise
            print("CYCLES_FALLBACK", backend, str(err)[:240], flush=True)
            excluded.add(backend)
            device = select_device(scene, excluded)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True, help="New directory for these previews")
    parser.add_argument("--samples", type=int, default=32)
    parser.add_argument("--camera", action="append", required=True)
    parser.add_argument("--percent", type=int, default=50)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if not bpy.app.background or not bpy.data.filepath:
        raise RuntimeError("Run with -b and a saved scene")
    if not (1 <= args.samples <= 4096 and 1 <= args.percent <= 100):
        raise ValueError("Check samples (1..4096) and percent (1..100)")
    scene = bpy.context.scene
    cameras = [scene.objects[name] for name in args.camera]
    if any(c.type != "CAMERA" for c in cameras):
        raise ValueError("Choose cameras in the active scene")
    destination = pathlib.Path(args.out).resolve()
    destination.mkdir(parents=True, exist_ok=False)
    scene.render.engine = "CYCLES"
    scene.cycles.samples = args.samples
    scene.cycles.use_denoising = True
    scene.render.resolution_percentage = args.percent
    scene.render.image_settings.file_format = "PNG"
    scene.render.use_file_extension = True
    scene.render.use_compositing = False
    scene.render.use_sequencer = False
    device = select_device(scene)
    print("CYCLES_DEVICE", *device, "SAMPLES", args.samples, flush=True)
    for index, camera in enumerate(cameras, start=1):
        scene.camera = camera
        try:
            inspect_camera(scene, camera)
        except (RuntimeError, ValueError, TypeError, AttributeError) as error:
            print("SIGHTLINES_UNAVAILABLE", str(error)[:160], flush=True)
        output = destination / ("view-%02d.png" % index)
        scene.render.filepath = str(output)
        start = time.monotonic()
        device = render_still(scene, device)
        if not output.is_file() or not output.stat().st_size:
            raise RuntimeError("Missing preview for " + camera.name)
        print("PREVIEW", camera.name, output.name, round(time.monotonic() - start, 2), "s", flush=True)
        try:
            inspect_light(output)
        except (RuntimeError, ValueError, TypeError, AttributeError) as error:
            print("LIGHT_CHECK_UNAVAILABLE", str(error)[:160], flush=True)


if __name__ == "__main__":
    main()
