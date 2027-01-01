"""Background Blender stages used by studio.cjs. Write exclusively in one new revision."""
from pathlib import Path
import math
import sys
import json
import hashlib
import bpy
import numpy as np
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0,str(Path(__file__).resolve().parent))
import architecture
import furniture
import materials
import placement
import seating
import vision
import cycles_preview
from scene_kit import SceneKit

DEFAULT = {
    "wall":"plaster", "floor":"oak", "ceiling":"plaster", "frame":"pine", "glass":"glass",
    "door":"walnut", "metal":"steel", "roof":"slate", "oak":"oak", "steel":"steel",
    "seat":"velvet", "linen":"fabric", "brass":"brass", "ceramic":"ceramic", "stone":"marble",
    "sage":"paint", "diffuser":"light",
}


def save(name, value):
    with (folder/name).open("x", encoding="utf8") as file:
        json.dump(value, file, allow_nan=False, indent=2)


def read(name):
    return json.loads((folder/name).read_text("utf-8-sig"))


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def light(scene,name,pos,watts,lumens,size,color,aim=None):
    data = bpy.data.lights.new(name, "AREA" if aim else "POINT")
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    obj.location = pos
    data.energy, data.color = watts, color
    obj["relay_lumens"], obj["relay_radius_cm"] = lumens, min(size*28,50)
    if aim:
        data.size = size
        obj.rotation_euler = (Vector(aim)-Vector(pos)).to_track_quat("-Z","Y").to_euler()
        obj.visible_camera = obj.visible_transmission = False
    else:
        data.shadow_soft_size = size
    return obj


def illuminate(scene, plan, spec):
    scene.world = bpy.data.worlds.new("Daylight")
    scene.world.color=(.59,.71,.85)
    ratio=spec.get("daylight",1)
    if not .1 <= ratio <= 5:
        raise ValueError("Daylight multiplier must lie between .1 and 5")
    for win in plan["openings"]:
        if win["kind"]!="window":
            continue
        wall = next(w for w in plan["walls"] if w["id"]==win["wall"])
        if not wall["exterior"]:
            continue
        n=Vector(wall["normal"])
        c=Vector(win["center"])-n*(wall["thickness"]*.5+.065)
        a=win["width"]*win["height"]*ratio
        light(scene,"Day."+win["id"],c,34*a,360*a,min(win["width"],win["height"]),(.78,.89,1),c-n*2-Vector((0,0,.7)))
    for level in range(plan["levels"]):
        z=level*plan["height"]+plan["clearHeight"]-.12
        for i in range(math.ceil(plan["width"]/4)):
            x=plan["width"]*(i+.5)/math.ceil(plan["width"]/4)
            y=plan["depth"]*.47
            light(scene,f"Fill.{level}.{i}",(x,y,z),45,510,1.8,(1,.857,.715),(x,y,z-1))
    for j,lamp in enumerate(spec.get("lights",[])):
        xyz = vision.point(lamp["at"],3)
        w=lamp["watts"]
        if not 0 < w <= 1500 or not .01 <= lamp["size"] <= 10:
            raise ValueError("Invalid light")
        tint=vision.point(lamp.get("color",[1,.78,.57]),3,True)
        light(scene,"Key."+str(j),xyz,w,w*14,lamp["size"],tint,vision.point(lamp["target"],3) if "target" in lamp else None)
    if spec.get("site"):
        sun = bpy.data.lights.new("Morning","SUN")
        sun.energy,sun.angle,sun.color=2.2,.09,(1,.86,.72)
        key=bpy.data.objects.new("Morning",sun)
        scene.collection.objects.link(key)
        key.rotation_euler=Vector((.44,.55,-.7)).to_track_quat("-Z","Y").to_euler()
        key["relay_skip_export"]=True
        light(scene,"Garden",(-3,-6,9),28,42000,2,(1,.85,.67),(4,2,2))


def tune(scene, camera, opts, device):
    scene.camera=camera
    bpy.context.view_layer.update()
    graph=bpy.context.evaluated_depsgraph_get()
    loc=Vector(camera.location)
    direction=camera.matrix_world.to_quaternion() @ Vector((0,0,-1))
    hit,target,_,_,obj,_=scene.ray_cast(graph,loc,direction)
    distance = (target-loc).length if hit else None
    if distance is not None and distance < .23:
        raise ValueError("Camera "+camera.name+" obstructed by "+obj.name)
    if not opts.get("meter",True):
        return None,device
    scene.render.resolution_percentage=max(2, min(100, round(32000/scene.render.resolution_x)))
    scene.cycles.samples=6
    scene.cycles.use_denoising=False
    scene.render.filepath=str(folder/"meter.png")
    device=cycles_preview.render_still(scene,device)
    im=bpy.data.images.load(str(folder/"meter.png"), check_existing=False)
    try:
        pixels=np.empty(len(im.pixels),dtype=np.float32)
        im.pixels.foreach_get(pixels)
        gray=pixels.reshape(-1,4)[:,:3] @ np.array([.2126,.7152,.0722])
        low,median,high=map(float,np.quantile(gray,[.05,.50,.95]))
    finally:
        bpy.data.images.remove(im)
    if high-low < .005:
        raise ValueError("Flat or unlit view. Check selected camera and lights.")
    before=scene.view_settings.exposure
    correction=0. if .13<=median<=.42 else min(1.7,max(-1.7, math.log2(.22/max(.001,median))*.75))
    scene.view_settings.exposure=before+correction
    return dict(preview="meter.png",linearQuantiles=[low,median,high],exposureBefore=before,delta=correction),device


