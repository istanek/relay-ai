import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import sharp from "sharp";
import { tempWorkspace } from "./helpers.mjs";
import checker from "../skills/relay-unreal/scene_check.cjs";

const hash = data => createHash("sha256").update(data).digest("hex");

test("static verification binds saved roughness and normal textures to their own channels and assets", t => {
  const temp = tempWorkspace();
  t.after(() => temp.cleanup());
  function save(path, data) {
    const file = join(temp.path, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
    return file;
  }
  const camera = { id: "Front", location: [1, 0, 0], target: [0, 0, 0], width: 1440, height: 900, fov: 63 };
  const maps = { texture: "T_", normalTexture: "TN_", roughnessTexture: "TR_" };
  const mat = { id: "wood" }, bound = {};
  const folder = "RelayScenes/Room/Assets/";
  for (const [channel, prefix] of Object.entries(maps)) {
    const sha = hash(channel);
    mat[channel] = sha + ".png";
    save(mat[channel], channel);
    save("Content/" + folder + prefix + sha.slice(0, 24) + ".uasset", channel);
    bound[channel + "Sha256"] = sha;
  }
  const raw = { version: 1, sceneId: "Room", revision: hash("v1"), camera, lights: [], materials: [mat],
    meshes: [{ id: "door", material: "wood", vertices: [[0, 0, 0], [1, 1, 0], [0, 1, 1]], triangles: [[0, 1, 2]], collision: true }] };
  const source = save("scene.json", raw);
  const project = save("Test.uproject", "{}");
  const common = { sceneId: raw.sceneId, revision: raw.revision, manifestSha256: hash(JSON.stringify(raw)) };
  save("view.json", { ...common, version: 1, camera, blend: "Room.blend", sha256: hash("blend") });
  save("Room.blend", "blend");
  save("Content/RelayScenes/Room/Scene.umap", "map");
  const mesh = "S_" + hash("mesh").slice(0, 24), material = "M_" + hash("material").slice(0, 24);
  for (const asset of [mesh, material]) save("Content/" + folder + asset + ".uasset", asset);
  const run = overrides => {
    save("ue-verify.json", { ...common, passed: true, map: "/Game/RelayScenes/Room/Scene", engine: "5.9",
      mapSha256: hash("map"), project: "Test.uproject", changes: {}, dirty: [], issues: [], checkedActors: 4,
      meshes: [{ ...bound, id: "door", mesh, material: "/Game/" + folder + material, materialId: "wood", actor: "Actor",
        collision: true, triangles: 1, boundsCm: [[0, 0, 0], [1, 1, 1]], ...overrides }],
      camera: { location: camera.location, forward: [-1, 0, 0], fov: camera.fov, aspect: 1.6 } });
    return checker.run(source, project, "--static");
  };
  assert.equal(run().geometry.textures, 3);
  assert.throws(() => run({ normalTextureSha256: hash("roughnessTexture") }), /Wrong normalTexture/);
  assert.throws(() => run({ roughnessTextureSha256: null }), /Wrong roughnessTexture/);
  save(mat.normalTexture, "changed");
  assert.throws(() => run(), /Texture bytes changed/);
});

const setup = String.raw`
import bpy, hashlib, json, sys
from pathlib import Path
base = Path(__file__).parent
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[-1])
from scene_kit import SceneKit
import materials

bpy.ops.wm.read_factory_settings(use_empty=True)
kit = SceneKit()
for bad in [
    dict(preset="oak", source="../wood"), dict(preset="oak", normal=float("nan")),
    dict(preset="fabric", color="blue"), dict(preset="stone", scale=0),
    dict(preset="oak", seed=True), dict(preset="brass", resolution=4096),
    dict(preset="unsupported"), dict(preset="glass", opacity=2),
]:
    try:
        materials.install(kit, dict(good=dict(preset="glass"), bad=bad))
    except ValueError:
        pass
    else:
        raise AssertionError(bad)
assert not kit.materials
palette = {kind:dict(preset=kind, resolution=128) for kind in materials.PRESETS}
palette["oak"].update(seed=18, scale=.5, color="#915637")
palette["paint"]["normal"]=0
result=materials.install(kit, palette)
assert len(result) >= 22
for i, key in enumerate(palette):
    obj = kit.box("group", key, (i*2,0,0), (1,.67,.22), key)
    if key=="oak":
        oak=obj
    elif key=="planks":
        floor=obj
keep = kit.box("group","Sample",(0,3,0),(1,.5,.5),"oak",uv_scale=2)
keep["relay_keep_uv"]=True
uv=tuple(keep.data.uv_layers.active.data[0].uv)
expected=materials.finalize(kit)
assert expected["projected"] == len(result)-2 and expected["kept"]==1
assert abs(max(x.uv.x for x in oak.data.uv_layers.active.data)-min(x.uv.x for x in oak.data.uv_layers.active.data)-2)<1e-4
assert abs(max(x.uv.x for x in floor.data.uv_layers.active.data)-(floor.location.x+.5)/2.4)<1e-4
assert materials.finalize(kit)==expected and len(oak.data.uv_layers)==1
assert tuple(keep.data.uv_layers.active.data[0].uv)==uv
assert all(im.packed_file and im.size[0]==128 for im in bpy.data.images)
spec=result["oak"]["parameters"]
def maps(params):
    return {k:hashlib.sha256(v).hexdigest() for k,v in materials.textures(params)}
assert maps(spec)==result["oak"]["maps"]
assert maps(dict(spec,seed=19))["base"]!=result["oak"]["maps"]["base"]
assert maps(dict(spec,normal=0)).get("normal") is None
(base/"palette.json").write_text(json.dumps(result),encoding="utf-8")
scene=bpy.context.scene
scene.camera=kit.camera("Front",(1,-4,1),(1,0,1),60)
player=bpy.data.objects.new("Relay.PlayerStart",None)
scene.collection.objects.link(player)
bpy.ops.wm.save_as_mainfile(filepath=str(base/"Room.blend"))
`;

test("Blender reopens all packed presets and exports deterministic UV, base, roughness and tangent normal maps", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, async t => {
  const temp = tempWorkspace();
  t.after(() => temp.cleanup());
  const file = name => join(temp.path, name);
  const kit = resolve("skills", "relay-blender");
  const run = (...args) => execFileSync(process.env.RELAY_TEST_BLENDER, ["-b", "--factory-startup", "--disable-autoexec",
    "--python-exit-code", "1", ...args], { encoding: "utf8", windowsHide: true, timeout: 90000 });
  writeFileSync(file("init.py"), setup);
  run("--python", file("init.py"), "--", kit);
  const blend = file("Room.blend"), saved = hash(readFileSync(blend));
  run(blend, "--python", join(kit, "scene_transfer.py"), "--", "Room");
  assert.equal(hash(readFileSync(blend)), saved);
  const scene = JSON.parse(readFileSync(file("scene.json")));
  const palette = JSON.parse(readFileSync(file("palette.json")));
  assert.deepEqual(scene.warnings, []);
  assert.equal(scene.materials.length, Object.keys(palette).length);
  for (const mat of scene.materials) {
    const maps = palette[mat.id].maps;
    if (["light", "glass"].includes(mat.id)) {
      assert.deepEqual(maps, {});
      continue;
    }
    const roles = [["texture", "base"], ["roughnessTexture", "roughness"]];
    if (mat.id !== "paint") roles.push(["normalTexture", "normal"]);
    for (const [channel, role] of roles) {
      assert.equal(mat[channel], maps[role] + ".png");
      assert.equal(hash(readFileSync(file(mat[channel]))), maps[role]);
    }
  }
  const oak = scene.materials.find(m => m.id === "oak");
  const pixels = await sharp(file(oak.normalTexture)).raw().toBuffer();
  const unique = new Set();
  for (let i = 0; i < pixels.length; i += 3) {
    const [x, y, z] = [pixels[i], pixels[i + 1], pixels[i + 2]].map(n => n / 127.5 - 1);
    assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < .008 && z > 0);
    unique.add(pixels[i + 1]);
  }
  assert.ok(unique.size > 12);
});
