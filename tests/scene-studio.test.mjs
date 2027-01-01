import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sceneSkill, sceneTopic } from "../lib/tools/sceneSkills.ts";
import { bindSceneView } from "../lib/review/sceneView.ts";
import { resolveInside } from "../lib/tools/workspace.ts";
import { tempWorkspace } from "./helpers.mjs";
import studio from "../skills/relay-blender/studio.cjs";

const sample = JSON.parse(sceneSkill("relay-blender","studio-example.json").content);
const program = sceneSkill("relay-blender","studio.cjs").helperPath;

test("the Relay 3D Director and its dependencies are allowlisted and bundled", () => {
  assert.ok(sceneTopic.test("Sestav dům v Relay 3D"));
  const bundle = readFileSync("scripts/bundle.mjs", "utf8");
  for (const name of ["STUDIO.md","director.py","studio.cjs","studio-example.json","architecture.py","site_3d.py",
    "vision.py","seating.py","placement.py","furniture.py","styling.py","cycles_preview.py","materials.py"]) {
    const item = sceneSkill("relay-blender",name);
    assert.equal(item.content,readFileSync(item.helperPath,"utf8").replaceAll("\r","").trimEnd());
    assert.ok(bundle.includes(JSON.stringify(name)));
    assert.throws(()=>sceneSkill("relay-unreal",name));
    assert.throws(()=>sceneSkill("relay-blender","../relay-blender/"+name));
  }
});

test("studio confines editor selection to explicit CLI parameters and bounds the workload", () => {
  assert.deepEqual(studio.normalize(sample),sample);
  for (const bad of [{sceneId:"../Scene"}, {blender:"script.exe"}, {project:"x"}, {eval:"anything"},
    {render:{width:16384}}, {render:{height:1500}}, {render:{samples:0}}, {cameras:[]},
    {vision:{views:[{id:"Dining",render:null}]}}, {vision:{views:[{id:"../View"}]}},
    {cameras:[sample.cameras[0],{...sample.cameras[0],id:"dining"}]}, {items:Array(257).fill({})}]) {
    assert.throws(()=>studio.normalize({...sample,...bad}));
  }
});

const blender = process.env.RELAY_TEST_BLENDER;
test("studio builds, reopens, exports and renders an editable revision without overwriting it",
  {skip:!blender,timeout:220000}, async t => {
    const tmp = tempWorkspace();
    t.after(()=>tmp.cleanup());
    const dir = join(tmp.path, "new house");
    const design = join(tmp.path, "design.json");
    const get = name => readFileSync(join(dir,name));
    const hash = name => createHash("sha256").update(get(name)).digest("hex");
    const args = [program,"--blender",blender,"--input",design,"--out",dir];
    const go = () => execFileSync(process.execPath,args,{stdio:"pipe",timeout:195000,windowsHide:true});
    // Synthetic camera looking along +Y. Its seed intentionally differs from the measured pose.
    const controls = [[1.45,3,.4],[2.75,4,.9],[3.1,3.8,2.1],[1.5,4.7,2.4],[2,4.8,1.3]]
      .map(([x,y,z],i) => ({xyz:[x,y,z],uv:[.5+(x-2)/(2*y-1),.5-(z-1.5)*1.5/(2*y-1)],check:i===4}));
    const fitted = {id:"Nook_Cam-2", controls, seed:{location:[2.1,.4,1.45],target:[2,4,1.5],fov:90},
      source:{type:"interior",sha256:"a".repeat(64),width:1536,height:1024}};
    const vision = {views:[{...fitted,id:"Dining",render:false},fitted]};
    writeFileSync(design,JSON.stringify({...sample,vision,render:{width:384,height:256,samples:3}}));
    go();
    const report = JSON.parse(get("blender.json"));
    assert.deepEqual(report.stages.map(s=>s.label),["build","check","cycles"]);
    assert.ok(report.blenderPassed);
    assert.equal(report.inputSha256,hash("input.json"));
    assert.equal(report.blendSha256,hash("Scene.blend"));
    assert.equal(report.manifestSha256,hash("scene.json"));
    const {checks,passed,savedDevice} = JSON.parse(get("measure.json"));
    assert.ok(checks.length>10 && passed);
    const [frame,second] = report.frames;
    assert.ok(["OPTIX","CUDA","HIP","METAL","ONEAPI","CPU"].includes(frame.backend));
    assert.equal(frame.backend==="CPU",frame.devices.length===0);
    assert.ok(["CPU","GPU"].includes(savedDevice));
    assert.equal(report.savedDevice,savedDevice);
    assert.equal(frame.sha256,hash(frame.file));
    assert.equal(frame.camera,"Dining");
    const legacy = JSON.parse(get("view.json"));
    assert.equal(legacy.renderSha256,undefined);
    assert.deepEqual(report.frames.map(f=>f.receipt),["view-Dining.json","view-Nook_Cam-2.json"]);
    assert.deepEqual(JSON.parse(get(frame.receipt)),{...legacy,renderSha256:frame.sha256});
    const saved = JSON.parse(get(second.receipt));
    assert.equal(second.camera,fitted.id);
    assert.equal(second.sha256,hash(second.file));
    assert.notEqual(frame.sha256,second.sha256);
    assert.deepEqual(saved,{...legacy,camera:saved.camera,renderSha256:second.sha256,referenceSha256:fitted.source.sha256});
    assert.equal(saved.camera.id,fitted.id);
    assert.equal(saved.camera.width,384);
    assert.equal(saved.camera.height,256);
    assert.equal(saved.camera.width/saved.camera.height,fitted.source.width/fitted.source.height);
    assert.ok(Math.abs(saved.camera.fov-90)<.0001);
    assert.ok(saved.camera.location.every((n,i)=>Math.abs(n-[200,-50,150][i])<.001));
    assert.ok(saved.camera.target.every((n,i)=>Math.abs(n-[200,-150,150][i])<.001));
    const bound = await bindSceneView(dir,second.receipt,fitted.source.sha256,second.sha256,undefined,resolveInside);
    assert.deepEqual(bound.camera,saved.camera);
    assert.equal(bound.blendSha256,report.blendSha256);
    assert.equal(report.repairs.length,2);
    assert.deepEqual(report.repairs.map(r=>r.after[1]),[3.04,3.04]);
    assert.ok(report.repairs.every(row=>row.yawAfter===180));
    assert.throws(go,/EEXIST/);
    assert.equal(report.blendSha256,hash("Scene.blend"));
  });
