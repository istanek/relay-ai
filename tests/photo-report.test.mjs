import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { removeTreeSync } from "../lib/platform/removeTree.ts";
import { writePhotoReport } from "../scripts/photo-report.mjs";
import { dampTones } from "../skills/relay-blender/photo_evidence.mjs";

test("the viewer binds local files, escapes model labels and never embeds photo bytes",t=>{
  const dir=mkdtempSync(join(tmpdir(),"photo-compare-"));
  t.after(()=>removeTreeSync(dir,{force:true,maxRetries:5}));
  const selected="v2-camera-soft-fit", original=join(dir,"input.jpg");
  mkdirSync(join(dir,selected));
  const file=(path,body)=>{
    writeFileSync(join(dir,path),body);
    return createHash("sha256").update(body).digest("hex");
  };
  const save=(path,json)=>file(path+".json",JSON.stringify(json));
  const source=file("input.jpg","private photo content");
  const blend=file(selected+"/Scene.blend","meshes");
  const render={file:file(selected+"/final.png","render"),blend};
  const result={selected,source,render,model:"</script><img src=x>"};
  save(selected+"/geometry",{blend});
  save(selected+"/alignment",{source});
  save("vision",{source,width:8,height:8,segments:[],lines:[]});
  save("result",{...result,selected:"../escape"});
  assert.throws(()=>writePhotoReport(dir,original),/revision/);
  save("result",result);
  assert.throws(()=>writePhotoReport(dir,original,original),/count/);
  const html=readFileSync(writePhotoReport(dir,original),"utf8");
  assert.doesNotMatch(html,/private photo content|<\/script><img/);
  assert.match(html,/default-src 'none'/);
  assert.match(html,/file:\/\//);
  assert.throws(()=>writePhotoReport(dir,original),/EEXIST/);
  file("input.jpg","replaced");
  assert.throws(()=>writePhotoReport(dir,original),/digest/);
});

test("damped retry requires local overshoot alone and keeps all gains in physical bounds",()=>{
  const seed={exposure:-.6,gains:{wood:[.5,1,2]}};
  const trial={accept:false,reasons:["Local color regression in alternate view"],worstRegression:.03,
    secondary:{worstRegression:.12}};
  const next=dampTones(seed,trial);
  assert.ok(next.exposure>seed.exposure&&next.exposure<0);
  assert.ok(next.gains.wood[0]>.5&&next.gains.wood[0]<1);
  assert.equal(next.gains.wood[1],1);
  assert.ok(next.gains.wood[2]<2&&next.gains.wood[2]>1);
  assert.equal(dampTones(seed,{...trial,accept:true}),null);
  assert.equal(dampTones(seed,{...trial,reasons:[...trial.reasons,"Secondary camera changed"]}),null);
  assert.deepEqual(seed.gains.wood,[.5,1,2]);
});
