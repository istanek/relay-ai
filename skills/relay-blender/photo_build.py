"""Blender background renderer for JSON photo drafts. No external images or generated scripts."""
import bpy
import sys
import hashlib
import json
import math
import time
from pathlib import Path
from mathutils import Vector, Matrix

sys.path.insert(0,str(Path(__file__).resolve().parent))
import photo_context
import photo_shapes
import cycles_preview
import photo_space as ps
import photo_room
from photo_room_audit import audit
from photo_fit import fit
from projection import project_marks, material_ownership

def linear(s):
    s=ps.color(s)
    return tuple((int(s[i:i+2],16)/255)**2.2 for i in [1,3,5])

def link(data,name):
    ob=bpy.data.objects.new(name,data)
    bpy.context.scene.collection.objects.link(ob)
    return ob

def world(sc,space,draft,exterior=False):
    shade=linear(draft.get("sky","#8baccf"))
    strength=ps.num(draft.get("ambient",.7),.03,4)
    sky=bpy.data.worlds.new("Atmosphere")
    sc.world=sky
    sky.use_nodes=True
    nodes=sky.node_tree.nodes
    wire=sky.node_tree.links.new
    bg=nodes.get("Background")
    tex=nodes.new("ShaderNodeTexCoord")
    split=nodes.new("ShaderNodeSeparateXYZ")
    wire(tex.outputs["Normal"],split.inputs[0])
    remap=nodes.new("ShaderNodeMapRange")
    remap.inputs[1].default_value=-.48
    remap.inputs[2].default_value=.18
    wire(split.outputs[2],remap.inputs[0])
    ramp=nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color=(*[x*.62 for x in shade],1)
    ramp.color_ramp.elements[1].color=(*[x*1.72+.05 for x in shade],1)
    wire(remap.outputs[0],ramp.inputs[0])
    wire(ramp.outputs[0],bg.inputs[0])
    bg.inputs[1].default_value=strength
    lamp=bpy.data.lights.new("Soft daylight","SUN")
    lamp.energy=strength*1.45
    lamp.angle=.58
    key=link(lamp,lamp.name)
    key.rotation_euler=(.78,-.58,-.26)
    if exterior:
        from photo_outdoors import illuminate
        illuminate(sc,lamp,shade,strength)
    cam=link(bpy.data.cameras.new("Matched perspective"),"Matched perspective")
    cam.rotation_euler[0]=math.pi/2
    cam.data.sensor_fit="HORIZONTAL"
    cam.data.lens=18/math.tan(math.radians(space.fov/2))
    cam.data.shift_y=(space.h/1000-.5)/space.aspect
    cam.data.clip_start=.025
    cam.data.clip_end=500
    sc.camera=cam

def ground(z,draft):
    mesh=bpy.data.meshes.new("Ground")
    mesh.from_pydata([(-230,-20,z),(230,-20,z),(230,250,z),(-230,250,z)],[],[(0,1,2,3)])
    m=bpy.data.materials.new("Ground cover")
    m.use_nodes=True
    n=m.node_tree.nodes
    wire=m.node_tree.links.new
    coord=n.new("ShaderNodeTexCoord")
    noise=n.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value=9
    noise.inputs["Detail"].default_value=7
    wire(coord.outputs["Object"],noise.inputs["Vector"])
    shade=linear(draft.get("ground","#3d5337"))
    ramp=n.new("ShaderNodeValToRGB")
    for e,f in zip(ramp.color_ramp.elements,[.24,2.1]):
        e.color=(*[x*f for x in shade],1)
    wire(noise.outputs["Fac"],ramp.inputs[0])
    bs=n.get("Principled BSDF")
    bs.inputs["Roughness"].default_value=.94
    wire(ramp.outputs[0],bs.inputs["Base Color"])
    b=n.new("ShaderNodeBump")
    b.inputs["Strength"].default_value=.43
    b.inputs["Distance"].default_value=.035
    wire(noise.outputs["Fac"],b.inputs["Height"])
    wire(b.outputs[0],bs.inputs["Normal"])
    mesh.materials.append(m)
    link(mesh,"Ground")

def load(p):
    if p.stat().st_size>1000000:raise ValueError("JSON too large")
    return json.loads(p.read_text(encoding="utf-8"))

def digest(p):
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()

def store(p,record):
    with p.open("x",encoding="utf-8") as f:json.dump(record,f,indent=2)

