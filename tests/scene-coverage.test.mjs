import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { tempWorkspace } from "./helpers.mjs";
import { sceneChecks } from "../lib/review/verification.ts";
import { bindSceneView } from "../lib/review/sceneView.ts";
import { resolveInside } from "../lib/tools/workspace.ts";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const receipt = data => ({ role: "tool", run_id: "run", name: "view_image", state: "done", content: JSON.stringify(data) });
const extraction = (source, type="photo") => receipt({ source, features: { type, sha256:source.sha256, objects:[] } });
const preservation = (photo, render) => ({ passed:true, sourceSha256:photo.sha256, renderSha256:render.sha256 });
const pair = (reference, render, flags={}) => receipt({ reference, render,
  critique: { passed:true, view:"interior", preservation:preservation(reference,render), ...flags } });

async function fixture(t, n=5) {
  const temp = tempWorkspace();
  t.after(() => temp.cleanup());
  const write = (file, data) => writeFileSync(join(temp.path,file), data);
  async function image(path, value) {
    const bytes = await sharp({ create:{ width:64, height:48, channels:3,
      background:{ r:value, g:77, b:199 } } }).png().toBuffer();
    write(path, bytes);
    return { path, sha256:digest(bytes) };
  }
  const images = await Promise.all(Array.from({ length:n }, (_,i) => image(i+".png", i)));
  async function check(rows, text="Photorealistic Blender render of an interior from photos") {
    const user = { role:"user", run_id:"run", content:text };
    const checks = await sceneChecks([user,...rows], null, "run", temp.path);
    return checks.find(c => c.checkId === "scene-fidelity");
  }
  async function bind(file, reference, render, revision="v1", sceneId="Dining", blend="model.blend") {
    const camera = { id:file, location:[0,1,1], target:[2,1,1], fov:62, width:64, height:48 };
    write(blend, blend);
    write(file, JSON.stringify({ version:1, sceneId, camera, blend, sha256:digest(blend), revision:digest(revision) }));
    return bindSceneView(temp.path,file,reference.sha256,render.sha256,undefined,resolveInside);
  }
  return { images, check, write, image, bind };
}

test("all extracted photos need distinct current reviewed renders from the run, including same-category photos", async t => {
  const { images:[a,b,c,d,e], check } = await fixture(t);
  const rows = [extraction(a,"interior"), extraction(b,"exterior"), extraction(e,"plan"), pair(a,c)];
  const missing = await check([...rows,{ ...pair(b,d), run_id:"earlier" }]);
  assert.equal(missing.passed,false);
  assert.match(missing.detail,/1\.png/);
  assert.match((await check([...rows,pair(b,c)])).detail,/distinct render/);
  assert.equal((await check([...rows,pair(b,a)])).passed,false);
  assert.equal((await check([...rows,pair(b,d)])).passed,true);
  assert.equal((await check([pair(a,c),pair(b,d,{ passed:false, fix:"Restore the lintel." })])).passed,false);
  assert.equal((await check([pair(a,c),pair(b,d)], "Blender photorealistic interior and exterior from photos")).passed,false);
  assert.equal((await check([pair(a,c),pair(b,d,{view:"exterior"})], "Blender photorealistic interior and exterior from photos")).passed,true);
});

test("photo extractions bind preservation to the exact source and render bytes, plans and legacy pairs stay independent", async t => {
  const { images:[a,b,c], check, image } = await fixture(t);
  const plain = pair(a,b,{ preservation:undefined });
  assert.equal((await check([plain])).passed,true);
  assert.equal((await check([extraction(c,"plan"),plain])).passed,true);
  assert.equal((await check([extraction(a),plain])).passed,false);
  for (const proof of [preservation(c,b),preservation(a,c),{...preservation(a,b),passed:false}]) {
    const result = await check([extraction(a),pair(a,b,{preservation:proof})]);
    assert.equal(result.passed,false);
    assert.match(result.detail,/extracted features/);
  }
  const copy = await image("copy.png",0);
  assert.equal((await check([extraction(a),pair(copy,b)])).passed,false);
  assert.equal((await check([extraction(a),pair(a,b),extraction(a)])).passed,false);
  assert.equal((await check([extraction(a),pair(a,b),extraction(a),pair(a,c)])).passed,true);
  const changed = await image(a.path,231);
  assert.equal((await check([extraction(a),pair(a,b),extraction(changed),pair(changed,c)])).passed,false);
});

test("an earlier pass cannot survive a newer failure, vanished render or overwritten source", async t => {
  const { images:[a,b,c], check, write } = await fixture(t);
  const ok = pair(a,b,{preservation:undefined});
  const failed = await check([ok,pair(a,c,{passed:false,fix:"Recreate the trim."})]);
  assert.equal(failed.passed,false);
  assert.match(failed.detail,/Recreate the trim/);
  assert.equal((await check([ok,receipt({reference:a,render:c})])).passed,false);
  write(c.path,"gone");
  assert.equal((await check([ok,pair(a,c)])).passed,false);
  write(a.path,"gone");
  assert.equal((await check([ok])).passed,false);
});

test("one scene ID cannot mix revisions or Blender files across otherwise current receipts", async t => {
  const { images:[a,b,c,d], check, bind, write } = await fixture(t);
  const first = pair(a,c,{sceneView:await bind("front.json",a,c)});
  const second = async (...extra) => pair(b,d,{sceneView:await bind("back.json",b,d,...extra)});
  const consistent = await second();
  assert.equal((await check([first,consistent])).passed,true);
  assert.match((await check([first,await second("v2")])).detail,/same saved scene revision/);
  assert.equal((await check([first,await second("v1","Dining","changed.blend")])).passed,false);
  assert.equal((await check([first,await second("v2","Garage")])).passed,true);
  write("front.json","stale");
  assert.equal((await check([first,await second()])).passed,false);
});

test("re-extracting and reviewing without a camera cannot discard a saved scene binding", async t => {
  const { images:[a,b,c], check, bind, write } = await fixture(t);
  const first = pair(a,b,{sceneView:await bind("front.json",a,b)});
  write("front.json","stale");
  assert.equal((await check([first,pair(a,b)])).passed,false);
  assert.equal((await check([first,extraction(a),pair(a,c)])).passed,false);
  assert.equal((await check([first,pair(a,c,{sceneView:await bind("new.json",a,c)})])).passed,true);
});

test("earliest source remains required after many newer reviews, including Relay 3D without realism keyword", async t => {
  const { images, check } = await fixture(t,54);
  const rows = [pair(images[0],images[1],{passed:false,fix:"Missing door."})];
  for (let i=2;i<54;i+=2) rows.push(pair(images[i],images[i+1]));
  const prompt = "Reconstruct the house from photos in Relay 3D.";
  const incomplete = await check(rows,prompt);
  assert.equal(incomplete.passed,false);
  assert.match(incomplete.detail,/0\.png/);
  const complete = await check([...rows,pair(images[0],images[1])],prompt);
  assert.equal(complete.passed,true);
  assert.equal(complete.evidence.accepted.length,27);
  assert.equal((await check([extraction(images[0])],prompt)).passed,false);
  assert.equal(await check(rows,"Compare vacation photos."),undefined);
});