def build(spec):
    if bpy.data.filepath or (folder/"Scene.blend").exists():
        raise ValueError("Start a new background Blender revision")
    spec,observations=vision.reconstruct(spec)
    plan=architecture.validate(spec["house"])
    edits=seating.arrange(spec)
    fitted,moves=placement.fit(spec,plan)
    edits.extend(moves)
    palette={k:{"preset":v,"resolution":256} for k,v in DEFAULT.items()}
    palette["sage"]["color"]="#4b6a45"
    for name,value in spec.get("materials",{}).items():
        palette[name]={**palette.get(name,{}),**value}
    materials.validate(palette)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene
    scene.unit_settings.system="METRIC"
    kit=SceneKit()
    pbr=materials.install(kit,palette)
    house=architecture.build(kit,spec["house"])
    parts=furniture.build(kit,fitted)
    detail={}
    if spec.get("style"):
        import styling
        detail=styling.build(kit,house,fitted,spec["style"])
    if spec.get("site"):
        import site_3d
        site_3d.build(kit,house)
    projections=materials.finalize(kit)
    illuminate(scene,house,spec)
    spawn=bpy.data.objects.new("Relay.PlayerStart",None)
    scene.collection.objects.link(spawn)
    spawn.location=spec["player"]["at"]
    spawn.rotation_euler.z=math.radians(spec["player"]["yaw"])
    cameras=[]
    for c in spec["cameras"]:
        origin=vision.point(c["location"],3)
        target=vision.point(c["target"],3)
        if not 10<=c["fov"]<=145 or np.linalg.norm(origin-target)<.05 or c["id"] in scene.objects:
            raise ValueError("Invalid or duplicate camera")
        cameras.append(kit.camera(c["id"],origin,target,c["fov"]))
    opts=spec["render"]
    scene.render.engine="CYCLES"
    scene.render.resolution_x,scene.render.resolution_y=opts["width"],opts["height"]
    scene.render.image_settings.file_format="PNG"
    scene.render.image_settings.color_mode="RGB"
    scene.view_settings.view_transform="AgX"
    scene.view_settings.look="AgX - Medium High Contrast"
    scene.view_settings.exposure=opts.get("exposure",0)
    device=cycles_preview.select_device(scene)
    meter,device=tune(scene,cameras[0],opts,device)
    scene.render.resolution_percentage=100
    scene.render.filepath="//renders/"
    scene.cycles.samples=opts["samples"]
    scene.cycles.use_denoising=True
    scene.cycles.max_bounces=10
    scene.cycles.adaptive_threshold=.012
    bpy.ops.wm.save_as_mainfile(filepath=str(folder/"Scene.blend"))
    save("build.json",dict(version=1,sceneId=spec["sceneId"],house=house,furniture=parts,repairs=edits,vision=observations,detail=detail,
                           materials=pbr,uv=projections,cameras=[c.name for c in cameras],device=device,meter=meter,
                           inputSha256=digest(folder/"input.json"),blendSha256=digest(folder/"Scene.blend")))


def saved_cameras(names):
    """Read each saved pose without changing the active view used by scene_transfer.export."""
    from scene_transfer import convert
    scene = bpy.context.scene
    render = scene.render
    scale = 100 * scene.unit_settings.scale_length
    if (render.resolution_percentage != 100 or render.resolution_x < render.resolution_y
            or render.pixel_aspect_x != render.pixel_aspect_y):
        raise ValueError("Expected full-size landscape renders with square pixels")
    cameras = []
    for name in names:
        cam = scene.objects.get(name)
        if (not cam or cam.type != "CAMERA" or cam.data.type != "PERSP"
                or cam.data.sensor_fit == "VERTICAL" or cam.data.shift_x or cam.data.shift_y):
            raise ValueError("Expected a centered perspective camera: " + name)
        origin = cam.matrix_world.translation
        forward = cam.matrix_world.to_quaternion() @ Vector((0, 0, -1))
        cameras.append(dict(id=cam.name, location=convert(origin, scale), target=convert(origin+forward, scale),
                            fov=math.degrees(cam.data.angle_x), width=render.resolution_x, height=render.resolution_y))
    return cameras


def check(spec):
    report=read("build.json")
    path=folder/"Scene.blend"
    if (bpy.data.is_dirty or Path(bpy.data.filepath).resolve()!=path or digest(path)!=report["blendSha256"]
            or digest(folder/"input.json")!=report["inputSha256"]):
        raise ValueError("Different revision on disk")
    result=architecture.measure(report["house"])
    result["savedDevice"]=bpy.context.scene.cycles.device
    if result["savedDevice"] != ("CPU" if report["device"][0]=="CPU" else "GPU"):
        raise ValueError("Saved scene lost its Cycles device")
    result["blendSha256"]=report["blendSha256"]
    result["inputSha256"]=report["inputSha256"]
    result["cameras"]=saved_cameras(report["cameras"])
    for row in report["furniture"]:
        obj=bpy.context.scene.objects.get(row["group"])
        if not obj or (Vector(row["at"])-obj.location).length>.0001 or abs(obj.rotation_euler.z-math.radians(row["yaw"]))>.0001:
            result["passed"]=False
            result["issues"].append("Changed placement "+row["id"])
    save("measure.json",result)
    if not result["passed"]:
        raise ValueError("Reopened geometry failed readback")
    import scene_transfer
    scene_transfer.export(spec["sceneId"])


if __name__=="__main__":
    if not bpy.app.background:
        raise RuntimeError("Run from studio.cjs in background mode")
    stage,directory=sys.argv[sys.argv.index("--")+1:]
    folder=Path(directory).resolve(strict=True)
    {"build":build,"check":check}[stage](read("input.json"))