def grounded_volume(space,part,center,size,spec=None):
    """Keep projected centreline and height while resting an outdoor asset on the floor."""
    kind=part["kind"]
    clearance=center[2]-size[2]/2+space.eye
    if spec and spec.get("canopy"):
        # Only the overhanging branch is visible, the trunk is outside the frame.
        return center,size
    if kind=="bush" and not part.get("parent") and not any(part.get(k) for k in ("locked","measured","fixed","pinned")):
        # A cropped foreground border can be closer than the bottom image ray.
        # Move along the same ray before extending the stem to its support.
        if clearance<-.02:
            scale=max(.48,space.eye/(space.eye-clearance))
            return tuple(v*scale for v in center),tuple(v*scale for v in size)
        if spec and spec.get("foreground") and clearance<.3*space.eye:
            scale=.78
            return (center[0]*scale,center[1]*scale,(center[2]+size[2]/2)*scale*.5-space.eye*.5),(
                size[0]*scale,size[1]*scale,(center[2]+size[2]/2)*scale+space.eye)
    if kind in {"tree","spruce","bush"} and clearance>.02:
        # Distant foliage can start above the horizon. Extend it down without moving the top.
        return (center[0],center[1],center[2]-clearance/2),(*size[:2],size[2]+clearance)
    if kind in {"bench","table","car","rock"} and not part.get("parent") and part.get("depth")!="ground":
        bottom=size[2]/2-center[2]
        if bottom>0 and .5<=space.eye/bottom<=2:
            scale=space.eye/bottom
            return tuple(x*scale for x in center),tuple(x*scale for x in size)
    return center,size

def balance_scene(sc, record):
    """Apply one exposure to the scene and one constant reflectance gain per finish."""
    sc.view_settings.exposure=ps.num(record["exposure"],-1.25,1.25)
    if not isinstance(record["gains"],dict):
        raise ValueError("Invalid material gains")
    changed=[]
    for name,gain in record["gains"].items():
        if not isinstance(gain,list) or len(gain)!=3:raise ValueError("Invalid RGB gain")
        gain=tuple(ps.num(v,.5,2) for v in gain)
        mat=bpy.data.materials.get(name)
        if not mat:raise ValueError("Missing finish in rebuild")
        if not mat.use_nodes:continue
        for node in list(mat.node_tree.nodes):
            if node.type!="BSDF_PRINCIPLED":continue
            if node.inputs["Emission Strength"].default_value>0 or node.inputs["Transmission Weight"].default_value>.1:
                continue
            base=node.inputs["Base Color"]
            if base.is_linked:
                nodes=mat.node_tree
                source=base.links[0].from_socket
                adjust=nodes.nodes.new("ShaderNodeVectorMath")
                adjust.operation="MULTIPLY"
                adjust.label="Reference reflectance"
                adjust.location=(node.location.x-185,node.location.y+150)
                adjust.inputs[1].default_value=gain
                nodes.links.new(source,adjust.inputs[0])
                nodes.links.new(adjust.outputs[0],base)
            else:
                for i in range(3):base.default_value[i]=min(1.,base.default_value[i]*gain[i])
            changed.append(name)
    return {"exposure":sc.view_settings.exposure,"materials":changed}

