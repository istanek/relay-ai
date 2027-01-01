"""Use with --background --factory-startup --disable-autoexec. Read a local diagnostic mesh with its cameras."""
import bpy,json,sys,re
from mathutils import Matrix
from pathlib import Path
args=sys.argv[sys.argv.index('--')+1:]
root=Path.cwd()
if not bpy.app.background or len(args)!=1 or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}",args[0]):
    raise RuntimeError("Run headless Blender with one mesh directory name")
for label in args:
    folder=root/label
    if folder.is_symlink() or folder.resolve().parent!=root.resolve():
        raise ValueError("Expected workspace folder")
    for item in ["part.ply","cameras.json"]:
        if (folder/item).is_symlink() or not (folder/item).is_file():
            raise ValueError("Missing local mesh or poses")
    out=folder/'blender'
    out.mkdir()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene
    bpy.ops.wm.ply_import(filepath=str(folder/'part.ply'))
    obj=next(a for a in scene.objects if a.type=='MESH')
    obj.name=label+' | RealityScan | scale unknown'
    obj["unit_note"]="Reconstructed coordinates, not calibrated dimensions"
    attr=obj.data.color_attributes[0]
    print('MODEL',label,len(obj.data.vertices),len(obj.data.polygons),attr.name,flush=True)
    mat=bpy.data.materials.new(name='RealityScan | baked vertex colors')
    mat.use_nodes=True
    nodes=mat.node_tree.nodes
    nodes.clear()
    vertex=nodes.new("ShaderNodeVertexColor")
    vertex.layer_name=attr.name
    shader=nodes.new("ShaderNodeEmission")
    dest=nodes.new("ShaderNodeOutputMaterial")
    vertex.location=(-380,30)
    shader.location=(-100,30)
    dest.location=(120,30)
    mat.node_tree.links.new(vertex.outputs['Color'],shader.inputs['Color'])
    mat.node_tree.links.new(shader.outputs[0],dest.inputs['Surface'])
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    scene.world=bpy.data.worlds.new("Neutral")
    scene.world.color=(0.035,0.048,0.064)
    scene.render.engine='CYCLES'
    scene.cycles.samples=2
    scene.cycles.max_bounces=0
    scene.cycles.use_denoising=False
    scene.render.resolution_percentage=100
    scene.view_settings.view_transform='Standard'
    scene.render.image_settings.file_format='PNG'
    scene.render.image_settings.color_mode='RGB'
    scene.unit_settings.system='NONE'
    for area in bpy.context.screen.areas:
        if area.type=='VIEW_3D':
            area.spaces.active.shading.color_type='VERTEX'
            area.spaces.active.shading.light='FLAT'
            area.spaces.active.region_3d.view_perspective='CAMERA'
            area.spaces.active.overlay.show_overlays=False
    cams=[]
    for s in json.loads((folder/'cameras.json').read_text(encoding="utf-8")):
        if not re.fullmatch(r"img[0-9]+",s["stem"]):
            raise ValueError("Invalid image ID")
        x,y,z,f,w,h,*R=s["pose"]
        if len(R)!=9 or min(w,h,f)<=0:
            raise ValueError("Invalid pose")
        cam=bpy.data.cameras.new(s['stem'])
        cam.lens=f*36
        cam.clip_start=.01
        cam.clip_end=10000
        a=bpy.data.objects.new(s['name'],cam)
        scene.collection.objects.link(a)
        R=Matrix([R[:3],[-a for a in R[3:6]],[-a for a in R[6:9]]]).transposed()
        a.matrix_world=R.to_4x4()
        a.location=(x,y,z)
        cam.display_size=.25
        cams.append((a,w,h))
        if len(cams)>10:
            continue
        scene.camera=a
        scene.render.resolution_x=round(840*w/max(w,h))
        scene.render.resolution_y=round(840*h/max(w,h))
        scene.render.filepath=str(out/(s['stem']+'.png'))
        bpy.ops.render.render(write_still=True)
    a,w,h=cams[0]
    scene.camera=a
    scene.render.resolution_x=round(1440*w/max(w,h))
    scene.render.resolution_y=round(1440*h/max(w,h))
    scene.render.filepath="//preview.png"
    bpy.ops.wm.save_as_mainfile(filepath=str(out/'fragment.blend'),compress=True)
