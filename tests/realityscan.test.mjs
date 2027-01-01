import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { tempWorkspace } from "./helpers.mjs";
import { sceneInstructions, sceneSkill, sceneTopic } from "../lib/tools/sceneSkills.ts";

const id = "relay-realityscan";
test("the fast primitive helper is only available to the Blender guide", () => {
  const file = "quick_primitives.py";
  const helper = sceneSkill("relay-blender",file);
  assert.equal(helper.helperPath, resolve("skills","relay-blender",file));
  assert.match(helper.content,/class Primitives/);
  assert.match(sceneSkill("relay-blender").content,/quick_primitives\.py/);
  for (const other of [id,"relay-unreal"]) assert.throws(()=>sceneSkill(other,file));
});
test("RealityScan is discoverable by itself in Czech and English, with only packaged helpers", () => {
  for (const prompt of ["použij RealityScanu", "Reality Scan", "fotogrametrie", "photogrammetry", id]) {
    assert.ok(sceneTopic.test(prompt), prompt);
  }
  assert.ok(!sceneTopic.test("scan the invoice"));
  assert.match(sceneInstructions, /relay-realityscan/);
  const guide = sceneSkill(id);
  assert.match(guide.content, /scale each component independently/);
  assert.equal(guide.helperPath, undefined);
  for (const file of ["align.cjs", "mesh.cjs", "fragment.py", "landmarks.cjs"]) {
    const helper = sceneSkill(id, file);
    assert.equal(helper.helperPath, resolve("skills", id, file));
    assert.equal(helper.content, readFileSync(helper.helperPath, "utf8").replaceAll("\r", "").trimEnd());
    assert.match(guide.content, new RegExp(file));
    assert.throws(() => sceneSkill("relay-unreal", file));
  }
  for (const file of ["../align.cjs", "..\\SKILL.md", "sub/mesh.cjs", "constructor", "/fragment.py"]) {
    assert.throws(() => sceneSkill(id, file), /Unknown/);
  }
});

test("RealityScan rejects paths and arguments before starting the CLI or writing files", t => {
  const temp = tempWorkspace();
  t.after(() => temp.cleanup());
  for (const [file, ...args] of [
    ["align.cjs", "../photos", "output"], ["align.cjs", "images", "here", "-quit"],
    ["mesh.cjs", "../job-1", "here"], ["mesh.cjs", "a-1", "x/y"], ["mesh.cjs", "no-id", "here"],
  ]) {
    const child = spawnSync(process.execPath, [join("skills", id, file), ...args].map((v,i)=>i?v:resolve(v)), {
      cwd:temp.path, encoding:"utf8",
    });
    assert.equal(child.status, 1);
    assert.match(child.stderr, /Usage: node/);
  }
  assert.deepEqual(readdirSync(temp.path), []);
});

test("landmark projection selects the nearest triangle, preserves local scale and handles gaps", t => {
  const temp = tempWorkspace();
  t.after(() => temp.cleanup());
  const mesh = join(temp.path, "mesh");
  mkdirSync(mesh);
  const camera = {stem:"img0001",pose:[10,20,30,1,100,100,1,0,0,0,1,0,0,0,1]};
  writeFileSync(join(mesh,"cameras.json"), JSON.stringify([camera]));
  const header = ["ply","format binary_little_endian 1.0","element vertex 6",
    ...["x","y","z","red","green","blue"].map(key=>"property float "+key),
    "element face 2","property list uchar int vertex_indices","end_header",""].join("\n");
  const data = Buffer.alloc(6*24+2*13);
  for (const i of [0,1]) {
    const z = i ? 4 : 8;
    for (const [j,x,y] of [[0,-1,-1],[1,1,-1],[2,0,1]]) {
      [10+x,20+y,30+z,1,0,1].forEach((value,k)=>data.writeFloatLE(value,24*(3*i+j)+4*k));
    }
    data[144+13*i]=3;
    for (const j of [0,1,2]) data.writeUInt32LE(3*i+j,145+13*i+4*j);
  }
  const run = width => spawnSync(process.execPath, [sceneSkill(id,"landmarks.cjs").helperPath, "mesh","img0001",
    width,"100","50","50","60","50","80","80"], {cwd:temp.path, encoding:"utf8"});
  writeFileSync(join(mesh,"part.ply"),Buffer.concat([Buffer.from(header),data]));
  const result = run("100");
  assert.equal(result.status,0,result.stderr);
  const {points,distances} = JSON.parse(result.stdout);
  assert.deepEqual(points, [[10,20,34],[10.4,20,34],null]);
  assert.ok(Math.abs(distances[0][1]-.4)<1e-8);
  assert.equal(distances[0][2], null);
  assert.match(run("200").stderr,/aspect ratio/);
  writeFileSync(join(mesh,"part.ply"),Buffer.from(header));
  assert.match(run("100").stderr,/Invalid PLY size/);
});