def build(folder,width,probe=False):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    raw=load(folder/"draft.json")
    features=load(folder/"features.json")
    if not 1<=len(raw["parts"])<=120 or len(features["objects"])>48:raise ValueError("Too many parts")
    draft,fit_info=fit(raw,features)
    if (folder/"camera-fit.json").exists():
        from photo_room_fit import calibrate
        job=load(folder/"camera-fit.json")
        if job["source"]!=features["sha256"] or job["draft"]!=digest(folder/"draft.json"):
            raise ValueError("Camera request does not match draft")
        draft,fit_info["camera"]=calibrate(draft,features,load(folder/"vision.json"))
    draft.pop("_objectFit",None)
    draft.pop("_fitSegments",None)
    if (folder/"object-fit.json").exists():
        job=load(folder/"object-fit.json")
        if job["source"]!=features["sha256"] or job["draft"]!=digest(folder/"draft.json"):
            raise ValueError("Object fit request does not match draft")
        draft["_objectFit"]=True
        if features.get("type")=="exterior":
            from photo_occlusion import optimize
            draft,fit_info["visibility"]=optimize(draft,features)
        if (folder/"vision.json").exists():
            observed=load(folder/"vision.json")
            if observed["source"]!=features["sha256"]:raise ValueError("Mismatched contour source")
            draft["_fitSegments"]=observed["segments"]
    exterior=features.get("type")=="exterior"
    specs={}
    if exterior:
        import photo_exterior
        draft,specs=photo_exterior.prepare(draft,features)
        fit_info["exterior"]=specs
    space=ps.Space(draft,features)
    sc=bpy.context.scene
    sc.render.engine="CYCLES"
    world(sc,space,draft,exterior)
    room=photo_room.Room(draft,features,space) if features.get("type")=="interior" and draft.get("room") else None
    supports={p["on"] for p in draft["parts"] if isinstance(p.get("on"),str)}
    warnings=[]
    names={}
    refs=room.refs if room else {}
    lowest=-space.eye
    grounded=[]
    volumes=0
    for i,part in enumerate(draft["parts"]):
        try:
            tag=f"P{i+1:03d}."
            name=tag+part["id"][:36]
            spec=specs.get(part["id"],{})
            indoor=room and part.get("kind") in photo_room.KINDS
            mounted=room and part.get("mount") and part.get("kind") in ps.SURFACES
            if not indoor and not mounted:
                kind,xyz,size,color,options=space.geometry(part)
            if indoor:
                volumes+=1
                if volumes>64:raise ValueError("too many detailed furnishings")
                room.asset(part,name)
            elif mounted:
                room.surface(part,name)
            elif kind in ps.VOLUMES:
                volumes+=1
                if volumes>36:raise ValueError("too many detailed volumes")
                if exterior and part.get("grounded",True) is True:
                    prior=xyz
                    xyz,size=grounded_volume(space,part,xyz,size,spec)
                    if math.dist(xyz,prior)>.001:grounded.append(part["id"])
                photo_context.build(kind,name,Vector(xyz),size,color,{**options,**spec})
                if kind not in ("spruce","tree","bush"):lowest=min(lowest,xyz[2]-size[2]*.5)
            else:
                pts=[Vector(p) for p in xyz]
                if kind=="window" and "grid" in spec:
                    import photo_glazing
                    flags={k:spec[k] for k in ("grid","arched","curtains","transom")}
                    surfaces=photo_glazing.build(name,pts,spec.get("trim",color),size,options,flags)
                elif spec.get("finish") in ("thatch","brick","stone","cobble"):
                    import photo_envelope
                    surfaces=photo_envelope.build(name,pts,color,size,options,spec)
                elif spec.get("finish") in ("water","grass","cornice","double-door"):
                    import photo_outdoors
                    surfaces=photo_outdoors.build(name,pts,color,size,options,spec)
                else:
                    surfaces=photo_shapes.build(kind,name,pts,color,size,options)
                if spec.get("planter"):
                    import photo_outdoors
                    photo_outdoors.support(name,pts,color,size,-space.eye)
                if spec.get("plinth"):
                    import photo_outdoors
                    photo_outdoors.plinth(name,pts,color,size,-space.eye)
                if room and part["id"] in supports:
                    room.register_support(part["id"],surfaces)
                lowest=min(lowest,min(p.z for p in pts))
                if kind=="glow":
                    lamp=bpy.data.lights.new(name,"POINT")
                    lamp.color=linear(color)
                    lamp.energy=ps.num(part.get("watts",28),.1,300)
                    lamp.shadow_soft_size=.105
                    link(lamp,name+".Light").location=sum(pts,Vector())/len(pts)+Vector((0,-.17,-.04))
            names[part["id"]]=tag
            if part.get("ref") in space.by_id:
                refs.setdefault(part["ref"],[]).append(tag)
        except (ValueError,TypeError,KeyError,IndexError,ZeroDivisionError,ArithmeticError) as err:
            warnings.append({"index":i,"error":str(err)[:120]})
    if not names:raise ValueError("No buildable parts")
    if room:
        from photo_spacing import resolve_spacing
        if draft.get("_objectFit"):room.fit_objects()
        resolve_spacing(room,room.roots)
        if (folder/"preflight.json").exists():
            from photo_preflight import preflight
            job=load(folder/"preflight.json")
            if job["source"]!=features["sha256"] or job["draft"]!=digest(folder/"draft.json"):
                raise ValueError("Unrelated placement check")
            room.receipt["preflight"]=preflight(room,draft["parts"])
    # Outdoor paving projected with depth=ground defines a common support plane.
    # A distant object below that plane must not lower the entire site.
    if not room:ground((-space.eye if exterior else lowest)-.012,draft)
    sc.render.resolution_x=width
    sc.render.resolution_y=round(width/space.aspect)
    sc.render.resolution_percentage=100
    sc.render.image_settings.file_format='PNG'
    sc.render.image_settings.color_mode="RGB"
    sc.render.filepath="//renders/"
    sc.cycles.samples=128
    sc.cycles.adaptive_threshold=.016
    sc.cycles.max_bounces=6
    sc.cycles.transparent_max_bounces=6
    sc.cycles.use_denoising=True
    sc.view_settings.view_transform="AgX"
    sc.view_settings.look="AgX - Medium High Contrast"
    balance=None
    settings=folder/"tones.json"
    if settings.exists():
        spec=load(settings)
        if spec["draft"]!=digest(folder/"draft.json") or spec["source"]!=features["sha256"]:
            raise ValueError("Unrelated calibration")
        balance=balance_scene(sc,spec)
        balance["sha256"]=digest(settings)
    for screen in bpy.data.screens:
        for a in screen.areas:
            if a.type=="VIEW_3D":
                a.spaces.active.region_3d.view_perspective="CAMERA"
                a.spaces.active.overlay.show_overlays=False
    bpy.context.view_layer.update()
    view=None
    if probe:
        from photo_measure import measure
        vision=load(folder/"vision.json")
        if features["sha256"]!=vision["source"]:raise ValueError("Mismatched vision reference")
        result=measure(sc,{"refs":refs},vision)
        result["primary"]=dict(fov=space.fov,horizon=space.h,aspect=space.aspect)
        result["cameraFit"]=fit_info.get("camera")
        result["preflight"]=room.receipt.get("preflight") if room else None
        if room:
            result["bounds"]=[[room.left+.1,room.near+.1,room.floor+.25],
                              [room.right-.1,room.y-.1,room.top-.1]]
        result["draft"]=digest(folder/"draft.json")
        store(folder/"measurement.json",result)
        return
    if (folder/"pose.json").exists():
        from photo_measure import install_camera
        pose=load(folder/"pose.json")
        if pose["draft"]!=digest(folder/"draft.json"):raise ValueError("Pose belongs to another draft")
        alt=install_camera(sc,pose)
        if alt:
            cutaway=[]
            if room:
                loc=alt.location
                if loc.x<room.left:cutaway.append("left")
                if loc.x>room.right:cutaway.append("right")
                if loc.y>room.y:cutaway.append("back")
                if loc.y<room.near:cutaway.append("front")
                if loc.z>room.top:cutaway.append("ceiling")
                if loc.z<room.floor:cutaway.append("floor")
            view=dict(camera=alt.name,aspect=ps.num(pose["otherAspect"],.25,4),cutaway=cutaway)
    if any(i.source=="FILE" and i.filepath and not i.packed_file for i in bpy.data.images):
        raise ValueError("Unpacked external image")
    path=folder/"Scene.blend"
    if path.exists():raise FileExistsError(path)
    bpy.ops.wm.save_as_mainfile(filepath=str(path),compress=True)
    store(folder/"geometry.json",dict(blend=digest(path),draft=digest(folder/"draft.json"),features=digest(folder/"features.json"),
        parts=names,refs=refs,warnings=warnings,objects=len(sc.objects),assumedScale=True,
        room=room.receipt if room else None,jointWarnings=ps.joint_warnings(raw,features,names),
        residualWarnings=ps.joint_warnings(draft,features,names),fit=fit_info,grounded=grounded,balance=balance,alternate=view))
    print("BUILT",len(names),len(sc.objects),warnings[:4],flush=True)

