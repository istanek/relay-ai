import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const checks = `import bpy,json,sys
from copy import deepcopy
from bpy_extras.object_utils import world_to_camera_view
sys.dont_write_bytecode = True
sys.path.insert(0,sys.argv[-1])
from photo_build import world
from photo_furniture import build
from photo_room import Room
from photo_space import Space, iou

scene = bpy.context.scene
def box(meshes):
    bpy.context.view_layer.update()
    u,v,z = zip(*(world_to_camera_view(scene, scene.camera, o.matrix_world @ p.co)
                  for o in meshes for p in o.data.vertices))
    assert min(z)>0
    return [min(u),1-max(v),max(u),1-min(v)]

results = []
assets = {"chair":(.51,.57,.97),"cabinet":(1.33,.41,1.56),
          "dining_table":(1.74,.81,.76),"lounge":(1.92,.91,.93)}
for w,h,length,depth,fov,horizon in [(900,1400,6,3.8,56,516),
                                    (1100,1100,8,5.1,68,470),
                                    (2300,1000,12,7.4,74,427)]:
    scene.render.resolution_x,scene.render.resolution_y = w,h
    chains = [dict(id="across",totalMm=(length-1)*1000),dict(id="along",totalMm=length*1000)]
    features = dict(width=w,height=h,objects=[],inputs=dict(chains=chains))
    draft = dict(fov=fov,horizon=horizon,eye=1.38,_objectFit=True,
                 room=dict(width="across",length="along",distance=length-1,floorKind="solid"))
    space = Space(draft,features)
    world(scene,space,draft)
    for kind,(a,b,c) in assets.items():
        for side,sign in [("left",-1),("right",1)]:
            label = (w,h,kind,side)
            truth = build(kind,"truth",(sign*.67,depth,c/2-space.eye),[b,a,c],"#784531",dict(facing=side))
            target = box(truth)
            assert min(target)>0 and max(target)<1,label
            # Move the reference mesh to the opposite image border to obtain an actual crop.
            for o in truth:
                o.location.x = -sign*depth*space.unit*500
            crop = [max(0,min(1,x)) for x in box(truth)]
            assert crop[0]==0 or crop[2]==1
            features["objects"] = [dict(id="full",box=target),dict(id="edge",box=crop)]
            facing = side if kind in ("chair","lounge") else "toward"
            parts = [dict(id=k,ref=k,kind=kind,depth=depth+.45,size=[a*.89,b*1.08,c*.91],
                          facing=facing) for k in ("full","edge")]
            room = Room(dict(draft,parts=parts),features,Space(draft,features))
            for p in parts:
                room.asset(p,p["id"])
            before = iou(box(room.roots["full"]),target)
            edge = deepcopy(room.placed["edge"]),box(room.roots["edge"])
            report = room.fit_objects()
            after = iou(box(room.roots["full"]),target)
            assert report["considered"]==1 and report["adjusted"]==["full"],(label,report,before,after)
            assert (room.placed["edge"],box(room.roots["edge"]))==edge,label
            assert (room.receipt["width"],room.receipt["length"])==(length-1,length)
            item = room.placed["full"]
            rec = item["objectFit"]
            assert abs(rec["beforeIoU"]-before)<1e-4 and abs(rec["afterIoU"]-after)<1e-4,label
            assert after>before+.014 and after>.8,(label,before,after)
            # Opposite fronts can give identical boxes. A turn must still recover the long axis.
            assert item["facing"] in ("left","right"),(label,item)
            x,y,z = item["center"]
            dx,dy,dz = item["size"]
            assert abs(z-dz/2-room.floor)<1e-5 and z+dz/2<=room.top
            assert room.left<=x-dx/2<x+dx/2<=room.right and room.near<=y-dy/2<y+dy/2<=room.y
            results.append([*label,before,after,item["facing"]])
print("INVARIANCE="+json.dumps(results,allow_nan=False))
`;

test("furniture fit respects measured bounds and image crops across camera formats and lateral views", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, t => {
  const run = spawnSync(process.env.RELAY_TEST_BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python-expr", checks, "--", resolve("skills/relay-blender"),
  ], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const rows = JSON.parse(run.stdout.match(/^INVARIANCE=(.+)$/m)[1]);
  assert.equal(rows.length, 24);
  const mean = i => (rows.reduce((sum, row) => sum + row[i], 0) / rows.length).toFixed(3);
  const min = Math.min(...rows.map(row => row[5])).toFixed(3);
  const sameSide = rows.filter(row => row[3] === row[6]).length;
  t.diagnostic(`Mean projected IoU ${mean(4)} to ${mean(5)}, minimum after ${min}, exact facing ${sameSide}/24`);
});
