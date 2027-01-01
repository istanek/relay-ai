import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { sceneSkill } from "../lib/tools/sceneSkills.ts";

const helper = sceneSkill("relay-blender","projection.py").helperPath;
test("visible geometry checks are available from the standalone Blender guide", () => {
  assert.ok(readFileSync("scripts/bundle.mjs","utf8").includes('"projection.py"'));
  assert.ok(readFileSync(helper,"utf8").includes("def project_marks("));
});

test("saved geometry includes occlusion, lens shift, absent instances and perspective boundaries",
  {skip:!process.env.RELAY_TEST_BLENDER},t=>{
    const temp=tempWorkspace();
    t.after(()=>temp.cleanup());
    const script=join(temp.path,"projection-check.py");
    writeFileSync(script,String.raw`
import bpy,sys
from pathlib import Path
sys.path.insert(0,str(Path(sys.argv[-1]).parent))
from projection import project_marks
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene
sc.render.resolution_x=sc.render.resolution_y=100
bpy.ops.object.camera_add(location=(0,0,5))
cam=bpy.context.object
cam.name="Eye"
sc.camera=cam
cam.data.lens=cam.data.sensor_width/2
def panel(name,x,y,z,width,height):
    bpy.ops.mesh.primitive_plane_add(size=1,location=(x,y,z))
    ob=bpy.context.object
    ob.name=name
    ob.scale=(width,height,1)
panel("Sash.1",0,0,0,6,6)
panel("Jamb",-.8,0,1,1.6,5.6)
panel("Hidden",0,0,-1,2,2)
panel("Behind",0,0,-2,3,3)
panel("Out",20,0,0,1,1)
path=str(Path(__file__).with_suffix(".blend"))
bpy.ops.wm.save_as_mainfile(filepath=path)
bpy.ops.wm.open_mainfile(filepath=path,use_scripts=False)
groups={"a":["Sash."],"b":["Jamb"],"hidden":["Hidden","Behind"],"absent":["NoSuch"],"out":["Out"]}
r=project_marks("Eye",100,100,groups)
assert r=={"a":[20,20,80,80],"b":[30,15,50,85],"hidden":None,"absent":None,"out":None},r
bpy.data.objects["Jamb"].location.x=-1.2
bpy.data.objects["Jamb"].scale.x=2.4
assert project_marks("Eye",100,100,groups)["a"]==[50,20,80,80]
bpy.data.objects["Eye"].data.shift_x=.1
assert project_marks("Eye",100,100,groups)["a"]==[40,20,70,80]
for args in [(200,100,groups),(0,0,groups),(100,100,{"a":[""]}),(100,100,{})]:
    try:project_marks("Eye",*args)
    except ValueError:pass
    else:raise AssertionError(args)
print("OCCLUSION_OK")
`);
    const output=execFileSync(process.env.RELAY_TEST_BLENDER,["--background","--factory-startup","--disable-autoexec",
      "--python-exit-code","1","--python",script,"--",helper],{encoding:"utf8",timeout:90000,windowsHide:true});
    assert.match(output,/OCCLUSION_OK/);
  });