def orbit_views(sc,folder,device):
    """Diagnostic cameras exist only during preview, never in the saved project."""
    cam=sc.camera
    pose=cam.matrix_world.copy()
    hit,pos,*_=sc.ray_cast(bpy.context.evaluated_depsgraph_get(),cam.location,
                            pose.to_quaternion() @ Vector((0,0,-1)))
    if not hit or not .1<pos.y<100:
        depths=sorted((o.matrix_world @ Vector(corner)).y for o in sc.objects
                      if o.type=="MESH" and o.name.startswith("P") for corner in o.bound_box)
        pos=Vector((0,max(.25,depths[len(depths)//2]) if depths else 5,0))
    result=[]
    try:
        sc.cycles.samples=8
        for angle,label in [(12,"orbit-plus"),(-12,"orbit-minus")]:
            path=folder/(label+".png")
            if path.exists():raise FileExistsError(path)
            cam.matrix_world=Matrix.Translation(pos) @ Matrix.Rotation(math.radians(angle),4,'Z') @ Matrix.Translation(-pos) @ pose
            sc.render.filepath=str(path)
            device=cycles_preview.render_still(sc,device)
            result.append(dict(name=path.name,degrees=angle,center=list(pos),file=digest(path),
                               device=device,samples=sc.cycles.samples))
    finally:
        cam.matrix_world=pose
    return result

def alternate_view(sc,folder,mode,view,backend):
    """A second camera on the same saved meshes. Restore camera visibility after a cutaway."""
    primary=sc.camera
    height=sc.render.resolution_y
    target=folder/("alternate.png" if mode=="final" else "alternate-preview.png")
    if target.exists():raise FileExistsError(target)
    prefixes=tuple("Room."+side+"." for side in view["cutaway"])
    hidden=[o for o in sc.objects if o.visible_camera and o.name.startswith(prefixes)]
    try:
        sc.camera=sc.objects[view["camera"]]
        sc.render.resolution_y=round(sc.render.resolution_x/view["aspect"])
        for obj in hidden:obj.visible_camera=False
        bpy.context.view_layer.update()
        from photo_measure import measure
        # Evaluate the rays after applying the same cutaway as the render.
        metrics=measure(sc,{},load(folder/"vision.json"),secondary=True)
        if mode=="preview":store(folder/"alternate-materials.json",material_ownership(sc))
        sc.render.filepath=str(target)
        device=cycles_preview.render_still(sc,backend)
        return dict(name=target.name,device=device,file=digest(target),camera=sc.camera.name,**metrics,
                    cutaway=view["cutaway"],resolution=[sc.render.resolution_x,sc.render.resolution_y])
    finally:
        for obj in hidden:obj.visible_camera=True
        sc.render.resolution_y=height
        sc.camera=primary

def render(folder,mode):
    path=folder/"Scene.blend"
    data=load(folder/"geometry.json")
    if digest(path)!=data["blend"] or digest(folder/"features.json")!=data["features"] or digest(folder/"draft.json")!=data["draft"]:
        raise ValueError("Build changed")
    bpy.ops.wm.open_mainfile(filepath=str(path),load_ui=False,use_scripts=False)
    sc=bpy.context.scene
    target=folder/(mode+".png")
    if target.exists():raise FileExistsError(target)
    if mode=="preview":
        features=load(folder/"features.json")
        w=960
        h=round(w*features["height"]/features["width"])
        refs={k:v[:64] for k,v in data["refs"].items()}
        bounds=project_marks(sc.camera.name,w,h,refs) if refs else {}
        store(folder/"materials.json",material_ownership(sc))
        rows=[]
        for item in features["objects"]:
            got=bounds.get(item["id"])
            actual=[round(v/t,4) for v,t in zip(got,[w,h,w,h])] if got else None
            rows.append(dict(id=item["id"],box=item["box"],projected=actual,iou=round(ps.iou(item["box"],actual),4)))
        mean=sum(r["iou"] for r in rows)/max(1,len(rows))
        store(folder/"alignment.json",dict(source=features["sha256"],rows=rows,mean=mean,unverified=True,
                                            physical=audit(sc,data,features)))
        sc.render.resolution_x=w
        sc.render.resolution_y=h
        sc.cycles.samples=12
    sc.render.filepath=str(target)
    cycles_preview.inspect_camera(sc,sc.camera)
    backend=cycles_preview.render_still(sc,cycles_preview.select_device(sc))
    samples=sc.cycles.samples
    alternate=alternate_view(sc,folder,mode,data["alternate"],backend) if data.get("alternate") else None
    views=orbit_views(sc,folder,backend) if mode=="preview" else []
    store(folder/(mode+".json"),dict(version=bpy.app.version_string,blend=data["blend"],file=digest(target),device=backend,alternate=alternate,
        samples=samples,views=views,resolution=[sc.render.resolution_x,sc.render.resolution_y],elapsed=time.monotonic()-started))

if __name__=="__main__":
    started=time.monotonic()
    stage,base,*args=sys.argv[sys.argv.index("--")+1:]
    root=Path(base).resolve()
    if not bpy.app.background: raise RuntimeError("Run in a new background process")
    if stage in ("build","probe"): build(root,int(ps.num(int(args[0]),480,4096)),stage=="probe")
    elif stage in ("preview","final"): render(root,stage)
    else: raise ValueError("Unknown stage")
